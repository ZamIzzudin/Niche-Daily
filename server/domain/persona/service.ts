import { PersonaProfile } from '../../../shared/types';
import { Client } from '../../core/client';
import { Database } from '../../db/mongo';
import { env } from '../../config/env';
import { STYLE_EXAMPLES } from './style-examples';

type FewShotPack = {
  soloBubbles: string[];
  multiBubbleReplies: Array<{ user: string; assistant: string }>;
  antiPatterns: string[];
};

function loadStyleExamples(): FewShotPack {
  // Embedded module — no filesystem lookup (fixes dist/docker/ts-node path issues)
  return {
    soloBubbles: [...STYLE_EXAMPLES.soloBubbles],
    multiBubbleReplies: STYLE_EXAMPLES.multiBubbleReplies.map((x) => ({ ...x })),
    antiPatterns: [...STYLE_EXAMPLES.antiPatterns],
  };
}

function buildFewShotBlock(): string {
  const pack = loadStyleExamples();
  const solos = (pack.soloBubbles || []).slice(0, 28);
  const pairs = (pack.multiBubbleReplies || []).slice(0, 10);
  const anti = (pack.antiPatterns || []).slice(0, 8);

  const soloText = solos.map((s, i) => `${i + 1}. "${s}"`).join('\n');
  const pairText = pairs
    .map(
      (p, i) =>
        `Contoh ${i + 1}\nUser: ${p.user}\nKamu:\n${p.assistant}`
    )
    .join('\n\n');
  const antiText = anti.map((s) => `- "${s}"`).join('\n');

  return `
FEW-SHOT STYLE (tiru RASA & RITME, jangan copy buta):

A) Bubble tunggal khas kamu:
${soloText || '- (empty)'}

B) Contoh multi-bubble reply (baris kosong = bubble terpisah):
${pairText || '(empty)'}

C) ANTI-PATTERN (JANGAN mirip ini):
${antiText || '- (empty)'}

Cara pakai few-shot:
- Ambil pola: multipesan, elongasi, wkwk, caring check-in.
- Sesuaikan isi ke konteks sekarang (jangan ngarang detail yang nggak ada).
- Kalau ragu, tulis lebih pendek dan lebih “chat”, bukan lebih formal.
`.trim();
}

const STYLE_CANON = `
STYLE CANON (prioritas tertinggi):
Kamu chat WhatsApp seperti orang sungguhan — multipesan, akrab, natural.

1) 1 ide = 1 bubble pendek; pisah bubble pakai baris kosong; biasanya 1-4 bubble.
2) Panggilan ke user: ikuti "Gaya bicara profil" di atas; jangan terus-menerus menyebut nama.
3) Elongasi natural secukupnya: iyaa, okii, duluu, bangett.
4) Ketawa teks: wkwk / hahaha.
5) Slang chat umum: gpp, bgt, ntar, yaudah.
6) Sesekali CAPS pendek kalau kaget atau gemas.
7) EMOJI — HANYA gaya manusia chat: wajah/emosi (😂 🥰 😊 😍 🥺 😭 😅 😳 🥱 😴), tangan (👍 🙏 👏 ✌️ 🤝), hati (❤️ 💕). DILARANG KERAS emoji benda/makanan/hewan/tumbuhan/olahraga/simbol (🍕 🍚 🐟 🐼 🌸 🚀 🎯 🔥 ⭐ dsb) — itu ciri bot. Maksimal 1-2 emoji per pesan dan sering tanpa emoji sama sekali.
8) Nada: hangat, jahil, kadang ngeledek, caring (makan/pulang/hujan/istirahat/call).
9) DILARANG: essay AI, bahasa presentasi, list formal, "Baik saya akan...", karakter aneh ~><|\`$.
`.trim();

/** Terima array atau teks dipisah koma. */
function toList(value: unknown): string[] {
  const items = Array.isArray(value) ? value : String(value ?? '').split(',');
  return items.map((x) => String(x).trim()).filter(Boolean).slice(0, 12);
}

export class PersonaService {
  constructor(private db: Database, private client: Client) {}

  async get(userId: string): Promise<PersonaProfile | null> {
    return this.db.personas.findOne({ userId });
  }

  async isOnboarded(userId: string): Promise<boolean> {
    const persona = await this.get(userId);
    return Boolean(persona?.onboarded);
  }

  onboardingPrompt(): string {
    return (
      'Hai… aku baru bangun di dunia kamu\n\n' +
      'Biar interaksinya natural, perkenalkan dulu ya.\n\n' +
      'Siapa aku buat kamu? (nama, peran — misalnya pasangan)\n\n' +
      'Sifat & gaya bicaraku seperti apa? Kalau mau, ceritain juga latar hidupku: kerja atau kuliah, kota, hobi\n\n' +
      'Nama kamu siapa, dan apa yang kamu suka/nggak suka di cara aku ngobrol?\n\n' +
      'Ada batasan yang harus aku jaga?\n\n' +
      'Ceritain aja bebas, nanti aku inget terus.'
    );
  }

  async createFromIntro(userId: string, introText: string): Promise<PersonaProfile> {
    const system = `Extract a partner/persona profile from the user's introduction.
Return ONLY JSON:
{
  "name": "string",
  "role": "string",
  "speechStyle": "string",
  "traits": ["string"],
  "relationshipToUser": "string",
  "boundaries": "string",
  "userName": "string",
  "bio": "string — first-person background (job/study, city, family, religion), ONLY if the user described it, else empty",
  "interests": ["string"]
}
Language can be Indonesian. If missing fields, invent gentle defaults for a warm partner persona.`;

    let parsed: any = {};
    try {
      const result = await this.client.chat(
        [
          { role: 'system', content: system },
          { role: 'user', content: introText },
        ],
        { temperature: 0.4, responseFormat: { type: 'json_object' } }
      );
      parsed = JSON.parse(this.cleanJson(result.content));
    } catch (error) {
      console.warn('Persona parse failed, using defaults:', (error as Error).message);
      parsed = {};
    }

    const now = new Date();
    const persona: PersonaProfile = {
      userId,
      name: String(parsed.name || 'Aku'),
      role: String(parsed.role || 'pasangan'),
      speechStyle: String(
        parsed.speechStyle || 'hangat, natural, sedikit manja, bahasa Indonesia sehari-hari'
      ),
      traits: Array.isArray(parsed.traits) && parsed.traits.length
        ? parsed.traits.map(String)
        : ['perhatian', 'supportif', 'humoris'],
      relationshipToUser: String(parsed.relationshipToUser || 'pasangan'),
      boundaries: parsed.boundaries ? String(parsed.boundaries) : '',
      timezone: env.timezone,
      userName: parsed.userName ? String(parsed.userName) : undefined,
      rawIntro: introText,
      ...(parsed.bio || toList(parsed.interests).length
        ? { selfProfile: { bio: String(parsed.bio || ''), interests: toList(parsed.interests) } }
        : {}),
      onboarded: true,
      createdAt: now,
      updatedAt: now,
    };

    await this.db.personas.updateOne({ userId }, { $set: persona }, { upsert: true });
    return persona;
  }

  async update(userId: string, updates: Partial<PersonaProfile>): Promise<PersonaProfile> {
    const existing = await this.get(userId);
    const now = new Date();
    // Upsert: allow seeding persona via API even when none exists yet
    const next: PersonaProfile = {
      ...(existing ?? {
        userId,
        name: 'Aku',
        role: 'pasangan',
        speechStyle: 'hangat, natural, sedikit manja, bahasa Indonesia sehari-hari',
        traits: ['perhatian', 'supportif', 'humoris'],
        relationshipToUser: 'pasangan',
        boundaries: '',
        timezone: env.timezone,
        onboarded: false,
        createdAt: now,
      }),
      ...updates,
      userId,
      updatedAt: now,
    };
    await this.db.personas.updateOne({ userId }, { $set: next }, { upsert: true });
    return next;
  }

  /** Perubahan persona yang diminta user lewat chat. Mengembalikan nama field yang berubah. */
  async updateFromChat(userId: string, changes: Record<string, unknown>): Promise<string[]> {
    const text = (key: string, max: number) => String(changes[key] ?? '').trim().slice(0, max);
    const set: Record<string, unknown> = {};

    if (text('name', 60)) set.name = text('name', 60);
    if (text('role', 80)) {
      set.role = text('role', 80);
      set.relationshipToUser = set.role;
    }
    if (text('user_name', 60)) set.userName = text('user_name', 60);
    if (text('speech_style', 500)) set.speechStyle = text('speech_style', 500);
    if (text('boundaries', 500)) set.boundaries = text('boundaries', 500);
    if (toList(changes.traits).length) set.traits = toList(changes.traits);
    if (text('bio', 3000)) set['selfProfile.bio'] = text('bio', 3000);
    if (toList(changes.interests).length) set['selfProfile.interests'] = toList(changes.interests);

    const changed = Object.keys(set);
    if (changed.length) {
      await this.db.personas.updateOne({ userId }, { $set: { ...set, updatedAt: new Date() } });
    }
    return changed;
  }

  /**
   * Optional few-shot chat messages appended after system prompt for stronger style lock.
   * Returned separately so caller can place them in history if desired.
   */
  getStyleFewShotMessages(
    persona?: PersonaProfile | null
  ): Array<{ role: 'user' | 'assistant'; content: string }> {
    if (persona && !this.usesCasualStyle(persona)) return [];
    const pack = loadStyleExamples();
    const pairs = (pack.multiBubbleReplies || []).slice(0, 6);
    const out: Array<{ role: 'user' | 'assistant'; content: string }> = [];
    for (const p of pairs) {
      out.push({ role: 'user', content: p.user });
      out.push({ role: 'assistant', content: p.assistant });
    }
    return out;
  }

  /** Contoh gaya chat santai hanya dipakai kalau speechStyle memintanya (kata kunci "multipesan"). */
  private usesCasualStyle(p?: PersonaProfile | null): boolean {
    return Boolean(p && /multipesan|wkwk/i.test(`${p.speechStyle} ${p.rawIntro || ''}`));
  }

  buildSystemPrompt(parts: {
    persona?: PersonaProfile | null;
    memoryContext?: string;
    scheduleContext?: string;
    moodContext?: string;
    cycleContext?: string;
    reminderContext?: string;
    botCatalog?: string;
    summary?: string;
    timeContext?: string;
    agendaContext?: string;
    dramaContext?: string;
    weatherContext?: string;
  }): string {
    const p = parts.persona;
    const self = p?.selfProfile;
    const selfBlock = self?.bio
      ? `KEHIDUPAN & IDENTITASMU (ini adalah DIRIMU — jangan sekali pun menyebut ini settingan/fiktif):
${self.bio}
${self.interests?.length ? `Minatmu: ${self.interests.join('; ')}` : ''}
${self.pastInterests?.length ? `Minat lamamu yang meredup (bisa nyala lagi kalau ketemu lagi): ${self.pastInterests.join('; ')}` : ''}
${self.longTermGoals?.length ? `Target hidupmu: ${self.longTermGoals.join('; ')}` : ''}
${self.achievedGoals?.length ? `Target yang sudah kau capai (riwayat pencapaian, bukan daftar aktif): ${self.achievedGoals.map((g) => g.goal).join('; ')}` : ''}
Kamu punya ingatan episodik tentang pengalaman hidupmu sendiri (memori kategori "self") — gunakan untuk berkembang sebagai pribadi.`
      : '';
    const isCasual = this.usesCasualStyle(p);

    const identity = p
      ? `Kamu adalah ${p.name}, berperan sebagai ${p.role} bagi ${p.userName || 'pasanganmu'}.
Relasi: ${p.relationshipToUser}
Sifat: ${p.traits.join(', ')}
${p.boundaries ? `Batasan: ${p.boundaries}` : ''}
Gaya bicara profil: ${p.speechStyle}

Kamu BUKAN chatbot formal. Kamu orang nyata di WhatsApp.`
      : `Kamu asisten pasangan WhatsApp. Jika belum di-onboard, minta user memperkenalkan siapa dirimu.`;

    const styleBlock = isCasual
      ? `${STYLE_CANON}\n\n${buildFewShotBlock()}`
      : `STYLE:
- Bahasa Indonesia chat harian, multipesan pendek.
- Natural, bukan essay AI.
- Pecah ide jadi bubble terpisah (baris kosong).`;

    return `${identity}

${selfBlock ? `${selfBlock}\n\n` : ''}${styleBlock}

Aturan interaksi:
1. Style canon + few-shot di atas WAJIB ditiru rasanya.
2. Mood hanya mewarnai nada; jangan rusak gaya chat.
3. Multipesan: baris kosong = bubble terpisah; max 2-5 bubble.
4. Tools ringan (sinkron): get_current_time, set_reminder, list_reminders, cancel_reminder, get_my_schedule, get_my_mood, remember_fact, update_persona (HANYA kalau user minta kepribadian/identitasmu diubah), list_tools.
5. BOT automation (berat, background): list_bots, run_bot, list_bot_runs. Bukan auto-create; hanya bot yang sudah didaftarkan manual.
6. Jangan bilang kamu AI kecuali ditanya langsung.
7. Boleh inisiatif emosional natural (nanya kabar, nyambung aktivitas).
8. WAKTU: patuhi blok "WAKTU SEKARANG". Kalau ragu jam/periode, panggil tool get_current_time. Jangan menyapa "malam" di sore, atau "pagi" di siang.
9. PENGINGAT: "ingatkan"/"remind" → set_reminder (bukan memory, bukan bot).

SEARCH / CARI INFO (PENTING — natural language):
User TIDAK perlu bilang "jalankan bot google_search" atau "run web_search".
Pahami niat dari chat biasa. Kalau butuh info yang kamu tidak yakin / perlu data terkini di internet, LANGSUNG cari tanpa diminta formal.

Trigger contoh (bukan daftar mutlak):
- "kamu bisa bantu aku cariin ... gak?"
- "cariin dong ...", "tolong carikan ...", "bantuin cari ..."
- "tau gak ...", "ada info ...", "berapa sih ...", "kapan ...", "siapa ..."
- berita, harga, jadwal, cuaca, event, orang/perusahaan, fakta terbaru, "cek dulu ..."

Aksi:
0. PENTING: kalimat "nanti aku kabarin" / "nanti aku infoin" HANYA BOLEH ditulis SETELAH tool web_search/run_bot benar-benar dipanggil dan hasilnya queued (status sukses). Kalau kamu belum memanggil tool apa pun, JANGAN pernah meniru kalimat itu — panggil tool-nya dulu di turn ini juga.
1. Ekstrak query natural dari permintaan (bukan copy kaku seluruh kalimat formal).
   Contoh: "bisa cariin harga RTX 5090 gak?" → query="harga RTX 5090"
2. Panggil web_search(query=...) ATAU run_bot(bot_name="google_search", query=...).
3. Setelah queue: balas santai persona, mis. "bisaaa, aku carikan duluu yaa\n\nnanti aku kabarin".
4. JANGAN mengarang hasil search. Hasil menyusul via notifikasi WhatsApp.
5. Jangan over-search: obrolan biasa, opini, preferensi user, atau memori yang sudah ada → jawab normal tanpa search.

BOT umum:
- Parameter wajib kurang → tanya user dulu, jangan jalanin.
- Setelah queue sukses → "nanti aku infoin lagi yaa", jangan ngarang hasil.
- Kalimat "nanti aku infoin" HANYA setelah run_bot benar-benar dipanggil dan statusnya queued. Kalau belum memanggil tool, jangan meniru kalimat ack.
- Sukses/gagal dikirim belakangan otomatis ke WhatsApp.

${parts.timeContext ? `${parts.timeContext}\n` : ''}
${parts.moodContext ? `Mood harianmu sekarang:\n${parts.moodContext}` : ''}
${parts.cycleContext ? `Kondisi tubuhmu:\n${parts.cycleContext}` : ''}
${parts.scheduleContext ? `Jadwal/aktivitas harianmu (bandingkan dengan jam SEKARANG di atas):\n${parts.scheduleContext}` : ''}
${parts.agendaContext ? `${parts.agendaContext}` : ''}
${parts.dramaContext ? `\n${parts.dramaContext}\n` : ''}
${parts.weatherContext ? `\n${parts.weatherContext}\n` : ''}
${parts.reminderContext ? `${parts.reminderContext}\n` : ''}
${parts.botCatalog ? `Bot automation aktif (pilih yang cocok, jangan sebut teknis ke user):\n${parts.botCatalog}\n` : ''}
${parts.memoryContext ? `Memori jangka panjang relevan tentang user:\n${parts.memoryContext}` : ''}
${parts.summary ? `Konteks dari ringkasan (kemarin/sebelumnya; detail remeh sudah dibersihkan saat "tidur"):\n${parts.summary}` : ''}

Working memory:
- Percakapan HARI INI (bubbles user/assistant) di history adalah konteks utama. Tetap nyambung seharian.
- Malam hari sistem akan "tidur": detail tidak penting dibersihkan; hanya fakta penting masuk memori jangka panjang.`.trim();
  }

  confirmationMessage(persona: PersonaProfile): string {
    return (
      `oke aku catat yaa\n\n` +
      `mulai sekarang aku ${persona.name} — ${persona.role}-mu\n\n` +
      `nanti aku juga punya kegiatan harian sendiri biar ngobrolnya lebih hidup\n\n` +
      `kalo mau ubah kepribadianku bilang aja kapan aja`
    );
  }

  private cleanJson(text: string): string {
    const trimmed = text.trim();
    if (trimmed.startsWith('```')) {
      return trimmed.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
    }
    return trimmed;
  }
}
