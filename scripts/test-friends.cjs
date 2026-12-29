/**
 * Test KARAKTER TEMAN — background yang berevolusi, rotasi beat,
 * relasi bergeser, fakta jadi tabungan, dan orang lama tak pernah mati.
 */
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const { DramaService } = require(path.join(ROOT, 'dist/server/domain/drama/service.js'));

let pass = 0, fail = 0;
function t(name, actual, expected) {
  const ok = typeof expected === 'function' ? expected(actual) : actual === expected;
  if (ok) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} → ${JSON.stringify(actual)} (ekspektasi ${JSON.stringify(expected)})`); }
}

const env = require(path.join(ROOT, 'dist/server/config/env.js')).env;
env.timezone = 'Asia/Jakarta';

const lifeEvents = [];
const memories = [
  { _id: 'm1', userId: 'u1', content: 'Kinan teman sharing pertamaku di kantor Jakarta', importance: 0.65, category: 'friend', metadata: { friend: 'Kinanti' }, createdAt: new Date(Date.now() - 5 * 86400_000), updatedAt: new Date(), accessCount: 0 },
];
const metaDocs = [];
let personaDoc = { _id: 'p1', userId: 'u1', selfProfile: {
  friends: [
    { name: 'Kinanti', nickname: 'Kinan', birthday: '03-18', note: 'temen sharing pertama di kantor', relationship: 'dekat', background: 'teman sharing pertama di kantor — sering makan siang bareng' },
    { name: 'Dinda', birthday: '07-02', note: 'sahabat kuliah ', relationship: 'baik' },
    { name: 'Laras', nickname: 'Mba Laras', birthday: '01-26', note: 'temen drakor', relationship: 'cekcok' },
  ],
  milestones: [{ id: 'kontrak-kerja-2027', title: 'Kontrak kerja', date: '2027-11-30', kind: 'deadline' }],
} };
let idCounter = 0;
const oid = () => String(++idCounter).padStart(24, '0');

function matches(q) {
  return (d) => {
    for (const [k, v] of Object.entries(q || {})) {
      if (k === '_id') { if (String(d._id) !== String(v)) return false; continue; }
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        const val = d[k];
        if (v.$regex && !v.$regex.test(String(val))) return false;
        if (v.$gte && !(new Date(val) >= new Date(v.$gte) || val >= v.$gte)) return false;
        if (v.$in && !v.$in.includes(val)) return false;
      } else if (d[k] !== v) return false;
    }
    return true;
  };
}
function chainable(docs) {
  const api = { sort: () => api, limit: () => api, toArray: async () => docs };
  return api;
}

// updateOne dengan $set path bertitik + positional $ (array filter)
function applySet(doc, $set) {
  for (const [p, v] of Object.entries($set || {})) {
    const parts = p.split('.');
    if (parts.includes('$')) {
      const arrKey = parts.slice(0, parts.indexOf('$')).join('.');
      const rest = parts.slice(parts.indexOf('$') + 1).join('.');
      // filter array: nama elemen (selfProfile.friends.name: X) di caller —
      // di mock, resolve filter 'selfProfile.friends.name' dari matches
      const arr = arrKey.split('.').reduce((o, k) => (o ? o[k] : undefined), doc);
      if (!Array.isArray(arr)) continue;
      const wantedName = doc.__filterName;
      const el = arr.find((x) => !wantedName || x.name === wantedName);
      if (!el) continue;
      if (rest) el[rest] = v; else Object.assign(el, v);
    } else {
      let o = doc;
      for (let i = 0; i < parts.length - 1; i++) o = o[parts[i]];
      o[parts[parts.length - 1]] = v;
    }
  }
}

const db = {
  lifeEvents: {
    find: (q) => chainable(lifeEvents.filter(matches(q))),
    findOne: async (q) => {
      const docs = lifeEvents.filter(matches(q));
      return docs.length ? docs[docs.length - 1] : null;
    },
    countDocuments: async (q) => lifeEvents.filter(matches(q)).length,
    insertOne: async (doc) => { doc._id = oid(); lifeEvents.push(doc); return { insertedId: doc._id }; },
    updateOne: async (q, upd) => {
      const doc = lifeEvents.find((d) => matches(q)(d));
      if (doc) Object.assign(doc, upd.$set || {});
      return { modifiedCount: 1 };
    },
  },
  memories: {
    find: (q) => chainable(memories.filter(matches(q))),
    insertOne: async (doc) => { doc._id = oid(); memories.push(doc); return { insertedId: doc._id }; },
  },
  meta: {
    findOne: async (q) => metaDocs.find((d) => matches(q)(d)) || null,
    updateOne: async (q, upd) => {
      let doc = metaDocs.find((d) => matches(q)(d));
      if (!doc) { doc = { _id: q._id }; metaDocs.push(doc); }
      Object.assign(doc, upd.$set || {});
      return { modifiedCount: 1 };
    },
  },
  personas: {
    findOne: async (q) => (matches(q)(personaDoc) ? personaDoc : null),
    updateOne: async (q, upd) => {
      // ekstrak filter nama teman dari query dotted
      const name = q['selfProfile.friends.name'];
      personaDoc.__filterName = name;
      applySet(personaDoc, upd.$set);
      delete personaDoc.__filterName;
      if (upd.$push) {
        for (const [p, v] of Object.entries(upd.$push)) {
          const arr = p.split('.').reduce((o, k) => (o ? o[k] : undefined), personaDoc);
          if (Array.isArray(arr)) arr.push(v);
        }
      }
      return { modifiedCount: 1 };
    },
  },
  schedules: { find: (q) => chainable([]) },
  moods: { find: (q) => chainable([]) },
};

const BEAT_JSON = JSON.stringify({
  title: 'Kinan ngajakin ikut gathering alumni kampus',
  description: 'Kinan tag aku di grup alumni — ada gathering kecil bulan depan. Aku ragu: pengen ketemu teman lama, tapi jauh & malesan.',
  category: 'sosial',
  intensity: 'mild',
  mood: { valence: 0.05, energy: 0.03 },
  relationshipAfter: null,
  backgroundUpdate: 'Kinan lagi aktif di grup alumni kampus — sering jadi pengurus acara gathering',
  fact: 'Kinan pengurus gathering alumni kampus — aktif nyusun acara bulanan',
});

const fakeClient = {
  chat: async (msgs) => {
    const sys = msgs[0].content;
    if (sys.includes('BEAT HIDUP TEMAN')) return { content: BEAT_JSON };
    return { content: '{}' };
  },
};

const drama = new DramaService(db, null, fakeClient);
const persona = { selfProfile: personaDoc.selfProfile };

(async () => {
  console.log('== rotasi: teman lama naik panggung ==');
  // Laras beat-1 akan lahir duluan (arc Laras) — rotasi menunggu
  const larasBeat = await drama.checkFriendArcs('u1', persona);
  t('arc Laras tetap jalan duluan', !!larasBeat && larasBeat.title.includes('Laras curhat'), true);
  t('beat Laras bawa metadata friend', larasBeat.metadata.friend, 'Laras');

  // pending friend event → rotasi tertahan
  const none = await drama.checkFriendArcs('u1', persona);
  t('satu beat teman hidup pada satu waktu', none, null);

  // Laras beat-1 selesai & tua → beat-2 Laras? (since<7 → null) → rotasi jalan setelah Laras selesai
  await drama.resolve(String(larasBeat._id), 'ia cerita panjang, aku dengerin', 'cerita_sama_user');
  const fiaDoc = lifeEvents.find((e) => e._id === larasBeat._id);
  fiaDoc.updatedAt = new Date(Date.now() - 8 * 86400_000);
  // beat-2 Laras lahir — masih arc Laras yang menang (belum selesai)
  const larasBeat2 = await drama.checkFriendArcs('u1', persona);
  t('arc Laras lanjut beat-2 sebelum rotasi', !!larasBeat2 && larasBeat2.title.includes('pendapat'), true);
  await drama.resolve(String(larasBeat2._id), 'aku kasih pendapat', 'cerita_sama_user');
  lifeEvents.find((e) => e._id === larasBeat2._id).updatedAt = new Date(Date.now() - 8 * 86400_000);
  const larasBeat3 = await drama.checkFriendArcs('u1', persona);
  t('arc Laras tamat di beat-3', !!larasBeat3 && larasBeat3.title.includes('keputusan'), true);

  // Laras selesai → relasi & background bergeser saat dibahas user
  await drama.resolve(String(larasBeat3._id), 'laras jeda sama pacarnya, aku lega', 'cerita_sama_user');
  const laras = personaDoc.selfProfile.friends.find((f) => f.name === 'Laras');
  t('relasi Laras → dekat-kembali (permanen)', laras.relationship, 'dekat-kembali');
  t('background Laras ter-update', /jeda dari pacarnya/.test(laras.background), true);
  t('fakta Laras masuk memori jangka panjang', memories.some((m) => m.category === 'friend' && /Laras/i.test(m.metadata?.friend || '')), true);

  console.log('\n== rotasi: teman yang paling lama tak terlihat ==');
  // semua beat tua (createdAt & updatedAt) → jeda 7 hari lolos
  lifeEvents.forEach((e) => {
    e.updatedAt = new Date(Date.now() - 9 * 86400_000);
    e.createdAt = new Date(Date.now() - 9 * 86400_000);
  });
  const beat = await drama.checkFriendArcs('u1', persona);
  t('beat rotasi lahir dari LLM', !!beat && beat.title === 'Kinan ngajakin ikut gathering alumni kampus', true);
  t('beat menyasar teman tertua (Kinanti)', beat.metadata.friend, 'Kinanti');
  t('dedupKey friendbeat-kinanti-1', beat.dedupKey, 'friendbeat-kinanti-1');
  t('backgroundUpdate tersimpan di metadata', /alumni/.test(beat.metadata.backgroundUpdate), true);

  // resolve dibahas → background Kinanti menimpa + fakta masuk memori
  await drama.resolve(String(beat._id), 'aku bilang mau pikir dulu', 'cerita_sama_user');
  const kinan = personaDoc.selfProfile.friends.find((f) => f.name === 'Kinanti');
  t('background Kinan berevolusi', /pengurus acara gathering/.test(kinan.background), true);
  t('relasi Kinan tak berubah (null)', kinan.relationship, 'dekat');
  t('fakta Kinan jadi tabungan memori', memories.some((m) => m.metadata?.friend === 'Kinanti' && /alumni/.test(m.content)), true);

  console.log('\n== friendContext: relasi + background + fakta ==');
  const fctx = await drama.friendContext('u1', persona);
  t('background teman masuk konteks prompt', /teman sharing pertama|pengurus gathering/.test(fctx), true);
  t('fakta teman terbawa ke prompt', /alumni|sharing pertamaku/.test(fctx), true);
  t('relasi teman terlihat', fctx.includes('(dekat') || fctx.includes('(baik'), true);

  console.log('\n== beat kedua: rotasi bergeser ke teman berikutnya ==');
  lifeEvents.forEach((e) => {
    e.updatedAt = new Date(Date.now() - 9 * 86400_000);
    e.createdAt = new Date(Date.now() - 9 * 86400_000);
    if (e.status === 'pending') e.status = 'resolved';
  });
  // Laras arc selesai semua → rotasi: Kinanti pernah muncul (1x) vs Dinda belum → Dinda menang
  const beat2 = await drama.checkFriendArcs('u1', persona);
  t('rotasi bergeser ke teman berikutnya (Dinda)', beat2 && beat2.metadata.friend === 'Dinda', true);
  t('dedupKey Dinda beat-1', beat2.dedupKey, 'friendbeat-dinda-1');

  console.log('\n== tanpa LLM: rotasi aman ==');
  const dramaNoLLM = new DramaService(db, null);
  const safe = await dramaNoLLM.checkFriendArcs('u1', persona);
  t('tanpa client → null (rotasi off)', safe, null);

  console.log(`\n${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('Test error:', e);
  process.exit(1);
});
