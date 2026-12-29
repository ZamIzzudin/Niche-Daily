/**
 * Search via BROWSER SUNGGUHAN (Chrome/Edge/Chromium) dikendalikan CDP —
 * . Inilah yang bikin hasilnya bagus: halaman Google dirender
 * penuh lalu kontennya dibaca LANGSUNG dari DOM via Runtime.evaluate —
 * answer box, snippet penuh, hasil organik, dan deep-read (masuk ke
 * halaman hasil teratas dan baca innerText-nya). Bukan parse YAML pihak
 * ketiga, bukan RSS — apa yang browser lihat, itu yang kita dapat.
 *
 * Arsitektur:
 *   1. Spawn Chrome: --headless=new --remote-debugging-port=0 (port acak,
 *      URL ws dibaca dari stderr \"DevTools listening on ws://...\")
 *   2. CdpConnection: WebSocket CDP flat protocol (id pending map)
 *   3. Per search: browser context terisolasi + tab baru (cookie tak
 *      terbagi), UA override (semua jejak Headless dibersihkan), navigasi,
 *      poll sampai hasil SERP muncul, evaluasi ekspresi ekstraksi di page
 *   4. Idle: browser dimatikan setelah env.browserIdleMs tanpa aktivitas
 *
 * Anti-blokir ringan (tanpa jadi \"anti-detect\" penuh): UA normal,
 * navigator.webdriver dihapus, --disable-blink-features=AutomationControlled.
 * Kalau Google tetap melempar captcha → throw → pemanggil jatuh ke fallback.
 */

import { ChildProcess, spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import WebSocket from 'ws';
import { env } from '../../config/env';
import type { SearchItem, SearchProviderResult } from '../../domain/bots/searchTypes';

// ── deteksi executable ───────────────────────────

/** Kandidat browser Chromium (Chrome → Edge). Semua bicara CDP sama. */
export function detectBrowserExec(): string | null {
  if (env.browserExec) {
    try {
      fs.accessSync(env.browserExec, fs.constants.X_OK);
      return env.browserExec;
    } catch {
      return null;
    }
  }
  const cand = process.platform === 'win32'
    ? [
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      ]
    : [
        '/usr/bin/chromium',
        '/usr/bin/chromium-browser',
        '/usr/bin/google-chrome',
        '/usr/bin/google-chrome-stable',
        '/usr/bin/microsoft-edge',
      ];
  for (const p of cand) {
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return p;
    } catch {
      /* lanjut */
    }
  }
  return null;
}

// ── CDP connection ─────────

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };

class CdpConnection {
  private ws: WebSocket;
  private nextId = 0;
  private pending = new Map<number, Pending>();

  constructor(wsUrl: string) {
    this.ws = new WebSocket(wsUrl, { perMessageDeflate: false });
    this.ws.on('message', (data) => this.onMessage(String(data)));
    this.ws.on('error', () => undefined);
  }

  private onMessage(raw: string): void {
    let m: Record<string, unknown>;
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    if (typeof m.id === 'number' && this.pending.has(m.id)) {
      const p = this.pending.get(m.id)!;
      this.pending.delete(m.id);
      const err = m.error as { code?: number; message?: string } | undefined;
      if (err) p.reject(new Error(`CDP ${err.message || 'error'} (${err.code ?? '?'})`));
      else p.resolve(m.result ?? {});
    }
    // event browser-level tidak dipakai di modul ini (poll, bukan event-driven)
  }

  get closed(): boolean {
    return this.ws.readyState === WebSocket.CLOSED || this.ws.readyState === WebSocket.CLOSING;
  }

  async opened(timeoutMs = 10_000): Promise<void> {
    if (this.ws.readyState === WebSocket.OPEN) return;
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => {
        this.ws.terminate();
        reject(new Error('CDP websocket connect timeout'));
      }, timeoutMs);
      const ok = () => {
        clearTimeout(t);
        resolve();
      };
      const fail = () => {
        clearTimeout(t);
        reject(new Error('CDP websocket error (open)'));
      };
      this.ws.once('open', ok);
      this.ws.once('error', fail);
    });
  }

  call<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
    timeoutMs = 20_000
  ): Promise<T> {
    const id = ++this.nextId;
    const msg: Record<string, unknown> = { id, method, params };
    if (sessionId) msg.sessionId = sessionId; // flat protocol
    return new Promise<T>((resolve, reject) => {
      const t = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method}: CDP call timeout (${timeoutMs}ms)`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(t);
          resolve(v as T);
        },
        reject: (e) => {
          clearTimeout(t);
          reject(e);
        },
      });
      this.ws.send(JSON.stringify(msg));
    });
  }

  async close(): Promise<void> {
    for (const [, p] of this.pending) p.reject(new Error('CDP connection closed'));
    this.pending.clear();
    if (!this.closed) {
      try {
        this.ws.close();
      } catch {
        /* abaikan */
      }
    }
  }
}

// ── browser singleton (spawn + lazy restart) ────────────────────────────────

interface BrowserState {
  proc: ChildProcess;
  conn: CdpConnection;
  lastUsed: number;
  idleTimer?: ReturnType<typeof setTimeout>;
  exitHook?: () => void;
}

let browser: BrowserState | null = null;

/** UA Chrome desktop biasa — semua jejak "Headless" dibersihkan. */
const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function armIdle(state: BrowserState): void {
  if (state.idleTimer) clearTimeout(state.idleTimer);
  state.idleTimer = setTimeout(() => {
    console.log(`🛰 [cdp-search] browser idle ${Math.round(env.browserIdleMs / 60000)} mnt — dimatikan`);
    killBrowser();
  }, env.browserIdleMs);
  state.idleTimer.unref?.();
}

function killBrowser(): void {
  if (!browser) return;
  const b = browser;
  browser = null;
  if (b.idleTimer) clearTimeout(b.idleTimer);
  if (b.exitHook) { process.removeListener('exit', b.exitHook); process.removeListener('SIGINT', b.exitHook); process.removeListener('SIGTERM', b.exitHook); }
  b.conn.close().catch(() => undefined);
  try {
    b.proc.kill();
  } catch {
    /* abaikan */
  }
}

async function ensureBrowser(log: (m: string) => void): Promise<BrowserState> {
  if (browser && !browser.conn.closed) {
    browser.lastUsed = Date.now();
    armIdle(browser);
    return browser;
  }
  killBrowser();

  const exec = detectBrowserExec();
  if (!exec) throw new Error('no-chromium-executable');

  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'niche-cdp-'));
  const args = [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${profileDir}`,
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--disable-blink-features=AutomationControlled',
    '--disable-extensions',
    '--mute-audio',
    '--hide-scrollbars',
    '--window-size=1280,2400',
    '--lang=id-ID',
    'about:blank',
  ];
  log(`spawn ${exec}`);

  const proc = spawn(exec, args, { stdio: ['ignore', 'ignore', 'pipe'] });

  // URL ws dari stderr: "DevTools listening on ws://127.0.0.1:PORT/devtools/browser/..."
  const wsUrl = await new Promise<string>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('browser start timeout (10s, tidak ada DevTools URL)')), 10_000);
    let buf = '';
    const onData = (chunk: Buffer) => {
      buf += chunk.toString();
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf);
      if (m) {
        clearTimeout(t);
        resolve(m[1]);
      }
    };
    proc.stderr!.on('data', onData);
    proc.once('exit', (code) => {
      clearTimeout(t);
      reject(new Error(`browser exited saat start (code ${code})`));
    });
  }).catch((e) => {
    try {
      proc.kill();
    } catch {
      /* abaikan */
    }
    throw e;
  });
  proc.stderr!.removeAllListeners?.('data');

  const conn = new CdpConnection(wsUrl);
  await conn.opened();
  proc.once('exit', () => {
    // browser mati (crash/OOM) → berikutnya respawn
    if (browser?.proc === proc) killBrowser();
  });

  browser = { proc, conn, lastUsed: Date.now() };
  armIdle(browser);

  // Jaminan penutupan: kalau proses node ini mati (exit/crash/sinyal) sebelum
  // timer idle sempat jalan, browser ikut dimatikan — tidak boleh jadi yatim.
  const exitHook = () => {
    try { proc.kill(); } catch { /* abaikan */ }
  };
  browser.exitHook = exitHook;
  process.once('exit', exitHook);
  process.once('SIGINT', exitHook);
  process.once('SIGTERM', exitHook);
  return browser;
}

// ── page session (tab di context default — cookie menumpuk, Google percaya) ──

interface PageSession {
  conn: CdpConnection;
  sessionId: string;
  targetId: string;
}

async function openPage(conn: CdpConnection): Promise<PageSession> {
  // tab di context DEFAULT (bukan context terisolasi): cookie Google
  // menumpuk antar pencarian dalam satu sesi browser — pengunjung yang
  // 'kembali' jauh lebih jarang diblokir daripada profil kosong tiap kali.
  const { targetId } = await conn.call<{ targetId: string }>('Target.createTarget', {
    url: 'about:blank',
  });
  const { sessionId } = await conn.call<{ sessionId: string }>('Target.attachToTarget', {
    targetId,
    flatten: true,
  });
  const s: PageSession = { conn, sessionId, targetId };
  await conn.call('Page.enable', {}, sessionId);
  await conn.call('Runtime.enable', {}, sessionId);
  await conn.call('Emulation.setUserAgentOverride', {
    userAgent: DESKTOP_UA,
    acceptLanguage: 'id-ID,id;q=0.9,en;q=0.8',
  }, sessionId);
  // hapus navigator.webdriver sebelum dokumen apa pun jalan (anti-fingerprint ringan)
  await conn.call('Page.addScriptToEvaluateOnNewDocument', {
    source: 'Object.defineProperty(navigator, "webdriver", { get: () => undefined });',
  }, sessionId);
  return s;
}

async function closePage(s: PageSession): Promise<void> {
  try {
    await s.conn.call('Target.closeTarget', { targetId: s.targetId });
  } catch {
    /* context disposeOnDetach ikut mati */
  }
}

// ── navigasi + baca (Runtime.evaluate langsung dari DOM dirender) ───────────

async function evalInPage<T>(s: PageSession, expression: string, timeoutMs = 20_000): Promise<T> {
  const r = await s.conn.call<{ result?: { value?: unknown } }>(
    'Runtime.evaluate',
    { expression, returnByValue: true },
    s.sessionId,
    timeoutMs
  );
  return r.result?.value as T;
}

async function navigate(s: PageSession, url: string, timeoutMs = 20_000): Promise<void> {
  await s.conn.call('Page.navigate', { url }, s.sessionId, timeoutMs);
}

/** Tunggu sampai ekspresi poll mengembalikan true (poll 500ms, sampai timeout). */
async function waitFor(s: PageSession, expression: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const ok = await evalInPage<boolean>(s, expression, 5_000);
      if (ok) return true;
    } catch {
      /* halaman belum siap — lanjut poll */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

/**
 * Ekspresi ekstraksi SERP — dievaluasi DI DALAM HALAMAN Google yang sudah
 * dirender. Membaca langsung DOM: hasil organik (a h3 + kontainer snippet),
 * answer box / featured snippet, cite per hasil, deteksi captcha.
 */
const SERP_EXTRACT = `(function () {
  var bodyTxt = (document.body && document.body.innerText) || '';
  var blocked = !!document.querySelector('#captcha-form, #recaptcha, form#captcha')
    || /unusual traffic|bukan robot|sorry\\/index/i.test(location.href)
    || /unusual traffic|sesi tidak aman|detected unusual/i.test(bodyTxt.slice(0, 3000));
  function unwrap(u) {
    try {
      var url = new URL(u, location.href);
      if (url.pathname === '/url' && url.searchParams.get('q')) return url.searchParams.get('q');
      return url.href;
    } catch (e) { return u; }
  }
  var answerBox = '';
  var abSels = ['.hgKElc', '[id^="kp-wp-tab"] .hgKElc', '.wDYxhc', '.ym8Hcc'];
  for (var i = 0; i < abSels.length && !answerBox; i++) {
    var el = document.querySelector(abSels[i]);
    var t = el ? (el.innerText || '').trim() : '';
    if (t.length > 40) answerBox = t.slice(0, 600);
  }
  function blockLinesOf(block) {
    return block ? String(block.innerText || '').split('\\n') : [];
  }
  function stripProto(s) {
    return String(s).replace(/^https?:\\/\\//, '').trim();
  }
  var results = [];
  var seenTitles = {};
  var h3s = document.querySelectorAll('a h3');
  for (var j = 0; j < h3s.length && results.length < 12; j++) {
    var h3 = h3s[j];
    var a = h3.closest ? h3.closest('a') : null;
    if (!a || !a.href) continue;
    var url = unwrap(a.href);
    if (!/^https?:/i.test(url)) continue;
    var title = (h3.innerText || '').trim();
    if (!title) continue;
    // SEMUA link hasil kini google.com/goto dengan pathname sama —
    // dedupe pakai judul; URL final di-resolve via navigasi nanti.
    if (seenTitles[title]) continue;
    seenTitles[title] = 1;
    var container = h3.closest('div.N54PNb, div.kb0PBd, div.rKDX, div.g, div[data-sokoban-container]') || (a.parentElement || h3.parentElement);
    var blockLines = blockLinesOf(container);
    var snippet = '';
    for (var k = 0; k < blockLines.length; k++) {
      var ln = blockLines[k].trim();
      if (ln && ln !== title && ln.length > 25) snippet += (snippet ? ' ' : '') + ln;
    }
    var cite = container ? container.querySelector('cite') : null;
    results.push({
      title: title,
      url: url,
      snippet: snippet.slice(0, 500),
      source: cite ? stripProto(cite.innerText || '') : ''
    });
  }
  return JSON.stringify({
    url: location.href,
    title: document.title || '',
    blocked: blocked,
    answerBox: answerBox,
    knowledgeGraph: '',
    results: results
  });
})()`;

interface SerpExtracted {
  url: string;
  title: string;
  blocked: boolean;
  answerBox: string;
  knowledgeGraph: string;
  results: Array<{ title: string; url: string; snippet: string; source: string }>;
}

function googleSearchUrl(query: string, limit?: number): string {
  const params = new URLSearchParams({ q: query, hl: 'id', gl: 'id' });
  if (limit && limit > 0) params.set('num', String(Math.min(10, limit)));
  return `https://www.google.com/search?${params.toString()}`;
}

// ── API publik ──────────────────────────────────────────────────────────────

export interface BrowserSearchOptions {
  query: string;
  limit?: number;
  log?: (msg: string, extra?: unknown) => void;
  /** Baca isi halaman N hasil teratas (default 2) — inti \"membaca langsung
   *  konten\": masuk ke halamannya dan ambil innerText. 0 = SERP saja. */
  deepRead?: number;
}

export async function runBrowserSearch(options: BrowserSearchOptions): Promise<SearchProviderResult> {
  const query = String(options.query || '').trim();
  const limit = Math.min(10, Math.max(1, Number(options.limit || 5)));
  const deepRead = Math.max(0, Number(options.deepRead ?? 2));
  const log = options.log || ((m: string) => console.log('[cdp-search]', m));
  if (!query) throw new Error('query required');
  const started = Date.now();

  const state = await ensureBrowser(log);
  const s = await openPage(state.conn);
  try {
    log(`google "${query}" limit=${limit}`);

    navigate(s, googleSearchUrl(query, limit)).catch(() => undefined);
    // tunggu hasil organik dirender — poll jumlah a h3 (readyState Google
    // sering macet 'interactive' — jangan ditunggu), max 12 dtk
    const ready = await waitFor(
      s,
      `document.querySelectorAll('a h3').length >= ${Math.min(3, limit)}`,
      12_000
    );
    if (!ready) await new Promise((r) => setTimeout(r, 1500)); // kasih waktu terakhir

    const serp = await evalInPage<string>(s, SERP_EXTRACT).then((raw) =>
      JSON.parse(raw) as SerpExtracted
    );

    if (serp.blocked) {
      log('google memblokir (captcha/unusual traffic)');
      return {
        ok: false,
        engine: 'chrome-cdp',
        query,
        count: 0,
        results: [],
        tookMs: Date.now() - started,
        warning: 'google-blocked-captcha',
      };
    }

    // RESOLUSI URL + DEEP-READ: link SERP Google 2026 = google.com/goto
    // (terenkripsi, pathname sama semua) — satu-satunya cara dapat URL
    // final adalah NAVIGASI. Sekalian baca isi halaman (deep-read) untuk
    // hasil teratas: resolusi & baca dalam SATU kunjungan.
    const isGoto = (u: string) => /^https?:\/\/([a-z0-9.-]*\.)?google\.[a-z.]+\/goto/i.test(u);
    const targets = serp.results.slice(0, limit);
    for (let idx = 0; idx < targets.length; idx++) {
      const r = targets[idx];
      const wantContent = idx < deepRead;
      if (!isGoto(r.url) && !wantContent) continue; // URL langsung & tak perlu baca → skip
      try {
        navigate(s, r.url).catch(() => undefined);
        if (isGoto(r.url)) {
          // tunggu URL berpindah dari /goto — JANGAN tunggu readyState
          // (banyak situs macet 'interactive' padahal URL final sudah benar)
          await waitFor(s, `location.href.indexOf('/goto') < 0`, 6_000);
          const finalUrl = await evalInPage<string>(s, 'location.href', 5_000).catch(() => '');
          if (finalUrl && !isGoto(finalUrl) && !/google\.[a-z.]+\/(sorry|signin|consent)/i.test(finalUrl)) {
            r.url = finalUrl;
          }
        } else {
          await waitFor(s, `document.readyState !== 'loading'`, 6_000);
        }
        if (wantContent) {
          await new Promise((res) => setTimeout(res, 800)); // kasih waktu render
          const pageText = await evalInPage<string>(
            s,
            `((document.body && document.body.innerText) || '').slice(0, 4000)`,
            10_000
          );
          if (pageText && pageText.trim().length > 200) {
            r.snippet = `${r.snippet ? r.snippet + '\n' : ''}— isi halaman: ${pageText
              .replace(/\s+/g, ' ')
              .trim()
              .slice(0, 1500)}`;
            log(`deep-read ok: ${r.url}`);
          }
        }
      } catch {
        log(`resolve/deep-read gagal (dilewati): ${r.url.slice(0, 60)}`);
      }
    }

    // dedupe FINAL berdasar URL ter-resolve (host+path)
    const seenUrl = new Set<string>();
    serp.results = serp.results.filter((r) => {
      try {
        const u = new URL(r.url);
        const k = u.host.toLowerCase() + u.pathname.replace(/\/+$/, '');
        if (seenUrl.has(k)) return false;
        seenUrl.add(k);
        return true;
      } catch {
        return true;
      }
    });
    const items: SearchItem[] = serp.results.slice(0, limit).map((r, i) => ({
      rank: i + 1,
      title: r.title,
      url: r.url,
      snippet: r.snippet,
      source: r.source || undefined,
    }));

    log(`ok count=${items.length}${serp.answerBox ? ' +answerBox' : ''} ${Date.now() - started}ms`);
    return {
      ok: items.length > 0,
      engine: 'chrome-cdp',
      query,
      count: items.length,
      results: items,
      tookMs: Date.now() - started,
      answerBox: serp.answerBox || undefined,
      knowledgeGraph: serp.knowledgeGraph || undefined,
      warning: items.length ? undefined : 'serp-tanpa-hasil',
    };
  } finally {
    await closePage(s).catch(() => undefined);
  }
}

export function browserSearchAvailable(): boolean {
  return env.browserSearch !== 'off' && detectBrowserExec() !== null;
}
