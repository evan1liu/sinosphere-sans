import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();

interface WranglerBinding {
  binding: string;
  [key: string]: unknown;
}

interface WranglerEnvConfig {
  name?: string;
  main?: string;
  compatibility_date?: string;
  compatibility_flags?: string[];
  rules?: unknown[];
  workers_dev?: boolean;
  routes?: unknown[];
  triggers?: { crons?: string[] };
  limits?: Record<string, unknown>;
  vars?: Record<string, unknown>;
  observability?: Record<string, unknown>;
  assets?: Record<string, unknown>;
  d1_databases?: WranglerBinding[];
  r2_buckets?: WranglerBinding[];
  analytics_engine_datasets?: WranglerBinding[];
}

interface WranglerConfig extends WranglerEnvConfig {
  env?: Record<string, WranglerEnvConfig>;
}

/** Strip line/block JSONC comments outside string literals before JSON.parse. */
function parseJsonc<T>(raw: string): T {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === '/' && next === '/') {
      while (i < raw.length && raw[i] !== '\n') i++;
      out += '\n';
    } else if (ch === '/' && next === '*') {
      i += 2;
      while (i < raw.length && !(raw[i] === '*' && raw[i + 1] === '/')) i++;
      i += 1;
    } else {
      out += ch;
    }
  }
  return JSON.parse(out) as T;
}

function indexByBinding(list: WranglerBinding[] | undefined): Record<string, WranglerBinding> {
  return Object.fromEntries((list ?? []).map((entry) => [entry.binding, entry]));
}

const wranglerPath = resolve(root, 'wrangler.jsonc');
const hasWranglerConfig = existsSync(wranglerPath);

describe.skipIf(!hasWranglerConfig)('Staging vs production wrangler.jsonc parity guardrail', () => {
  const cfg = hasWranglerConfig ? parseJsonc<WranglerConfig>(readFileSync(wranglerPath, 'utf8')) : {};
  const staging = cfg.env?.staging;

  it('defines a distinct staging worker that never hijacks prod DNS routes or crons', () => {
    expect(staging).toBeDefined();
    expect(cfg.name).toBe('sinosphere-sans');
    expect(staging?.name).toBe('sinosphere-sans-staging');
    expect(staging?.routes).toEqual([]);
    expect(staging?.triggers?.crons).toEqual([]);
    expect((cfg.routes ?? []).length).toBeGreaterThan(0);
    expect((cfg.triggers?.crons ?? []).length).toBeGreaterThan(0);
  });

  it('binds staging D1 databases (DB and PHRASE_DB) to the exact same live databases as production', () => {
    const prodD1 = indexByBinding(cfg.d1_databases);
    const stagingD1 = indexByBinding(staging?.d1_databases);

    expect(Object.keys(stagingD1).sort()).toEqual(Object.keys(prodD1).sort());
    expect(stagingD1.DB).toEqual(prodD1.DB);
    expect(stagingD1.PHRASE_DB).toEqual(prodD1.PHRASE_DB);
    expect(stagingD1.PHRASE_DB?.database_name).toBe('sinosphere-sans-phrases');
    expect(stagingD1.PHRASE_DB?.database_id).toBe('fa55472d-653a-4d09-8210-504ff8ee8ca5');
    expect(stagingD1.PHRASE_DB?.database_name).not.toContain('staging');
  });

  it('keeps R2 (FONT_BUCKET), Analytics Engine (AE), vars, limits, assets, and observability in strict parity', () => {
    expect(indexByBinding(staging?.r2_buckets)).toEqual(indexByBinding(cfg.r2_buckets));
    expect(indexByBinding(staging?.analytics_engine_datasets)).toEqual(
      indexByBinding(cfg.analytics_engine_datasets)
    );
    expect(staging?.vars).toEqual(cfg.vars);
    expect(staging?.limits).toEqual(cfg.limits);
    expect(staging?.assets).toEqual(cfg.assets);
    expect(staging?.observability).toEqual(cfg.observability);
  });

  it('keeps runtime compatibility_date, compatibility_flags, rules, and main identical to production', () => {
    expect(staging?.main ?? cfg.main).toBe(cfg.main);
    expect(staging?.compatibility_date ?? cfg.compatibility_date).toBe(cfg.compatibility_date);
    expect(staging?.compatibility_flags ?? cfg.compatibility_flags).toEqual(cfg.compatibility_flags);
    expect(staging?.rules ?? cfg.rules).toEqual(cfg.rules);
  });

});

describe('Contributors phrase wiring parity guardrail', () => {
  it('wires locals.phraseDb into /contributors and /contributors/[id] SSR loads and renders phrases in RunCard', () => {
    const contributorsServer = readFileSync(
      resolve(root, 'src/routes/contributors/+page.server.ts'),
      'utf8'
    );
    const profileServer = readFileSync(
      resolve(root, 'src/routes/contributors/[id]/+page.server.ts'),
      'utf8'
    );
    const runCard = readFileSync(resolve(root, 'src/lib/components/RunCard.svelte'), 'utf8');

    expect(contributorsServer).toContain('locals.phraseDb');
    expect(profileServer).toContain('locals.phraseDb');
    expect(runCard).toContain('run.phrases');
    expect(runCard).toContain('run-phrases-strip');
  });
});
