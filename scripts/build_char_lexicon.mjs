#!/usr/bin/env node
/**
 * Merges and validates `scripts/lexicon_batch_*.json` into minified
 * `src/lib/server/data/charLexiconData.json`.
 *
 * Re-runnable whenever new batches (e.g. `lexicon_batch_3.json`) are added.
 *
 * The raw batch source files are untracked/gitignored and archived in Cloudflare R2:
 *   sinosphere-sans-fonts/backups/lexicon-source/lexicon_batch_*.json
 *   (lexicon_batch_1.json, lexicon_batch_2.json, lexicon_batch_3.json,
 *    lexicon_batch_3b.json, lexicon_batch_4.json)
 *
 * Restore any batch locally via:
 *   npx wrangler r2 object get --remote \
 *     "sinosphere-sans-fonts/backups/lexicon-source/<filename>" \
 *     --file "scripts/<filename>"
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPTS_DIR = path.join(ROOT, 'scripts');
const OUT_PATH = path.join(ROOT, 'src/lib/server/data/charLexiconData.json');

const REQUIRED_LANGS = ['en', 'zh-TW', 'zh-CN', 'ja', 'ko'];
const OPTIONAL_DEF_LANGS = ['zh-HK'];
const VALID_T_LANGS = ['zh-TW', 'zh-HK', 'zh-CN', 'ja', 'ko'];
const VALID_T_LANG_SET = new Set(VALID_T_LANGS);
const VALID_REGIONS = ['cn', 'tw', 'hk', 'jp', 'kr'];
const VALID_REGION_SET = new Set(VALID_REGIONS);
const CJK_OR_PHONETIC_RE =
  /[\u3040-\u30FF\u3105-\u312F\u3131-\u3163\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7A3\uF900-\uFAFF\u{20000}-\u{323AF}]/u;

function requireNonEmptyString(value, ctx) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`Invalid or empty string at ${ctx}`);
  }
  return value.trim();
}

function isLikelyRawEnglish(value) {
  if (!value) return false;
  if (CJK_OR_PHONETIC_RE.test(value)) return false;
  return /[A-Za-z]{2,}/.test(value);
}

function normalizeTranslations(rawT, ctx) {
  if (rawT === undefined || rawT === null) return undefined;
  if (typeof rawT !== 'object' || Array.isArray(rawT)) {
    throw new Error(`${ctx}.t: must be an object`);
  }
  const out = {};
  for (const [k, v] of Object.entries(rawT)) {
    if (!VALID_T_LANG_SET.has(k)) {
      throw new Error(`${ctx}.t.${k}: invalid translation language key`);
    }
    if (v === undefined || v === null) continue;
    const str = requireNonEmptyString(v, `${ctx}.t.${k}`);
    if (isLikelyRawEnglish(str)) {
      throw new Error(`${ctx}.t.${k}: raw English not allowed in translation ("${str}")`);
    }
    out[k] = str;
  }
  return Object.keys(out).length > 0 ? out : undefined;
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
  for (const lang of OPTIONAL_DEF_LANGS) {
    if (typeof raw.def[lang] === 'string' && raw.def[lang].trim()) {
      def[lang] = raw.def[lang].trim();
    }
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
      const pCtx = `${rCtx}.phrases[${idx}]`;
      const norm = {
        text: requireNonEmptyString(p.text, `${pCtx}.text`),
        reading: requireNonEmptyString(p.reading, `${pCtx}.reading`),
        gloss: requireNonEmptyString(p.gloss, `${pCtx}.gloss`),
      };
      const tObj = normalizeTranslations(p.t, pCtx);
      if (tObj) norm.t = tObj;
      return norm;
    });
    if (!reg.sentence || typeof reg.sentence !== 'object' || Array.isArray(reg.sentence)) {
      throw new Error(`${rCtx}.sentence: must be an object`);
    }
    const sentence = {
      text: requireNonEmptyString(reg.sentence.text, `${rCtx}.sentence.text`),
      reading: requireNonEmptyString(reg.sentence.reading, `${rCtx}.sentence.reading`),
      gloss: requireNonEmptyString(reg.sentence.gloss, `${rCtx}.sentence.gloss`),
    };
    const sentT = normalizeTranslations(reg.sentence.t, `${rCtx}.sentence`);
    if (sentT) sentence.t = sentT;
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
  let translatedPhrases = 0;
  let translatedSents = 0;
  for (const entry of Object.values(merged)) {
    for (const [r, reg] of Object.entries(entry.regions)) {
      regionCounts[r] += 1;
      totalRegionEntries += 1;
      for (const p of reg.phrases) {
        if (p.t && Object.keys(p.t).length > 0) translatedPhrases += 1;
      }
      if (reg.sentence?.t && Object.keys(reg.sentence.t).length > 0) translatedSents += 1;
    }
  }

  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  const minified = JSON.stringify(merged);
  fs.writeFileSync(OUT_PATH, `${minified}\n`, 'utf8');

  const charCount = Object.keys(merged).length;
  const kb = (Buffer.byteLength(minified, 'utf8') / 1024).toFixed(1);
  console.log(
    `[build_char_lexicon] Merged ${batchFiles.length} batch(es) (${perBatchCounts.join(', ')}) -> ${charCount} chars, ${totalRegionEntries} regional entries (${VALID_REGIONS.map((r) => `${r}:${regionCounts[r]}`).join(', ')}), t-phrases=${translatedPhrases}, t-sents=${translatedSents}` +
      (overwritten > 0 ? ` [${overwritten} updated from later batch]` : '') +
      ` -> ${path.relative(ROOT, OUT_PATH)} (${kb} KB)`
  );
}

main();
