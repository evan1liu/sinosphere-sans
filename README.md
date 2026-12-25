# Sinosphere Sans · 漢字圈共書

A crowdsourced East Asian typeface and living stroke-order dataset drawn by hands across China (🇨🇳), Japan (🇯🇵), Korea (🇰🇷), Taiwan (🇹🇼), and Hong Kong (🇭🇰).

**Live Site:** [sinosphere-sans.com](https://sinosphere-sans.com)

Inspired by [Community Sans](https://github.com/clementrog/community-sans) by Clément Rog, reimagined for multi-stroke East Asian writing systems where **both character shape and stroke order** vary across regions and individuals.

---

## Highlights

- **109,000+ Unicode 16.0 Sinosphere characters** — Full CJK Unified Ideographs (BMP + Extensions A–I, including national-standard Hanzi/Kanji/Hanja across China, Taiwan, Japan, Korea, and Hong Kong), all 11,172 Unicode Hangul syllables + Jamo, Hiragana & Katakana, Bopomofo + tone marks, and CJK punctuation, paired with 61,600+ Unihan regional readings.
- **Robust order-invariant point-by-point averaging (v7)** — Normalizes every drawing into a `1000×1000` em-box, aligns incoming strokes via exact **Hungarian optimal bipartite matching** + **Dynamic Time Warping (DTW)**, guards against extreme scribbles with a stroke-count-independent **16×16 blurred ink-silhouette similarity** filter + **Huber soft down-weighting**, and preserves true cumulative stroke-count clusters so one outlier can never hijack the crowd.
- **Regional Stroke-Order Showdown** — Extracts the exact canonical stroke-order permutation of each submission, compares competing China, Japan, Korea, Taiwan, and Hong Kong stroke orders side by side, and records chronological consensus timelines.
- **Downloadable CC0 `.ttf` Community Font** — Pure zero-dependency TypeScript TrueType/SFNT outline generator (`src/lib/domain/fontBuilder.ts`) that builds an installable `.ttf` typeface directly from live community-averaged glyphs.
- **Write a Letter** — Compose animated real-time handwritten messages in community strokes across Washi, Lined, Genkō, Sakura, and Night stationery (horizontal or vertical), tap any undrawn character to draw it inline, and share a live replay link (`/l/[id]`).
- **10-character rounds, replays & leaderboard** — Continuous power-law usage-aligned sampling with smooth diminishing returns, redraw/back support, shareable stroke-order replay cards & QR codes, live **Runs** feed (`/history`), and **Top Contributors** rankings (`/contributors`).
- **Edge SSR architecture** — Built with **Svelte 5 + SvelteKit 2 + TypeScript** on **Cloudflare Workers (Static Assets) + D1 + Workers Analytics Engine**, using optimistic concurrency (CAS) updates, edge + isolate caching, native `/api/*` routing, and full SSR SEO metadata, sitemaps, `robots.txt`, and `llms.txt`.

## Project Structure

```text
sinosphere-sans/
├── src/
│   ├── hooks.server.ts   # Request routing, canonical 301 redirects, D1 API dispatch & language detection
│   ├── routes/           # SvelteKit 2 SSR pages (/, /char/[char], /letter, /l/[id], /history, /contributors, /about, /donations, sitemaps, robots.txt, llms.txt)
│   └── lib/
│       ├── components/   # Svelte 5 UI components (canvas studio, matrix grid, live wordmark, letter composer, showdown)
│       ├── domain/       # Pure TypeScript averaging (v7), catalog, regional showdown, CC0 TTF builder, scribble guard, sampling
│       ├── server/       # D1 queries/store, API router, SEO builders, Unihan readings, telemetry (Analytics Engine)
│       ├── state/        # Reactive Svelte 5 runes state
│       └── styles/       # Modular CSS stylesheets
├── migrations/           # Cloudflare D1 SQLite schema migrations
├── test/                 # Vitest TypeScript test suite (averaging, catalog, sampling, font export, showdown, letter, SEO, Worker API)
├── svelte.config.js      # SvelteKit + @sveltejs/adapter-cloudflare config
├── vite.config.ts        # Vite build configuration
├── vitest.config.ts      # Vitest test configuration
└── wrangler.jsonc.example
```

## Quick Start (Local Dev & Tests)

Requires **Node.js 20+** and [Wrangler](https://developers.cloudflare.com/workers/wrangler/) (`npx wrangler`).

```bash
# 1. Install dependencies
npm ci

# 2. Typecheck & run Svelte diagnostics
npm run check && npx tsc --noEmit

# 3. Run Vitest test suite
npm test

# 4. Apply local D1 migrations
npm run db:migrate:local
```

**Run locally with Cloudflare Workers + local D1:**

```bash
npm run build && npx wrangler dev --local
```

**Run Vite dev server (HMR):**

```bash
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
