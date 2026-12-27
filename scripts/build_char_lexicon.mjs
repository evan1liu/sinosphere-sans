#!/usr/bin/env node
/**
 * Merges and validates `scripts/lexicon_batch_*.json` into minified
 * `src/lib/server/data/charLexiconData.json`.
 *
 * Re-runnable whenever new batches (e.g. `lexicon_batch_3.json`) are added.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPTS_DIR = path.join(ROOT, 'scripts');
const OUT_PATH = path.join(ROOT, 'src/lib/server/data/charLexiconData.json');

const REQUIRED_LANGS = ['en', 'zh-TW', 'zh-CN', 'ja', 'ko'];
const VALID_REGIONS = ['cn', 'tw', 'hk', 'jp', 'kr'];
const VALID_REGION_SET = new Set(VALID_REGIONS);

function requireNonEmptyString(value, ctx) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`Invalid or empty string at ${ctx}`);
  }
  return value.trim();
}

function validateAndNormalizeEntry(char, raw, fileName) {
  const prefix = `${fileName}[${char}]`;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`${prefix}: entry must be an object`);
  }
  if (!raw.def || typeof raw.def !== 'object' || Array.isArray(raw.def)) {
    throw new Error(`${prefix}: missing def object`);
  }
  const def = {};
  for (const lang of REQUIRED_LANGS) {
    def[lang] = requireNonEmptyString(raw.def[lang], `${prefix}.def.${lang}`);
  }

  if (!raw.regions || typeof raw.regions !== 'object' || Array.isArray(raw.regions)) {
    throw new Error(`${prefix}: missing regions object`);
  }
  const rawRegionKeys = Object.keys(raw.regions);
  if (rawRegionKeys.length === 0) {
    throw new Error(`${prefix}: regions must contain at least one region`);
  }

  for (const r of rawRegionKeys) {
    if (!VALID_REGION_SET.has(r)) {
      throw new Error(`${prefix}: invalid region key "${r}" (expected one of ${VALID_REGIONS.join(', ')})`);
    }
  }

  const regions = {};
  for (const r of VALID_REGIONS) {
    const reg = raw.regions[r];
    if (reg === undefined) continue;
    const rCtx = `${prefix}.regions.${r}`;
    if (!reg || typeof reg !== 'object' || Array.isArray(reg)) {
      throw new Error(`${rCtx}: region entry must be an object`);
    }
    const meaning = requireNonEmptyString(reg.meaning, `${rCtx}.meaning`);
    if (!Array.isArray(reg.phrases) || reg.phrases.length === 0) {
      throw new Error(`${rCtx}.phrases: must be a non-empty array`);
    }
    const phrases = reg.phrases.map((p, idx) => {
      if (!p || typeof p !== 'object' || Array.isArray(p)) {
        throw new Error(`${rCtx}.phrases[${idx}]: must be an object`);
      }
      return {
        text: requireNonEmptyString(p.text, `${rCtx}.phrases[${idx}].text`),
        reading: requireNonEmptyString(p.reading, `${rCtx}.phrases[${idx}].reading`),
        gloss: requireNonEmptyString(p.gloss, `${rCtx}.phrases[${idx}].gloss`),
      };
    });
    if (!reg.sentence || typeof reg.sentence !== 'object' || Array.isArray(reg.sentence)) {
      throw new Error(`${rCtx}.sentence: must be an object`);
    }
    const sentence = {
      text: requireNonEmptyString(reg.sentence.text, `${rCtx}.sentence.text`),
      reading: requireNonEmptyString(reg.sentence.reading, `${rCtx}.sentence.reading`),
      gloss: requireNonEmptyString(reg.sentence.gloss, `${rCtx}.sentence.gloss`),
    };
    regions[r] = { meaning, phrases, sentence };
  }

  return { def, regions };
}

function main() {
  const batchFiles = fs
    .readdirSync(SCRIPTS_DIR)
    .filter((name) => /^lexicon_batch_.*\.json$/.test(name))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));

  if (batchFiles.length === 0) {
    throw new Error(`No scripts/lexicon_batch_*.json files found in ${SCRIPTS_DIR}`);
  }

  const merged = {};
  const perBatchCounts = [];
  let overwritten = 0;

  for (const fileName of batchFiles) {
    const filePath = path.join(SCRIPTS_DIR, fileName);
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`${fileName}: root JSON must be an object keyed by character`);
    }
    const entries = Object.entries(parsed);
    for (const [char, entry] of entries) {
      if (typeof char !== 'string' || Array.from(char).length !== 1) {
        throw new Error(`${fileName}: key "${char}" must be a single character`);
      }
      if (Object.prototype.hasOwnProperty.call(merged, char)) {
        overwritten += 1;
      }
      merged[char] = validateAndNormalizeEntry(char, entry, fileName);
    }
    perBatchCounts.push(`${fileName}=${entries.length}`);
  }

  const regionCounts = Object.fromEntries(VALID_REGIONS.map((r) => [r, 0]));
  let totalRegionEntries = 0;
  for (const entry of Object.values(merged)) {
    for (const r of Object.keys(entry.regions)) {
      regionCounts[r] += 1;
      totalRegionEntries += 1;
    }
  }

  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  const minified = JSON.stringify(merged);
  fs.writeFileSync(OUT_PATH, `${minified}\n`, 'utf8');

  const charCount = Object.keys(merged).length;
  const kb = (Buffer.byteLength(minified, 'utf8') / 1024).toFixed(1);
  console.log(
    `[build_char_lexicon] Merged ${batchFiles.length} batch(es) (${perBatchCounts.join(', ')}) -> ${charCount} chars, ${totalRegionEntries} regional entries (${VALID_REGIONS.map((r) => `${r}:${regionCounts[r]}`).join(', ')})` +
      (overwritten > 0 ? ` [${overwritten} updated from later batch]` : '') +
      ` -> ${path.relative(ROOT, OUT_PATH)} (${kb} KB)`
  );
}

main();
