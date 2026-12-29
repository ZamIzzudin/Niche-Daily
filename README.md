# Niche Daily

An AI companion on WhatsApp with a life of its own. It has a daily schedule, moods, friends, and memories, so sometimes it replies quickly, sometimes it is busy and gets back to you later, and sometimes it texts you first.

Built from scratch in TypeScript, without an agent framework.

- **Persona from one JSON file:** name, background, texting style, friends, life goals
- **Human rhythm:** reads your messages in batches, replies in separate bubbles, sleeps at night
- **Memory:** a rolling daily recap, distilled into long-term memories every night
- **A life that moves on:** generated daily schedules, small conflicts, news about friends, shifting interests
- **Abilities:** understands photos and documents, searches the web, sets reminders, runs custom tools
- **Dashboard** for WhatsApp pairing, calendar, mood, and a 3D memory graph

> The persona chats in Indonesian. The prompts, setup wizard, and dashboard are in Indonesian too.

## Quick start (Docker)

You need [Docker](https://docs.docker.com/get-docker/), [Node.js 20+](https://nodejs.org) for the setup wizard, an API key for any OpenAI-compatible LLM, and **two WhatsApp numbers**: one for the bot and your own.

```bash
git clone https://github.com/ZamIzzudin/Niche-Daily.git
cd Niche-Daily
npm run setup
docker compose up -d --build
docker compose exec niche-daily npm run seed
```

Open http://localhost:3000. Any username works, and the password is `API_TOKEN` from your `.env` file (the wizard also prints it at the end). In the **WhatsApp** tab, scan the QR code with the **bot's number**, then send it a message from your own number.

> The first reply arrives about 2 minutes after your last message, because the bot waits for you to finish typing. Change this with `USER_BUBBLE_DEBOUNCE_SEC`. Messages sent during sleeping hours (23:30–06:30) are answered in the morning.

No Node.js? Copy `.env.example` to `.env`, fill in the section marked **WAJIB** (required), and continue from `docker compose up`.

## Create your own persona

Edit `persona/persona.json` (created by `npm run setup` from `persona/example.json`), then run:

```bash
docker compose exec niche-daily npm run seed -- --force
```

| Field | What it controls |
|---|---|
| `name`, `role`, `relationshipToUser` | Who they are, and who they are to you |
| `speechStyle` | How they text. Including the word `multipesan` turns on the casual examples in `server/domain/persona/style-examples.ts` |
| `selfProfile.bio` | Their background. Daily schedules and events grow out of this |
| `selfProfile.friends` | Their friends. `relationship` is one of `dekat` (close), `baik` (good), `renggang` (distant), `cekcok` (in conflict), `dekat-kembali` (close again) |
| `selfProfile.milestones` | Deadlines and life goals. Dates can be relative, such as `+90d` |
| `weeklyAgenda` | Recurring events. `byDay` runs from 0 (Sunday) to 6 (Saturday) |
| `annualLeaveDays` | Yearly leave from work. Use `0` if they don't have a job |

`--force` replaces the profile, recurring events, and schedules from today onward. Memories that grew out of your conversations are kept.

You can also change the persona by chatting, for example "from now on, talk more casually" or "you're a student now". Changes to name, role, texting style, traits, boundaries, background, and interests are saved permanently.

The persona also changes by itself as the story moves: interests, goals, and friends can shift over time.

If you skip `seed`, the bot asks you to introduce it in the first chat.

Set `ENABLE_CYCLE` (menstrual cycle) or `ENABLE_RAMADAN` to `false` in `.env` if they don't fit your character. Two things need code changes: the language, and having more than one user (one persona talks to one number).

Please create a fictional character, or ask for consent before imitating a real person.

## Run without Docker

```bash
npm run setup
npm run install:all
docker run -d --name niche-mongo -p 127.0.0.1:27017:27017 mongo:7
npm run seed
npm run dev
```

Skip the `docker run` line if you already have MongoDB. The dashboard runs at http://localhost:3001 and the API at http://localhost:3000.

To use an external MongoDB (such as Atlas) with Docker, set `MONGODB_URI` in `.env` and run `docker compose -f docker-compose.single.yml up -d --build`.

## Configuration

Common settings are in [`.env.example`](.env.example), and the full list is in [`server/config/env.ts`](server/config/env.ts). Pick a model that supports tool calling. To read photos, `VISION_MODEL` (or `API_MODEL`) must support images.

Web search uses Chrome or Chromium when available, then falls back to public APIs. You can add [Camofox](https://github.com/jo-inc/camofox-browser) as another fallback: set `CAMOFOX_URL=http://camofox:9377` and run `docker compose --profile camofox up -d`.

## Troubleshooting

| Symptom | Fix |
|---|---|
| The bot doesn't reply | Make sure `AUTHORIZED_PHONE` is your number, not the bot's. Check the logs: `docker compose logs -f niche-daily` |
| Logs show `Unauthorized message ... (no phone mapped)` | WhatsApp is hiding your number. If you are sure it is you, set `ALLOW_LID_OWNER_FALLBACK=true` |
| No QR code, or pairing fails on a server | The server's IP may be blocked. Set `WHATSAPP_PROXY_URL`, or pair on your own computer and upload the session with `scripts/upload-session.js` |
| Changes to `.env` have no effect | Run `docker compose up -d` again |

## Security

- Don't expose the dashboard to the internet without HTTPS, because the password is sent with every request.
- `.env`, `persona/persona.json`, and `whatsapp_auth/` hold private data and are already in `.gitignore`.
- Baileys is not an official WhatsApp API. There is always a risk of a ban, so don't use your main number for the bot.
- Custom tools run in a separate process with restricted permissions, but that is not perfect isolation.

## Development

```bash
npm run typecheck
npm test
```

```
persona/              example character
server/
  core/               LLM client and agent loop
  domain/             persona, schedule, mood, drama, memory, availability, tools
  integrations/       WhatsApp (Baileys) and web search
  jobs/               scheduler (ticks every 30 seconds)
  routes/             HTTP API
web/                  Next.js dashboard
```
