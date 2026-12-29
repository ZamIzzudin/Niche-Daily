/** Menjalankan semua tes offline secara paralel, tanpa .env, database, atau jaringan. */
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const env = {
  ...process.env,
  API_KEY: 'test',
  API_TOKEN: 'test',
  AUTHORIZED_PHONE: '6281200000002',
  API_BASE_URL: 'http://127.0.0.1:9',
  MONGODB_URI: 'mongodb://127.0.0.1:9/test',
  TIMEZONE: 'Asia/Jakarta',
};

const jobs = [
  ...readdirSync(join(root, 'scripts'))
    .filter((f) => /^test-.*\.cjs$/.test(f))
    .map((f) => [join('scripts', f)]),
  ['--test', 'server/domain/tools/sandbox.test.cjs'],
  ['--test', 'server/utils/emoji.test.cjs', 'server/utils/emoji-top.test.cjs'],
];

let failed = 0;
async function worker() {
  for (let args = jobs.shift(); args; args = jobs.shift()) {
    const { code, output } = await new Promise((resolve) => {
      let output = '';
      const child = spawn(process.execPath, args, { cwd: root, env, timeout: 60_000 });
      child.stdout.on('data', (c) => (output += c));
      child.stderr.on('data', (c) => (output += c));
      child.on('close', (code) => resolve({ code, output }));
    });
    console.log(`${code === 0 ? '✓' : '✗'} ${args.at(-1)}`);
    if (code !== 0) {
      failed++;
      console.log(output);
    }
  }
}
await Promise.all(Array.from({ length: 4 }, worker));
console.log(failed ? `\n${failed} gagal` : '\nSemua tes lolos');
process.exit(failed ? 1 : 0);
