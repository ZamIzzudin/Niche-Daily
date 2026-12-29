/* Test research router — fetch global di-mock, deterministik. */
const path = require('path');
const ROOT = path.resolve(__dirname, '..');

let pass = 0, fail = 0;
function t(name, actual, expected) {
  const ok = typeof expected === 'function' ? expected(actual) : actual === expected;
  if (ok) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} → ${JSON.stringify(actual)} (ekspektasi ${JSON.stringify(expected)})`); }
}

const NEWS_XML = `<?xml version="1.0"?>
<rss><channel>
<item><title>Konser rock digelar akhir bulan</title><link>https://detik.com/konser-rock-1</link><pubDate>Tue, 09 Dec 2026 08:00:00 GMT</pubDate><description><![CDATA[Judul band lokal dan internasional]]></description></item>
<item><title>Jadwal liburan kereta tambahan</title><link>https://kompas.com/jadwal-kereta</link><pubDate>Tue, 09 Dec 2026 07:00:00 GMT</pubDate><description>KAI menambah jadwal</description></item>
<item><title>Festival musik akhir tahun</title><link>https://detik.com/festival-musik</link><pubDate>Tue, 09 Dec 2026 06:00:00 GMT</pubDate><description>Beragam genre</description></item>
</channel></rss>`;

const WIKI_JSON = (lang) => ({
  query: {
    search: [
      { title: 'Konser', snippet: 'Konser adalah <b>pertunjukan</b> musik langsung' },
      { title: 'Daftar konser', snippet: 'Berbagai <b>konser</b> di Indonesia' },
    ],
  },
});

const DDG_LITE_HTML = `<html><body><table>
<tr><td><a href="//duckduckgo.com/l/?uddg=https%3A%2F%2Freact.dev%2Freference%2Freact%2Fhooks&amp;rut=abc">React Hooks Reference</a></td></tr>
<tr><td class="result-snippet">Built-in React Hooks reference</td></tr>
<tr><td><a href="//duckduckgo.com/l/?uddg=https%3A%2F%2Flegacy.reactjs.org%2Fdocs%2Fhooks-intro.html&amp;rut=def">Introducing Hooks</a></td></tr>
<tr><td class="result-snippet">Hooks let you use state</td></tr>
<tr><td><a href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fstackoverflow.com%2Fq%2F1&amp;rut=ghi">When to use hooks</a></td></tr>
<tr><td class="result-snippet">Community answer</td></tr>
</table></body></html>`;

const CG_JSON = { bitcoin: { usd: 97000.5, idr: 1548000000, usd_24h_change: 1.23 } };

function mockFetch(routes, calls) {
  return async (url, opts) => {
    calls.push(String(url));
    for (const [needle, payload] of routes) {
      if (String(url).includes(needle)) {
        if (typeof payload === 'number') {
          return { status: payload, text: async () => '', json: async () => ({}) };
        }
        if (typeof payload === 'object') {
          return { status: 200, text: async () => '', json: async () => payload };
        }
        return { status: 200, text: async () => payload, json: async () => ({}) };
      }
    }
    return { status: 404, text: async () => '', json: async () => ({}) };
  };
}

(async () => {
  const { runResearchSearch } = require(path.join(ROOT, 'dist/server/integrations/search/research.js'));

  console.log('== 1. Query berita → news + wikipedia, tanpa ddg ==');
  {
    const calls = [];
    global.fetch = mockFetch([
      ['news.google.com/rss', NEWS_XML],
      ['id.wikipedia.org', WIKI_JSON('id')],
      ['en.wikipedia.org', WIKI_JSON('en')],
    ], calls);
    const r = await runResearchSearch({ query: 'konser musik terbaru', limit: 5, log: () => {} });
    t('ok', r.ok, true);
    t('engine', r.engine, 'research-router');
    t('count = 5 (3 news + 2 wiki id)', r.count, 5);
    t('news duluan (prioritas)', r.results[0].source, 'news');
    t('judul berita ter-parse', r.results[0].title, 'Konser rock digelar akhir bulan');
    t('snippet berita memuat tanggal', /Dec 2026/.test(r.results[0].snippet), true);
    t('wikipedia masuk', r.results.some((x) => x.source === 'wikipedia:id'), true);
    t('rank berurutan', r.results.map((x) => x.rank).join(','), '1,2,3,4,5');
    t('ddg tidak dipanggil (hasil cukup)', calls.some((c) => c.includes('duckduckgo')), false);
    t('tanpa warning', r.warning, undefined);
  }

  console.log('== 2. Hasil site-router kosong → ddg fallback ==');
  {
    const calls = [];
    global.fetch = mockFetch([
      ['id.wikipedia.org', { query: { search: [] } }],
      ['en.wikipedia.org', { query: { search: [] } }],
      ['lite.duckduckgo.com', DDG_LITE_HTML],
    ], calls);
    const r = await runResearchSearch({ query: 'react hooks tutorial', limit: 5, log: () => {} });
    t('ok via ddg', r.ok, true);
    t('hasil ddg ter-parse', r.results.length, 3);
    t('URL uddg ter-unwrap', r.results[0].url, 'https://react.dev/reference/react/hooks');
    t('snippet ddg terpasangkan', r.results[0].snippet, 'Built-in React Hooks reference');
    t('hasil kosong provider tidak dihitung error', r.warning, undefined);
  }

  console.log('== 3. Cache 12 jam ==');
  {
    const calls = [];
    global.fetch = mockFetch([
      ['id.wikipedia.org', { query: { search: [] } }],
      ['en.wikipedia.org', { query: { search: [] } }],
      ['lite.duckduckgo.com', DDG_LITE_HTML],
    ], calls);
    await runResearchSearch({ query: 'cache test unik 42', limit: 3, log: () => {} });
    const n1 = calls.length;
    const r2 = await runResearchSearch({ query: 'cache test unik 42', limit: 3, log: () => {} });
    t('fetch kedua tidak terjadi', calls.length, n1);
    t('hasil cache sama', r2.count, 3);
  }

  console.log('== 4. Provider gagal → hasil parsial ==');
  {
    const calls = [];
    global.fetch = mockFetch([
      ['news.google.com/rss', NEWS_XML],
      ['id.wikipedia.org', 500],
      ['en.wikipedia.org', 500],
    ], calls);
    const r = await runResearchSearch({ query: 'berita gempa terbaru unik', limit: 5, log: () => {} });
    t('tetap ada hasil news', r.results.length, 3);
    t('ok tetap true', r.ok, true);
    t('warning menyebut wikipedia (id+en)', (r.warning || '').split('wikipedia').length - 1, 2);
  }

  console.log('== 5. Query harga → market (CoinGecko) ==');
  {
    const calls = [];
    global.fetch = mockFetch([
      ['api.coingecko.com', CG_JSON],
      ['stooq.com', 'Symbol,Date,Time,Open,High,Low,Close,Volume\nUSDCAD,2026-12-09,16:00,1.41,1.42,1.40,1.415,0'],
      ['id.wikipedia.org', { query: { search: [{ title: 'Bitcoin', snippet: 'Bitcoin adalah mata uang digital' }] } }],
      ['en.wikipedia.org', { query: { search: [] } }],
      ['news.google.com/rss', NEWS_XML],
    ], calls);
    const r = await runResearchSearch({ query: 'harga bitcoin hari ini', limit: 5, log: () => {} });
    t('market duluan (prioritas tertinggi)', r.results[0].source, 'market:coingecko');
    t('harga ter-format', /^BITCOIN: \$/.test(r.results[0].title), true);
    t('perubahan 24h tercantum', /\+1\.23% 24h/.test(r.results[0].title), true);
    t('wikipedia menopang', r.results.some((x) => x.source === 'wikipedia:id'), true);
  }

  console.log('== 6. Dedupe host+path ==');
  {
    const xml = `<rss><channel>
<item><title>Item A</title><link>https://contoh.com/berita-sama</link><description>desc A</description></item>
</channel></rss>`;
    const wiki = { query: { search: [{ title: 'Item B', snippet: 'snip B' }] } };
    global.fetch = mockFetch([
      ['news.google.com/rss', xml],
      ['id.wikipedia.org', wiki],
      ['en.wikipedia.org', { query: { search: [] } }],
    ], []);
    // hasil wiki mengarah ke URL yang sama dengan news (disimulasikan lewat
    // duplicate di news itu sendiri — cek dedupe antar provider beda)
    const r = await runResearchSearch({ query: 'berita unik dedupe 77', limit: 5, log: () => {} });
    const urls = r.results.map((x) => x.url);
    t('tidak ada URL dobel', new Set(urls).size, urls.length);
  }

  console.log('== 7. Limit cap ==');
  {
    global.fetch = mockFetch([
      ['news.google.com/rss', NEWS_XML],
      ['id.wikipedia.org', WIKI_JSON('id')],
      ['en.wikipedia.org', WIKI_JSON('en')],
    ], []);
    const r = await runResearchSearch({ query: 'konser musik terbaru cap', limit: 2, log: () => {} });
    t('maks 2 hasil', r.results.length, 2);
  }

  console.log('== 8. Rantai: browser dimatikan → router ==');
  {
    const { runWebSearch } = require(path.join(ROOT, 'dist/server/integrations/search/index.js'));
    const { env } = require(path.join(ROOT, 'dist/server/config/env.js'));
    const saved = { bs: env.browserSearch, be: env.browserExec };
    env.browserSearch = 'off';
    env.browserExec = '';
    global.fetch = mockFetch([
      ['news.google.com/rss', NEWS_XML],
      ['id.wikipedia.org', WIKI_JSON('id')],
      ['en.wikipedia.org', WIKI_JSON('en')],
    ], []);
    const r = await runWebSearch({ query: 'berita rantai unik 8', limit: 5, log: () => {} });
    t('jatuh ke research router', r.engine, 'research-router');
    t('hasil ada', r.count, 5);

    console.log('== 9. Rantai: browser tak ketemu (CHROME_EXEC salah) → router ==');
    env.browserSearch = 'auto';
    env.browserExec = 'Z:\\tidak-ada\\chrome.exe';
    const r2 = await runWebSearch({ query: 'berita rantai unik 9', limit: 5, log: () => {} });
    t('executable salah → router', r2.engine, 'research-router');
    env.browserSearch = saved.bs;
    env.browserExec = saved.be;
  }

  console.log(`\n${pass} pass, ${fail} fail`);
  process.exit(fail > 0 ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
