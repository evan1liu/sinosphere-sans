# Sinosphere Sans · 漢字圈共書

A crowdsourced East Asian typeface and living stroke-order dataset drawn by hands across China (🇨🇳), Japan (🇯🇵), Korea (🇰🇷), Taiwan (🇹🇼), and Hong Kong (🇭🇰).

**Live Demo:** [sinosphere-sans.pages.dev](https://sinosphere-sans.pages.dev)

Inspired by [Community Sans](https://github.com/clementrog/community-sans) by Clément Rog, reimagined for multi-stroke East Asian writing systems where **both character shape and stroke order** vary across regions and individuals.

---

## Highlights

- **4,629 everyday CJKV characters** — Simplified & Traditional Hanzi, Japanese Kanji, Hiragana, Katakana, Korean Hangul (Jamo & core syllables) & Hanja, Taiwanese Bopomofo (Zhuyin), and East Asian punctuation.
- **Order-invariant point-by-point averaging** — Normalizes every drawing into a `1000×1000` em-box, resamples strokes along arc length, and aligns incoming strokes to the crowd average using exact **Hungarian optimal bipartite matching** + **Dynamic Time Warping (DTW)**.
- **Stroke Order Over Time** — Extracts the exact canonical stroke-order permutation of each submission, tracks competing regional stroke-order habits, and records chronological consensus timelines.
- **10-character rounds, replays & leaderboard** — Sub-Zipfian sampling with an undrawn-glyph boost, redraw/back support, shareable stroke-order replay cards & QR codes, live **Runs** feed, and **Top Contributors** rankings.
- **Zero cold-start edge architecture** — Built with **React + Vite + Cloudflare Workers + D1 + Static Assets**, using optimistic concurrency (CAS) updates and isolate + edge caching.

## Project Structure

```text
sinosphere-sans/
├── src/                  # React 19 + Vite frontend (matrix, drawing rounds, stroke-order lab, runs & leaderboard)
├── shared/               # Shared CJKV catalog (4,629 chars), Hungarian+DTW averaging engine, i18n (EN/繁/简/日/韓)
├── worker/               # Cloudflare Worker API, D1 persistence (CAS updates), and admin snapshot importer
├── migrations/           # Cloudflare D1 SQLite schema migrations
├── test/                 # Node test runner suites for averaging math and Worker API routes
├── scripts/              # Snapshot migration utility (Cloud Run -> Cloudflare Workers)
└── wrangler.jsonc.example
```

## Quick Start (Local Dev & Tests)

Requires **Node.js 20+** and [Wrangler](https://developers.cloudflare.com/workers/wrangler/) (`npx wrangler`).

```bash
# 1. Install dependencies
npm install

# 2. Run unit & Worker API tests
npm test

# 3. Apply local D1 migrations
npm run db:migrate:local
```

**Option A — Single-process local preview (built frontend + Worker + local D1):**

```bash
npm run build && npm run dev:worker
```

**Option B — Frontend HMR + local Worker API (two terminals):**

```bash
# Terminal 1: run Worker API on :8080 (matches vite.config.js /api proxy)
npx wrangler dev --port 8080

# Terminal 2: run Vite dev server on :5173
npm run dev
```

## Self-Hosting on Cloudflare Workers + D1

1. **Create a configuration file from the template:**
   ```bash
   cp wrangler.jsonc.example wrangler.jsonc
   ```
2. **Create a D1 database** and copy its `database_id` into `wrangler.jsonc`:
   ```bash
   npx wrangler d1 create sinosphere-sans
   ```
3. **Apply schema migrations to your remote D1 database:**
   ```bash
   npm run db:migrate:remote
   ```
4. **Build and deploy:**
   ```bash
   npm run deploy
   ```
5. *(Optional)* Set an admin token if you want to enable `POST /api/admin/import`:
   ```bash
   npx wrangler secret put ADMIN_IMPORT_TOKEN
   ```

## License

- **Source Code:** [MIT License](./LICENSE) — Copyright © 2026 Evan Liu.
- **Community Typeface, Averaged Glyphs & Stroke-Order Data:** [CC0 1.0 Universal (Public Domain)](./LICENSE-DATA) — completely free for personal, commercial, creative, font, and research/ML use with no restrictions (crediting the Sinosphere Sans community is appreciated, never required).

Point-by-point stroke averaging architecture adapted from Clément Rog's **Community Sans** (MIT License).
