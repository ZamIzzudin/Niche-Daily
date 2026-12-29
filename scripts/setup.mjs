/** Wizard setup pertama: membuat .env dan persona/persona.json. Tanpa dependency. */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const envPath = join(root, '.env');
const personaPath = join(root, 'persona', 'persona.json');

const rl = createInterface({ input: process.stdin });
const lines = rl[Symbol.asyncIterator]();

async function ask(question, fallback = '') {
  process.stdout.write(`${question}${fallback ? ` [${fallback}]` : ''}: `);
  const { value, done } = await lines.next();
  if (done) {
    console.error('\nSetup dibatalkan, tidak ada file yang diubah.');
    process.exit(1);
  }
  return value.trim() || fallback;
}

async function askValid(question, fallback, clean, hint) {
  for (;;) {
    const value = clean(await ask(question, fallback));
    if (value) return value;
    console.log(`  ${hint}`);
  }
}

/** 0812... / +62 812... → 62812... */
function cleanPhone(raw) {
  const digits = raw.replace(/\D/g, '').replace(/^0/, '62');
  return /^\d{10,15}$/.test(digits) ? digits : '';
}

console.log('\nNiche Daily — setup\n');

if (existsSync(envPath) && !/^y/i.test(await ask('.env sudah ada. Timpa? (y/N)'))) {
  console.log('Tidak ada yang diubah.');
  process.exit(0);
}

const values = {
  API_BASE_URL: await ask('URL API LLM (kompatibel OpenAI)', 'https://api.openai.com/v1'),
  API_KEY: await askValid('API key', '', (v) => v, 'API key wajib diisi.'),
  API_MODEL: await ask('Model chat', 'gpt-4o-mini'),
  AUTHORIZED_PHONE: await askValid(
    'Nomor WhatsApp KAMU, yang akan mengobrol dengan bot (mis. 0812...)',
    '',
    cleanPhone,
    'Nomor tidak valid, contoh: 081234567890'
  ),
  API_TOKEN: randomBytes(18).toString('hex'),
};
const userName = await ask('Nama panggilanmu', 'Kamu');
const yes = (answer) => String(!/^(n|t)/i.test(answer)); // n/no/tidak → false
values.ENABLE_CYCLE = yes(await ask('Persona punya siklus bulanan? (y/n)', 'y'));
values.ENABLE_RAMADAN = yes(await ask('Persona merayakan Ramadan & Lebaran? (y/n)', 'y'));

let env = readFileSync(join(root, '.env.example'), 'utf8');
for (const [key, value] of Object.entries(values)) {
  env = env.replace(new RegExp(`^${key}=.*$`, 'm'), () => `${key}=${value}`);
}
writeFileSync(envPath, env, { mode: 0o600 });

if (!existsSync(personaPath)) {
  const persona = JSON.parse(readFileSync(join(root, 'persona', 'example.json'), 'utf8'));
  writeFileSync(personaPath, `${JSON.stringify({ ...persona, userName }, null, 2)}\n`);
}
rl.close();

console.log(`
✓ .env dan persona/persona.json dibuat

Password dashboard (tersimpan di .env sebagai API_TOKEN):
  ${values.API_TOKEN}

Langkah berikutnya:
  1. Ubah persona/persona.json sesuai karakter yang kamu mau (opsional)
  2. docker compose up -d --build
  3. docker compose exec niche-daily npm run seed
  4. Buka http://localhost:3000, isi password di atas, lalu scan QR di tab WhatsApp
`);
