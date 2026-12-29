/**
 * Rantai pencarian web Niche-Daily — urutan prioritas:
 *   1. Browser sungguhan via CDP (Chrome) — membaca konten LANGSUNG dari
 *      halaman yang dirender (SERP + answer box + deep-read isi halaman).
 *      Inilah kualitas yang paling disukai: apa yang browser lihat, itu
 *      yang kita dapat.
 *   2. Research router (API publik per-intent + ddg) — fallback cepat &
 *      anti-blokir. Dipakai bila Chrome tidak ada
 *      di environment atau Google memblokir.
 *   3. Camofox (browser anti-detection REST) — hanya bila dikonfigurasi
 *      eksplisit (CAMOFOX_URL non-default).
 *
 * Semua engine mengembalikan SearchProviderResult yang sama — pemanggil
 * (bot google_search, topics) tidak perlu tahu engine mana yang menang.
 */

import { env } from '../../config/env';
import type { SearchProviderResult } from '../../domain/bots/searchTypes';
import { browserSearchAvailable, runBrowserSearch } from './cdp-browser';
import { runCamofoxSearch } from './camofox';
import { runResearchSearch } from './research';

export interface WebSearchOptions {
  query: string;
  limit?: number;
  userId?: string;
  log?: (msg: string, extra?: unknown) => void;
  /** Deep-read isi halaman N hasil teratas via browser (default 2; 0 = tidak). */
  deepRead?: number;
}

const camofoxConfigured = (): boolean =>
  Boolean(env.camofoxUrl) && env.camofoxUrl !== 'http://localhost:9377';

export async function runWebSearch(options: WebSearchOptions): Promise<SearchProviderResult> {
  const log = options.log || ((m: string) => console.log('[search]', m));
  const attempts: string[] = [];

  // 1) Browser CDP — mesin utama
  if (browserSearchAvailable()) {
    try {
      const r = await runBrowserSearch({
        query: options.query,
        limit: options.limit,
        log,
        deepRead: options.deepRead ?? 2,
      });
      if (r.ok && r.results.length) return r;
      attempts.push(`chrome-cdp: ${r.warning || 'kosong'}`);
    } catch (e) {
      attempts.push(`chrome-cdp: ${e instanceof Error ? e.message : String(e)}`);
    }
  } else if (env.browserSearch !== 'off') {
    attempts.push('chrome-cdp: tidak tersedia (executable tidak ketemu)');
  }

  // 2) Research router — fallback
  try {
    const r = await runResearchSearch({ query: options.query, limit: options.limit, log });
    if (r.ok && r.results.length) return r;
    attempts.push(`research: ${r.warning || 'kosong'}`);
  } catch (e) {
    attempts.push(`research: ${e instanceof Error ? e.message : String(e)}`);
  }

  // 3) Camofox — terakhir, hanya bila dikonfigurasi eksplisit
  if (camofoxConfigured()) {
    try {
      const r = await runCamofoxSearch({
        query: options.query,
        limit: options.limit,
        log,
        userId: options.userId,
      });
      if (r.ok && r.results.length) return r;
      attempts.push(`camofox: ${r.warning || 'kosong'}`);
    } catch (e) {
      attempts.push(`camofox: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  const fallback: SearchProviderResult = {
    ok: false,
    engine: 'chain',
    query: options.query,
    count: 0,
    results: [],
    tookMs: 0,
    warning: attempts.join(' | ') || 'semua mesin gagal',
  };
  log(`gagal semua — ${fallback.warning}`);
  return fallback;
}
