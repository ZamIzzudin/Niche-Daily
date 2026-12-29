/**
 * Isi persona ke MongoDB dari persona/persona.json (atau persona/example.json).
 *
 *   npm run seed              → isi persona baru
 *   npm run seed -- --force   → ganti persona yang sudah ada (ingatan dari obrolan tetap)
 *
 * Tanggal milestone boleh "YYYY-MM-DD" atau relatif, mis. "+90d".
 */
const fs = require('fs');
const path = require('path');
const { MongoClient } = require('mongodb');

const DAY = 86400_000;
const TIMEZONE = process.env.TIMEZONE || 'Asia/Jakarta';
const force = process.argv.includes('--force');
const now = new Date();

const uri = process.env.MONGODB_URI;
const userId = (process.env.AUTHORIZED_PHONE || '').replace(/\D/g, '');
if (!uri || !userId) {
  console.error('MONGODB_URI dan AUTHORIZED_PHONE belum diisi. Jalankan: npm run setup');
  process.exit(1);
}

const dir = path.resolve(__dirname, '..', 'persona');
const file = ['persona.json', 'example.json'].map((f) => path.join(dir, f)).find((f) => fs.existsSync(f));
if (!file) {
  console.error('persona/example.json tidak ditemukan');
  process.exit(1);
}
const source = JSON.parse(fs.readFileSync(file, 'utf8'));
const { selfMemories = [], weeklyAgenda = [], annualLeaveDays = 12, ...profile } = source;

const isoDate = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: TIMEZONE }).format(d);

function resolveDate(value) {
  const relative = /^\+(\d+)d$/.exec(String(value));
  return relative ? isoDate(new Date(now.getTime() + Number(relative[1]) * DAY)) : value;
}

/** Waktu lokal di TIMEZONE → Date (UTC), tidak bergantung zona waktu server. */
function zoned(dateISO, hhmm) {
  const guess = new Date(`${dateISO}T${hhmm}:00Z`);
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: TIMEZONE, hourCycle: 'h23', year: 'numeric', month: 'numeric',
      day: 'numeric', hour: 'numeric', minute: 'numeric',
    }).formatToParts(guess).map((x) => [x.type, Number(x.value)])
  );
  const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  return new Date(guess.getTime() - (shown - guess.getTime()));
}

/** Kemunculan pertama mulai besok yang jatuh di salah satu hari (0 = Minggu). */
function firstOccurrence(byDay) {
  for (let i = 1; i <= 7; i++) {
    const iso = isoDate(new Date(now.getTime() + i * DAY));
    if (byDay.includes(new Date(`${iso}T12:00:00Z`).getUTCDay())) return iso;
  }
  throw new Error('weeklyAgenda.byDay harus berisi angka 0-6');
}

const milestones = (profile.selfProfile?.milestones || []).map((m) => ({ ...m, date: resolveDate(m.date) }));
const persona = {
  ...profile,
  selfProfile: { ...profile.selfProfile, milestones },
  userId,
  timezone: TIMEZONE,
  onboarded: true,
  updatedAt: now,
};

(async () => {
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 8000 });
  try {
    await client.connect();
    const db = client.db();

    const existing = await db.collection('personas').findOne({ userId });
    if (existing && !force) {
      console.log(`Persona "${existing.name}" sudah ada, tidak diubah. Timpa dengan: npm run seed -- --force`);
      return;
    }
    await db
      .collection('personas')
      .updateOne({ userId }, { $set: persona, $unset: { rawIntro: '' }, $setOnInsert: { createdAt: now } }, { upsert: true });

    if (existing) {
      // Buang sisa persona lama: agenda rutin hasil seed dan jadwal mulai hari ini.
      await db.collection('agenda_events').deleteMany({ userId, seeded: true });
      await db.collection('daily_schedules').deleteMany({ userId, date: { $gte: isoDate(now) } });
      await db.collection('self_states').deleteOne({ userId });
    }

    // Hanya memori hasil seed yang diganti; ingatan yang tumbuh dari obrolan tetap ada.
    await db.collection('memories').deleteMany({ userId, 'metadata.source': 'seed' });
    if (selfMemories.length) {
      await db.collection('memories').insertMany(
        selfMemories.map((m) => ({
          userId,
          content: m.content,
          importance: m.importance ?? 7,
          category: 'self',
          metadata: { about: 'self', subtype: m.subtype || 'fact', source: 'seed' },
          accessCount: 0,
          createdAt: now,
          updatedAt: now,
        }))
      );
    }

    await db.collection('self_states').updateOne(
      { userId },
      {
        $setOnInsert: {
          cutiDaysLeft: annualLeaveDays,
          cutiTotal: annualLeaveDays,
          cutiYear: now.getFullYear(),
          updatedAt: now,
        },
      },
      { upsert: true }
    );

    for (const a of weeklyAgenda) {
      if (await db.collection('agenda_events').findOne({ userId, title: a.title })) continue;
      const startAt = zoned(firstOccurrence(a.byDay), a.start);
      await db.collection('agenda_events').insertOne({
        userId,
        title: a.title,
        category: a.category || 'lainnya',
        description: a.description,
        startAt,
        endAt: new Date(startAt.getTime() + (a.durationMinutes || 60) * 60_000),
        recurrence: {
          frequency: 'weekly',
          byDay: a.byDay,
          until: isoDate(new Date(now.getTime() + (a.forDays || 90) * DAY)),
        },
        fixed: true,
        tentative: false,
        source: 'self',
        seeded: true,
        status: 'planned',
        createdAt: now,
        updatedAt: now,
      });
    }

    console.log(
      `✓ Persona "${persona.name}" siap (${path.basename(file)}): ${selfMemories.length} memori, ${weeklyAgenda.length} agenda rutin`
    );
  } finally {
    await client.close();
  }
})().catch((err) => {
  console.error('Seed gagal:', err.message);
  process.exit(1);
});
