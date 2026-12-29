/**
 * Web search "research router" — : intent-aware site-router + engine umum.
 *
 * Kenapa bukan Google SERP scraping (camofox): hasil kacau/rate-limited dan
 * butuh server browser terpisah. Router ini menembak API PUBLIK resmi
 * sesuai intent query — tanpa key, tanpa browser, jalan di container:
 *
 *   news      → Google News RSS (hl=id)          : berita/jadwal/acara/terkini
 *   market    → CoinGecko + Stooq CSV            : harga crypto/kurs/saham
 *   social    → Reddit RSS + Bluesky API         : opini/sentimen netizen
 *   docsites  → llms.txt / sitemap.xml           : query menyebut domain docs
 *   wikipedia → Wikipedia API (id + en)          : topik umum
 *   github    → GitHub search API                : repo
 *   stackex   → StackExchange API                : error/bug/stackoverflow
 *   hn        → HN Algolia API                   : diskusi teknis
 *   ddg       → lite.duckduckgo.com / html       : engine umum TERAKHIR,
 *               hanya bila site-router < 3 hasil (race 5 dtk)
 *
 * Merge berprioritas provider → dedupe host+path → cap limit.
 * Provider gagal = hasil parsial (errors dilaporkan, tidak menjatuhkan lain).
 * Cache in-memory 12 jam per (query, limit).
 */

import type { SearchItem, SearchProviderResult } from '../../domain/bots/searchTypes';

// ── util bersama ─────────────────────────────────────────────────────────────

/** UA browser desktop untuk endpoint nonofficial (sebagian menolak UA bot). */
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
/** UA jujur untuk API resmi (Wikipedia, GitHub, …). */
const RESEARCH_UA = 'NicheDailyResearch/0.1 (+personal assistant research)';

function decodeEntities(s: string): string {
  return String(s)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)));
}

function htmlToPlain(html: string): string {
  return decodeEntities(
    String(html)
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/\s+/g, ' ')
    .trim();
}

async function httpJson<T>(
  url: string,
  opts: { ua?: string; timeoutMs?: number } = {}
): Promise<{ status: number; data: T }> {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
    headers: { 'user-agent': opts.ua ?? RESEARCH_UA, accept: 'application/json' },
  });
  return { status: res.status, data: (await res.json()) as T };
}

async function httpText(
  url: string,
  opts: { ua?: string; timeoutMs?: number; accept?: string } = {}
): Promise<{ status: number; text: string }> {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(opts.timeoutMs ?? 12_000),
    headers: {
      'user-agent': opts.ua ?? BROWSER_UA,
      accept: opts.accept ?? 'text/html,application/xhtml+xml,*/*;q=0.8',
    },
  });
  return { status: res.status, text: (await res.text()).slice(0, 2 * 1024 * 1024) };
}

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  const guard = new Promise<never>((_, rej) => {
    t = setTimeout(() => rej(new Error(label)), ms);
  });
  return Promise.race([p, guard]).finally(() => clearTimeout(t)) as Promise<T>;
}

// ── tipe internal ────────────────────────────────────────────────────────────

interface SearchResultRaw {
  title: string;
  url: string;
  snippet: string;
  source: string;
}

interface SearchProvider {
  name: string;
  matches: (q: string) => boolean;
  search: (query: string, opts: { limit: number }) => Promise<SearchResultRaw[]>;
}

// ── provider: news (Google News RSS) ────────────────────────────────────────

function extractXml(tag: string, block: string): string {
  const m = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i').exec(block);
  if (!m) return '';
  return decodeEntities(m[1].replace(/<!\[CDATA\[|\]\]>/g, '')).trim();
}

function parseNewsRss(xml: string, limit: number): SearchResultRaw[] {
  const out: SearchResultRaw[] = [];
  for (const item of xml.match(/<item>[\s\S]*?<\/item>/g) ?? []) {
    const title = extractXml('title', item);
    const link = extractXml('link', item);
    if (!title || !link) continue;
    const pub = extractXml('pubDate', item);
    const desc = htmlToPlain(extractXml('description', item)).slice(0, 180);
    out.push({
      title,
      url: link,
      snippet: `${desc}${pub ? `, ${pub}` : ''}`.slice(0, 240),
      source: 'news',
    });
    if (out.length >= limit) break;
  }
  return out;
}

const newsProvider: SearchProvider = {
  name: 'news',
  matches: (q) =>
    /berita|news|kasus|kejadian|terbaru|terkini|update|jadwal|konser|festival|acara|event|peluncuran|launch|hari ini|minggu ini|bulan ini/i.test(
      q
    ),
  search: async (query, opts) => {
    const q = encodeURIComponent(query);
    const { status, text } = await httpText(
      `https://news.google.com/rss/search?q=${q}&hl=id&gl=ID&ceid=ID:id`
    );
    if (status >= 400) throw new Error(`google news rss http ${status}`);
    const results = parseNewsRss(text, Math.min(opts.limit, 5));
    if (!results.length)
      throw new Error('google news rss: no items (query mungkin terlalu spesifik)');
    return results;
  },
};

// ── provider: market (CoinGecko + Stooq) ────────────────────────────────────

const COINS: Record<string, string> = {
  btc: 'bitcoin', bitcoin: 'bitcoin', eth: 'ethereum', ethereum: 'ethereum',
  sol: 'solana', solana: 'solana', bnb: 'binancecoin', xrp: 'ripple',
  doge: 'dogecoin', ada: 'cardano', link: 'chainlink', avax: 'avalanche-2',
  dot: 'polkadot', ltc: 'litecoin', matic: 'matic-network', usdt: 'tether',
  usdc: 'usd-coin',
};

interface CgPrice {
  [id: string]: { usd?: number; idr?: number; usd_24h_change?: number };
}

const idrFmt = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 0 });

async function cryptoQuotes(query: string): Promise<SearchResultRaw[]> {
  const tokens = query.toLowerCase().match(/[a-z]+/g) ?? [];
  const ids = [...new Set(tokens.map((t) => COINS[t]).filter(Boolean))].slice(0, 4);
  if (!ids.length) return [];
  const { data } = await httpJson<CgPrice>(
    `https://api.coingecko.com/api/v3/simple/price?ids=${ids.join(',')}&vs_currencies=usd,idr&include_24hr_change=true`
  );
  return ids
    .filter((id) => data[id]?.usd !== undefined)
    .map((id) => {
      const p = data[id]!;
      const chg =
        p.usd_24h_change !== undefined
          ? ` (${p.usd_24h_change >= 0 ? '+' : ''}${p.usd_24h_change.toFixed(2)}% 24h)`
          : '';
      return {
        title: `${id.toUpperCase()}: $${p.usd!.toLocaleString('en-US')}${chg}`,
        url: `https://www.coingecko.com/en/coins/${id}`,
        snippet: `CoinGecko spot · Rp${idrFmt.format(p.idr ?? 0)}/unit, harga live, verifikasi di halaman coin`,
        source: 'market:coingecko',
      };
    });
}

function stooqSymbols(query: string): string[] {
  const out: string[] = [];
  const fx = query
    .toLowerCase()
    .match(/\b(usd|eur|jpy|gbp|sgd|aud)\s+(idr|usd|eur|jpy|gbp|sgd|aud)\b/);
  if (fx && fx[1] !== fx[2]) out.push(`${fx[1]}${fx[2]}`);
  for (const t of query.match(/\$([A-Za-z]{1,5})\b/g) ?? [])
    out.push(`${t.slice(1).toLowerCase()}.us`);
  return [...new Set(out)].slice(0, 3);
}

async function stooqQuotes(query: string): Promise<SearchResultRaw[]> {
  const syms = stooqSymbols(query);
  if (!syms.length) return [];
  const out: SearchResultRaw[] = [];
  for (const s of syms) {
    const { status, text } = await httpText(
      `https://stooq.com/q/l/?s=${s}&f=sd2t2ohlcv&h&e=csv`
    );
    if (status !== 200) continue;
    const [header, row] = text.trim().split(/\r?\n/);
    const cols = header?.split(',') ?? [];
    const vals = row?.split(',') ?? [];
    const get = (k: string) => vals[cols.indexOf(k)] ?? '';
    const close = Number(get('Close'));
    if (!close) continue;
    out.push({
      title: `${s.toUpperCase()}: ${close.toLocaleString('en-US')} (${get('Date')} ${get('Time')})`,
      url: `https://stooq.com/q/?s=${s}`,
      snippet: `Stooq delayed quote · Open ${get('Open')} High ${get('High')} Low ${get('Low')}, bukan realtime`,
      source: 'market:stooq',
    });
  }
  return out;
}

const marketProvider: SearchProvider = {
  name: 'market',
  matches: (q) =>
    /\bharga\b|\bprice\b|\bkurs\b|nilai tukar|pergerakan|\bcrypto\b|\bsaham\b|\bstock\b|\busdt?\b|\bidr\b/i.test(
      q
    ) ||
    /\$[A-Za-z]{1,5}\b/.test(q) ||
    Object.keys(COINS).some((c) => new RegExp(`\\b${c}\\b`, 'i').test(q)),
  search: async (query) => {
    const [crypto, stooq] = await Promise.all([
      cryptoQuotes(query).catch(() => []),
      stooqQuotes(query).catch(() => []),
    ]);
    return [...crypto, ...stooq];
  },
};

// ── provider: social (Reddit RSS + Bluesky) ─────────────────────────────────

function atomField(tag: string, block: string): string {
  const m = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i').exec(block);
  return m ? decodeEntities(m[1].replace(/<!\[CDATA\[|\]\]>/g, '')).trim() : '';
}

async function reddit(query: string, limit: number): Promise<SearchResultRaw[]> {
  const { status, text } = await httpText(
    `https://www.reddit.com/search.rss?q=${encodeURIComponent(query)}&sort=top&t=month&limit=${Math.min(limit, 4)}`
  );
  if (status >= 400) throw new Error(`reddit rss http ${status}`);
  const out: SearchResultRaw[] = [];
  for (const entry of text.match(/<entry>[\s\S]*?<\/entry>/g) ?? []) {
    const title = atomField('title', entry);
    const linkM = /<link[^>]*href="([^"]+)"/.exec(entry);
    if (!title || !linkM) continue;
    const content = htmlToPlain(atomField('content', entry)).slice(0, 200);
    out.push({ title, url: linkM[1], snippet: content, source: 'reddit' });
    if (out.length >= Math.min(limit, 4)) break;
  }
  return out;
}

interface BskySearch {
  posts?: Array<{
    post: { uri: string; author: { handle: string }; record: { text: string } };
  }>;
}

async function bluesky(query: string, limit: number): Promise<SearchResultRaw[]> {
  const { status, data } = await httpJson<BskySearch>(
    `https://public.api.bsky.app/xrpc/app.bsky.feed.searchPosts?q=${encodeURIComponent(query)}&limit=${Math.min(limit, 4)}`
  );
  if (status >= 400) throw new Error(`bluesky http ${status}`);
  return (data.posts ?? []).map(({ post }) => {
    const rkey = post.uri.split('/').pop()!;
    return {
      title: post.record.text.slice(0, 100).replace(/\s+/g, ' '),
      url: `https://bsky.app/profile/${post.author.handle}/post/${rkey}`,
      snippet: post.record.text.slice(0, 240).replace(/\s+/g, ' '),
      source: 'bluesky',
    };
  });
}

const socialProvider: SearchProvider = {
  name: 'social',
  matches: (q) =>
    /sentimen|sentiment|opini|pendapat|reaksi|netizen|orang (bilang|kata)|what do people|public opinion|\bkomen\b|comment/i.test(
      q
    ),
  search: async (query, opts) => {
    const [rd, bs] = await Promise.all([
      reddit(query, opts.limit).catch((e: Error) => {
        throw new Error(`reddit: ${e.message}`);
      }),
      bluesky(query, opts.limit).catch(() => []),
    ]);
    return [...rd, ...bs];
  },
};

// ── provider: docsites (llms.txt / sitemap) ─────────────────────────────────

const DOMAIN_RE =
  /(?:^|\s)((?:[a-z0-9][a-z0-9-]*\.)+(?:com|org|dev|io|net|app|ai|co|gg|sh|me|xyz|studio))(?=[\s,.]|$)/i;
const SKIP_HOSTS =
  /^(www\.)?(google|duckduckgo|bing|youtube|facebook|instagram|twitter|x|tiktok|reddit|wikipedia|news\.google|linkedin)\./i;

function pickDocsDomain(query: string): { domain: string; keywords: string } | null {
  const m = DOMAIN_RE.exec(query);
  if (!m) return null;
  const domain = m[1].toLowerCase();
  if (SKIP_HOSTS.test(domain)) return null;
  return {
    domain,
    keywords: query.replace(m[1], ' ').replace(/[^\p{L}\p{N}\s-]/gu, ' ').trim(),
  };
}

function scoreLine(line: string, keywords: string[]): number {
  const low = line.toLowerCase();
  return keywords.filter((k) => k.length > 2 && low.includes(k)).length;
}

async function fromLlmsTxt(
  domain: string,
  keywords: string,
  limit: number
): Promise<SearchResultRaw[]> {
  const { status, text } = await httpText(`https://${domain}/llms.txt`, { timeoutMs: 8_000 });
  if (status >= 400 || !text) return [];
  const out: SearchResultRaw[] = [];
  const lines = text.split(/\r?\n/).slice(0, 2000);
  const kw = keywords.split(/\s+/);
  for (const line of lines) {
    const m = /^\s*[-*]\s*\[([^\]]+)\]\(([^)]+)\)(?::\s*(.*))?/.exec(line);
    if (!m) continue;
    const score = scoreLine(`${m[3] ?? ''} ${m[1]}`, kw);
    if (score === 0) continue;
    out.push({
      title: m[1],
      url: new URL(m[2], `https://${domain}/`).href,
      snippet: (m[3] ?? 'official docs').slice(0, 240),
      source: `docs:${domain}`,
    });
    if (out.length >= limit) break;
  }
  return out;
}

const docsitesProvider: SearchProvider = {
  name: 'docsites',
  matches: (q) => pickDocsDomain(q) !== null,
  search: async (query, opts) => {
    const picked = pickDocsDomain(query);
    if (!picked) return [];
    const limit = Math.min(opts.limit, 4);
    try {
      const viaLlms = await fromLlmsTxt(picked.domain, picked.keywords, limit);
      if (viaLlms.length) return viaLlms;
    } catch {
      /* lanjut sitemap */
    }
    const { status, text } = await httpText(`https://${picked.domain}/sitemap.xml`, {
      timeoutMs: 8_000,
    });
    if (status >= 400) return [];
    const kw = picked.keywords.split(/\s+/).filter((k) => k.length > 2);
    const out: SearchResultRaw[] = [];
    for (const loc of text.match(/<loc>([^<]+)<\/loc>/g) ?? []) {
      const url = loc.replace(/<\/?loc>/g, '');
      const slug = decodeURIComponent(url).toLowerCase();
      if (!kw.some((k) => slug.includes(k))) continue;
      out.push({
        title: slug.split('/').filter(Boolean).pop() ?? url,
        url,
        snippet: `official docs page (${picked.domain})`,
        source: `docs:${picked.domain}`,
      });
      if (out.length >= limit) break;
    }
    return out;
  },
};

// ── provider: wikipedia (id + en) ───────────────────────────────────────────

interface WikiSearch {
  query?: { search?: Array<{ title: string; snippet: string }> };
}

async function wikiByLang(lang: 'id' | 'en', query: string, limit: number) {
  const url = `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
    query
  )}&srlimit=${Math.min(limit, 4)}&format=json&origin=*`;
  const { status, data } = await httpJson<WikiSearch>(url);
  if (status >= 400) throw new Error(`wikipedia:${lang} http ${status}`);
  return (data.query?.search ?? []).map((hit) => ({
    title: hit.title,
    url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(hit.title.replace(/ /g, '_'))}`,
    snippet: htmlToPlain(hit.snippet).slice(0, 240),
    source: `wikipedia:${lang}`,
  }));
}

const wikipediaProvider: SearchProvider = {
  name: 'wikipedia',
  // Topik umum (non-teknis sekalipun) → ensiklopedia sering jadi pijakan pertama.
  matches: () => true,
  search: async (query, opts) => {
    const [id, en] = await Promise.all([
      wikiByLang('id', query, opts.limit),
      wikiByLang('en', query, opts.limit),
    ]);
    return [...id, ...en];
  },
};

// ── provider: github / stackoverflow / hackernews ───────────────────────────

interface GhSearch {
  items?: Array<{
    full_name: string;
    description: string | null;
    stargazers_count: number;
    language: string | null;
    html_url: string;
  }>;
}

const githubProvider: SearchProvider = {
  name: 'github',
  matches: (q) => /\bgithub\b|\brepo\b|\brepositor/i.test(q),
  search: async (query, opts) => {
    const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(
      query
    )}&per_page=${Math.min(opts.limit, 4)}&sort=stars`;
    const { status, data } = await httpJson<GhSearch>(url);
    if (status >= 400) throw new Error(`github http ${status}`);
    return (data.items ?? []).map((r) => ({
      title: r.full_name,
      url: r.html_url,
      snippet: `${r.description ?? ''}, ★${r.stargazers_count}${
        r.language ? ` · ${r.language}` : ''
      }`
        .trim()
        .slice(0, 240),
      source: 'github',
    }));
  },
};

interface SeSearch {
  items?: Array<{
    title: string;
    link: string;
    score: number;
    answer_count: number;
    is_answered: boolean;
  }>;
}

const stackexProvider: SearchProvider = {
  name: 'stackoverflow',
  matches: (q) =>
    /stack ?overflow|stack ?exchange|stackoverflow|\berror\b|\bexception\b|traceback|\bbug\b/i.test(
      q
    ),
  search: async (query, opts) => {
    const url = `https://api.stackexchange.com/2.3/search/advanced?order=desc&sort=relevance&q=${encodeURIComponent(
      query
    )}&site=stackoverflow&pagesize=${Math.min(opts.limit, 4)}`;
    const { status, data } = await httpJson<SeSearch>(url);
    if (status >= 400) throw new Error(`stackexchange http ${status}`);
    return (data.items ?? []).map((it) => ({
      title: decodeEntities(it.title),
      url: it.link,
      snippet: `${it.score} score · ${it.answer_count} answers${
        it.is_answered ? ' · answered' : ''
      }`,
      source: 'stackoverflow',
    }));
  },
};

interface HnSearch {
  hits?: Array<{
    objectID: string;
    title: string | null;
    url: string | null;
    points: number;
    num_comments: number;
  }>;
}

const hnProvider: SearchProvider = {
  name: 'hackernews',
  matches: (q) => /\bhacker ?news\b|\bhn\b|\bdiscussion\b|\bthread\b|opinion/i.test(q),
  search: async (query, opts) => {
    const url = `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(
      query
    )}&hitsPerPage=${Math.min(opts.limit, 4)}`;
    const { status, data } = await httpJson<HnSearch>(url);
    if (status >= 400) throw new Error(`hn algolia http ${status}`);
    return (data.hits ?? [])
      .filter((h) => h.title)
      .map((h) => ({
        title: h.title!,
        url: h.url ?? `https://news.ycombinator.com/item?id=${h.objectID}`,
        snippet: `${h.points} points · ${h.num_comments} comments`,
        source: 'hackernews',
      }));
  },
};

// ── engine umum: DuckDuckGo (lite → html), terakhir ─────────────────────────

function unwrapDdgHref(href: string): string | null {
  const m = /uddg=([^&"']+)/.exec(href);
  if (m) {
    try {
      return decodeURIComponent(m[1]);
    } catch {
      return null;
    }
  }
  if (/^https?:\/\//.test(href)) return href;
  return null;
}

function parseDdgLite(html: string, limit: number): SearchResultRaw[] {
  const out: SearchResultRaw[] = [];
  const linkRe = /<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
  let m: RegExpExecArray | null;
  while ((m = linkRe.exec(html)) && out.length < limit) {
    const url = unwrapDdgHref(decodeEntities(m[1]));
    const title = htmlToPlain(m[2]);
    if (!url || !title) continue;
    out.push({ title, url, snippet: '', source: 'ddg' });
  }
  const snips = [...html.matchAll(/class="result-snippet"[^>]*>([\s\S]*?)<\/td>/g)].map((s) =>
    htmlToPlain(s[1])
  );
  out.forEach((r, i) => {
    if (snips[i]) r.snippet = snips[i].slice(0, 240);
  });
  return out;
}

function parseDdgHtml(html: string, limit: number): SearchResultRaw[] {
  const out: SearchResultRaw[] = [];
  const blockRe =
    /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>([\s\S]*?)(?=<a[^>]+class="result__a"|<\/body>|$)/g;
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(html)) && out.length < limit) {
    const url = unwrapDdgHref(decodeEntities(m[1]));
    const title = htmlToPlain(m[2]);
    if (!url || !title) continue;
    const snip = /class="result__snippet"[^>]*>([\s\S]*?)<\/a>/.exec(m[3]);
    out.push({
      title,
      url,
      snippet: snip ? htmlToPlain(snip[1]).slice(0, 240) : '',
      source: 'ddg',
    });
  }
  return out;
}

const BLOCK_MARKS = /challenge|captcha|anomaly|unfortunately|bots/i;

const ddgSearch = async (
  query: string,
  opts: { limit: number }
): Promise<SearchResultRaw[]> => {
  const q = encodeURIComponent(query);
  const lite = await httpText(`https://lite.duckduckgo.com/lite/?q=${q}`, { timeoutMs: 10_000 });
  if (lite.status === 200 && !BLOCK_MARKS.test(lite.text)) {
    const results = parseDdgLite(lite.text, opts.limit);
    if (results.length) return results;
  }
  const html = await httpText(`https://html.duckduckgo.com/html/?q=${q}`, { timeoutMs: 10_000 });
  if (html.status === 200 && !BLOCK_MARKS.test(html.text)) {
    const results = parseDdgHtml(html.text, opts.limit);
    if (results.length) return results;
  }
  throw new Error('ddg blocked or no results (nonofficial endpoint, coba lagi nanti)');
};

// ── router ───────────────────────────────────────────────────────────────────

/** Urutan prioritas: jawaban langsung (kutipan harga) dulu, lalu berita,
 *  lalu intent lain, umum belakang. Engine umum (ddg) selalu paling akhir. */
const DEFAULT_PROVIDERS: SearchProvider[] = [
  marketProvider,
  newsProvider,
  socialProvider,
  docsitesProvider,
  wikipediaProvider,
  githubProvider,
  stackexProvider,
  hnProvider,
];

const SEARCH_TTL_MS = 12 * 3600_000;
const cache = new Map<string, { at: number; value: SearchProviderResult }>();

function dedupeKey(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host.toLowerCase()}${u.pathname.replace(/\/+$/, '')}`;
  } catch {
    return url.toLowerCase();
  }
}

export async function runResearchSearch(options: {
  query: string;
  limit?: number;
  log?: (msg: string, extra?: unknown) => void;
}): Promise<SearchProviderResult> {
  const query = String(options.query || '').trim();
  const limit = Math.min(10, Math.max(1, Number(options.limit || 5)));
  const log = options.log || ((m: string) => console.log('[research]', m));
  const started = Date.now();
  if (!query) throw new Error('query required');

  // cache 12 jam
  const cacheKey = `${query.toLowerCase()}:${limit}`;
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.at < SEARCH_TTL_MS) {
    log(`cache hit (${Math.round((Date.now() - hit.at) / 60000)} mnt lalu)`);
    return { ...hit.value, tookMs: Date.now() - started };
  }

  const errors: Array<{ provider: string; error: string }> = [];

  // 1) site-router — paralel, gagal satu tidak menjatuhkan lainnya
  const matched = DEFAULT_PROVIDERS.filter((p) => {
    try {
      return p.matches(query);
    } catch {
      return false;
    }
  });
  log(
    `q="${query}" limit=${limit} providers=${matched.map((p) => p.name).join(',') || '(tidak ada)'}`
  );
  const byProvider: Array<{ priority: number; results: SearchResultRaw[] }> = [];
  const settled = await Promise.allSettled(matched.map((p) => p.search(query, { limit })));
  settled.forEach((r, i) => {
    if (r.status === 'fulfilled')
      byProvider.push({ priority: DEFAULT_PROVIDERS.indexOf(matched[i]), results: r.value });
    else
      errors.push({
        provider: matched[i].name,
        error: r.reason instanceof Error ? r.reason.message : String(r.reason),
      });
  });

  // 2) engine umum HANYA bila hasil site-router belum cukup
  const enough = (n: number) => n >= Math.min(3, limit);
  const totalSoFar = () => byProvider.reduce((n, b) => n + b.results.length, 0);
  if (!enough(totalSoFar())) {
    try {
      byProvider.push({
        priority: DEFAULT_PROVIDERS.length,
        results: await withTimeout(
          ddgSearch(query, { limit }),
          5_000,
          'ddg timed out (5s)'
        ),
      });
    } catch (e) {
      errors.push({ provider: 'ddg', error: e instanceof Error ? e.message : String(e) });
    }
  }

  // 3) merge: prioritas provider → dedupe URL → cap
  const seen = new Set<string>();
  const items: SearchItem[] = [];
  for (const { results: rs } of byProvider.sort((a, b) => a.priority - b.priority)) {
    for (const r of rs) {
      if (!/^https?:\/\//i.test(r.url)) continue;
      const k = dedupeKey(r.url);
      if (seen.has(k)) continue;
      seen.add(k);
      items.push({
        rank: items.length + 1,
        title: r.title,
        url: r.url,
        snippet: r.snippet,
        source: r.source,
      });
      if (items.length >= limit) break;
    }
    if (items.length >= limit) break;
  }

  const warning = errors.length
    ? `partial: ${errors.map((e) => `${e.provider} (${e.error})`).join('; ')}`
    : undefined;

  const outcome: SearchProviderResult = {
    ok: items.length > 0,
    engine: 'research-router',
    query,
    count: items.length,
    results: items,
    tookMs: Date.now() - started,
    warning,
  };
  if (outcome.ok) cache.set(cacheKey, { at: Date.now(), value: outcome });
  log(`ok count=${items.length} ${outcome.tookMs}ms${warning ? ` · ${warning}` : ''}`);
  return outcome;
}
