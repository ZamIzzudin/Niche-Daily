/* Tes kustomisasi persona: perkenalan, perubahan lewat chat, dan gaya bicara. */
const path = require('path');
const { PersonaService } = require(path.resolve(__dirname, '..', 'dist/server/domain/persona/service.js'));

let pass = 0;
let fail = 0;
const check = (label, ok) => {
  ok ? pass++ : fail++;
  console.log(`  ${ok ? '✅' : '❌'} ${label}`);
};

const writes = [];
const db = { personas: { findOne: async () => null, updateOne: async (_q, u) => writes.push(u.$set) } };
const reply = (json) => ({ chat: async () => ({ content: JSON.stringify(json), toolCalls: [] }) });

(async () => {
  const svc = new PersonaService(db, reply({
    name: 'Bima', role: 'sahabat', speechStyle: 'singkat', bio: 'Aku mahasiswa di Malang.', interests: ['catur'],
  }));

  const intro = await svc.createFromIntro('u1', 'kamu Bima, sahabatku');
  check('perkenalan menyimpan latar hidup', intro.selfProfile.bio === 'Aku mahasiswa di Malang.');
  check('perkenalan menyimpan minat', intro.selfProfile.interests[0] === 'catur');

  const bare = await new PersonaService(db, reply({ name: 'Bima' })).createFromIntro('u1', 'kamu Bima');
  check('tanpa latar tidak membuat selfProfile kosong', bare.selfProfile === undefined);

  writes.length = 0;
  const changed = await svc.updateFromChat('u1', { role: 'kakak', traits: 'tegas, sabar', userId: 'lain', onboarded: false });
  check('peran dan relasi berubah bersama', writes[0].role === 'kakak' && writes[0].relationshipToUser === 'kakak');
  check('sifat dipecah jadi daftar', writes[0].traits.join('|') === 'tegas|sabar');
  check('field di luar persona ditolak', !('userId' in writes[0]) && !('onboarded' in writes[0]) && changed.length === 3);

  writes.length = 0;
  check('tanpa perubahan tidak menulis apa pun', (await svc.updateFromChat('u1', { name: '  ' })).length === 0 && !writes.length);

  const base = { name: 'Bima', role: 'mentor', traits: ['tegas'], relationshipToUser: 'mentor', userName: 'Sari' };
  const formal = { ...base, speechStyle: 'formal dan rapi' };
  const casual = { ...base, speechStyle: 'multipesan, santai' };
  check('gaya formal tidak dapat contoh chat santai', !svc.getStyleFewShotMessages(formal).length && !svc.buildSystemPrompt({ persona: formal }).includes('STYLE CANON'));
  check('gaya santai dapat contoh chat', svc.getStyleFewShotMessages(casual).length > 0);
  check('identitas masuk prompt', svc.buildSystemPrompt({ persona: formal }).includes('Kamu adalah Bima, berperan sebagai mentor bagi Sari'));

  console.log(`\n${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
})();
