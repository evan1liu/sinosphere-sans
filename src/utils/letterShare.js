/**
 * Shareable "Write a Letter" URL Encoder, Stroke-Proportional Timeline & PNG Card Renderer
 */
import { CATALOG_BY_CHAR, sortFlagsByPopulation } from '../../shared/catalog.js';
import { strokeLength } from '../../shared/averaging.js';
import { t } from '../../shared/i18n.js';
import {
  LETTER_PAPER_MAP, LETTER_PAPER_BY_CODE, LETTER_INK_MAP, LETTER_INK_BY_CODE,
  LETTER_SEAL_MAP, LETTER_SEAL_BY_CODE, getPaperTheme, getSealTheme,
  resolveInkStyle, isNarrowPunct, formatLetterDate,
} from './letterThemes.js';

export const MAX_LETTER_LEN = 120;
const MAX_FROM_LEN = 32;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const sliceCp = (s, n) => Array.from(String(s ?? '')).slice(0, n).join('');
const normText = (s) => sliceCp(String(s ?? '').replace(/\r\n?/g, '\n'), MAX_LETTER_LEN);

function encodeUtf8B64u(str) {
  if (!str) return '';
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeUtf8B64u(b64u) {
  if (!b64u) return '';
  if (!/^[A-Za-z0-9\-_]+$/.test(b64u)) return null;
  const pad = b64u.length % 4 === 0 ? '' : '='.repeat(4 - (b64u.length % 4));
  const bin = atob(b64u.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

export function encodeLetterPayload({
  text = '', to = '', from = '', paper = 'washi', ink = 'sumi', dir = 'h', seal = 'gong', colorByOrder = false,
} = {}) {
  const safeText = normText(text);
  const safeTo = sliceCp(String(to || '').trim(), MAX_FROM_LEN);
  const safeFrom = sliceCp(String(from || '').trim(), MAX_FROM_LEN);
  const p = (LETTER_PAPER_MAP[paper] || LETTER_PAPER_MAP.washi).code;
  const i = (LETTER_INK_MAP[colorByOrder && ink === 'sumi' ? 'order' : ink] || LETTER_INK_MAP.sumi).code;
  const d = dir === 'v' ? 'v' : 'h';
  const s = (LETTER_SEAL_MAP[seal] || LETTER_SEAL_MAP.gong).code;
  return `v2~${p}${i}${d}${s}~${encodeUtf8B64u(safeTo)}~${encodeUtf8B64u(safeFrom)}~${encodeUtf8B64u(safeText)}`;
}

export function decodeLetterPayload(rawHash) {
  if (!rawHash || typeof rawHash !== 'string') return null;
  try {
    let clean = rawHash.trim().replace(/^#/, '').replace(/^letter=/, '').trim();
    if (!clean.startsWith('v1~') && !clean.startsWith('v2~') && clean.includes('%')) {
      clean = decodeURIComponent(clean).replace(/^#?letter=/, '').trim();
    }
    const parts = clean.split('~');
    if (parts[0] === 'v1' && parts.length === 4 && (parts[1] === '0' || parts[1] === '1')) {
      const rawFrom = decodeUtf8B64u(parts[2]), rawText = decodeUtf8B64u(parts[3]);
      if (rawFrom === null || rawText === null) return null;
      const text = normText(rawText);
      if (!text.trim()) return null;
      const colorByOrder = parts[1] === '1';
      return { text, to: '', from: sliceCp(rawFrom.trim(), MAX_FROM_LEN), paper: 'washi', ink: colorByOrder ? 'order' : 'sumi', dir: 'h', seal: 'gong', colorByOrder };
    }
    if (parts[0] === 'v2' && parts.length === 5 && parts[1].length === 4) {
      const [pc, ic, dc, sc] = parts[1];
      const paper = LETTER_PAPER_BY_CODE[pc], ink = LETTER_INK_BY_CODE[ic], seal = LETTER_SEAL_BY_CODE[sc];
      if (!paper || !ink || !seal || (dc !== 'h' && dc !== 'v')) return null;
      const rawTo = decodeUtf8B64u(parts[2]), rawFrom = decodeUtf8B64u(parts[3]), rawText = decodeUtf8B64u(parts[4]);
      if (rawTo === null || rawFrom === null || rawText === null) return null;
      const text = normText(rawText);
      if (!text.trim()) return null;
      return { text, to: sliceCp(rawTo.trim(), MAX_FROM_LEN), from: sliceCp(rawFrom.trim(), MAX_FROM_LEN), paper, ink, dir: dc, seal, colorByOrder: ink === 'order' };
    }
    return null;
  } catch {
    return null;
  }
}

export function buildLetterUrl(payload) {
  const encoded = encodeLetterPayload(payload);
  return typeof window === 'undefined' ? `#letter=${encoded}` : `${window.location.origin}${window.location.pathname}#letter=${encoded}`;
}

export function getOrderedGlyphStrokes(entry) {
  if (!entry || !Array.isArray(entry.s) || entry.s.length === 0) return [];
  const seq = Array.isArray(entry.o) && entry.o.length === entry.s.length ? entry.o : entry.s.map((_, i) => i);
  return seq.reduce((out, cIdx, stepIdx) => {
    const pts = entry.s[cIdx];
    if (pts?.length > 0) out.push({ canonicalIdx: cIdx, stepIdx, pts, len: strokeLength(pts) });
    return out;
  }, []);
}

export function buildLetterTimeline(text, atlas = {}) {
  const lines = [[]];
  const steps = [];
  const seenIds = new Set();
  let totalHands = 0;
  let drawnFlags = '';
  let allFlags = '';

  Array.from(normText(text)).forEach((ch, idx) => {
    if (ch === '\n') { lines.push([]); return; }
    if (/^\s$/.test(ch)) {
      lines[lines.length - 1].push({ idx, ch, kind: 'space', narrow: true, startStep: steps.length, stepCount: 0 });
      return;
    }
    const meta = CATALOG_BY_CHAR[ch] || null;
    const entry = meta ? atlas[meta.id] : null;
    const ordered = getOrderedGlyphStrokes(entry);
    const narrow = isNarrowPunct(ch);
    if (meta && !seenIds.has(meta.id)) {
      seenIds.add(meta.id);
      allFlags += meta.flags || '';
      if (entry?.n > 0) { totalHands += entry.n; drawnFlags += meta.flags || ''; }
    }
    const startStep = steps.length;
    if (ordered.length > 0) {
      ordered.forEach((st, sIdx) => {
        const drawMs = Math.round(clamp(90 + (st.len / 1000) * 230, 100, 295));
        steps.push({ drawMs, gapMs: sIdx === ordered.length - 1 ? 155 : 70 });
      });
      lines[lines.length - 1].push({ idx, ch, kind: 'glyph', narrow, meta, entry, ordered, startStep, stepCount: ordered.length });
    } else {
      steps.push({ drawMs: 120, gapMs: 100 });
      lines[lines.length - 1].push({ idx, ch, kind: 'fallback', narrow, meta, entry, ordered: [], startStep, stepCount: 1 });
    }
  });
  return { lines, steps, totalSteps: steps.length, totalHands, uniqueFlags: sortFlagsByPopulation(drawnFlags || allFlags) };
}

function strokeOrderColor(idx, total, darkMode = false) {
  if (total <= 1) return darkMode ? '#efe5d0' : '#161614';
  const r = idx / (total - 1);
  return darkMode
    ? `rgb(${Math.round(239 - 12 * r)}, ${Math.round(229 - 75 * r)}, ${Math.round(208 - 124 * r)})`
    : `rgb(${Math.round(22 + 162 * r)}, ${Math.round(22 + 33 * r)}, ${Math.round(20 + 24 * r)})`;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

function layoutCardTracks(lines, innerPrimary, innerCross, isGenko, vertical) {
  for (const cell of vertical ? [90, 78, 68, 58, 50, 42] : [100, 88, 76, 66, 56, 48, 42]) {
    const gapAlong = isGenko ? 2 : -Math.round(cell * 0.08);
    const gapAcross = Math.round(cell * (vertical ? 0.34 : 0.28));
    const tracks = [];
    for (const line of lines) {
      if (line.length === 0) { tracks.push([]); continue; }
      let cur = [], span = 0;
      for (const tok of line) {
        const ts = isGenko ? cell : tok.kind === 'space' ? Math.round(cell * 0.36) : tok.narrow ? Math.round(cell * 0.6) : cell;
        if (cur.length > 0 && span + gapAlong + ts > innerPrimary) { tracks.push(cur); cur = []; span = 0; }
        cur.push({ tok, span: ts });
        span += (cur.length > 1 ? gapAlong : 0) + ts;
      }
      if (cur.length > 0) tracks.push(cur);
    }
    const crossTotal = tracks.length * cell + Math.max(0, tracks.length - 1) * gapAcross;
    if (crossTotal <= innerCross || cell === 42) return { cell, gapAlong, gapAcross, tracks };
  }
  return { cell: 42, gapAlong: 0, gapAcross: 12, tracks: [] };
}

function drawSeal(ctx, sealId, cx, cy, size, serifFont) {
  const s = getSealTheme(sealId);
  ctx.save(); ctx.fillStyle = s.bg;
  if (s.shape === 'wax') {
    ctx.beginPath(); ctx.arc(cx, cy, size * 0.56, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.38)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(cx, cy, size * 0.44, 0, Math.PI * 2); ctx.stroke();
  } else if (s.shape === 'oval') {
    ctx.beginPath(); ctx.ellipse(cx, cy, size * 0.44, size * 0.58, 0, 0, Math.PI * 2); ctx.fill();
  } else {
    roundRect(ctx, cx - size / 2, cy - size / 2, size, size, Math.round(size * 0.16)); ctx.fill();
  }
  ctx.fillStyle = '#ffffff'; ctx.font = `600 ${Math.round(size * 0.56)}px ${serifFont}`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(s.char, cx, cy + 1); ctx.restore();
}

function drawToken(ctx, tok, x, y, w, h, inkStyle, serifFont, theme) {
  if (tok.kind === 'glyph') {
    const size = Math.min(w, h), ox = x + (w - size) / 2, oy = y + (h - size) / 2;
    tok.ordered.forEach((st, sIdx) => {
      const col = inkStyle.colorByOrder ? strokeOrderColor(sIdx, tok.ordered.length, inkStyle.darkMode) : inkStyle.strokeColor;
      ctx.strokeStyle = col; ctx.fillStyle = col;
      ctx.lineWidth = Math.max(2.8, size * 0.052); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.beginPath();
      st.pts.forEach(([px, py], pi) => {
        const sx = ox + ((px - 85) / 830) * size, sy = oy + ((py - 85) / 830) * size;
        if (pi === 0) ctx.moveTo(sx, sy); else ctx.lineTo(sx, sy);
      });
      if (st.pts.length === 1) {
        ctx.arc(ox + ((st.pts[0][0] - 85) / 830) * size, oy + ((st.pts[0][1] - 85) / 830) * size, ctx.lineWidth / 2, 0, Math.PI * 2);
        ctx.fill();
      } else ctx.stroke();
    });
  } else if (tok.kind === 'fallback') {
    ctx.fillStyle = tok.meta ? theme.mutedText : inkStyle.strokeColor;
    ctx.font = `400 ${Math.round(Math.min(w, h) * 0.72)}px ${serifFont}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(tok.ch, x + w / 2, y + h / 2 + 2);
  }
}

export async function renderLetterCardBlob({
  text = '', to = '', from = '', paper = 'washi', ink = 'sumi', dir = 'h', seal = 'gong', colorByOrder = false, atlas = {}, lang = 'en',
}) {
  const W = 1080, H = 1350;
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  const uiFont = 'Inter, "Noto Sans TC", "Noto Sans SC", "Noto Sans JP", "Noto Sans KR", -apple-system, sans-serif';
  const serifFont = '"Noto Serif TC", "Noto Serif JP", "Noto Serif SC", Georgia, serif';
  const theme = getPaperTheme(paper);
  const inkStyle = resolveInkStyle(paper, colorByOrder && ink === 'sumi' ? 'order' : ink);
  const isGenko = paper === 'genko', vertical = dir === 'v';

  ctx.fillStyle = theme.outerBg; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = theme.paperBg; ctx.strokeStyle = theme.border; ctx.lineWidth = 2.5;
  roundRect(ctx, 48, 44, W - 96, H - 88, 22); ctx.fill(); ctx.stroke();
  ctx.strokeStyle = theme.innerFrame; ctx.lineWidth = 1.2;
  roundRect(ctx, 64, 60, W - 128, H - 120, 14); ctx.stroke();

  drawSeal(ctx, 'gong', 112, 108, 38, serifFont);
  ctx.fillStyle = theme.headerText; ctx.font = `600 24px ${uiFont}`; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  ctx.fillText(lang === 'en' ? t(lang, 'brand') : t(lang, 'brandNative'), 146, 108);
  ctx.fillStyle = theme.mutedText; ctx.font = `400 20px ${serifFont}`; ctx.textAlign = 'right';
  ctx.fillText(formatLetterDate(lang), W - 96, 108);
  ctx.fillStyle = theme.innerFrame; ctx.fillRect(92, 148, W - 184, 1.5);

  const cleanTo = sliceCp(String(to || '').trim(), MAX_FROM_LEN);
  const cleanFrom = sliceCp(String(from || '').trim(), MAX_FROM_LEN);
  const { lines, totalHands, uniqueFlags } = buildLetterTimeline(text, atlas);

  if (vertical) {
    let rightX = W - 108;
    if (cleanTo) {
      ctx.fillStyle = theme.headerText; ctx.font = `500 28px ${serifFont}`; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      Array.from(t(lang, 'letterSalutation', { name: cleanTo })).forEach((c, i) => ctx.fillText(c, rightX - 20, 192 + i * 34));
      rightX -= 76;
    }
    const { cell, gapAlong, gapAcross, tracks } = layoutCardTracks(lines, 880, rightX - 130, isGenko, true);
    tracks.forEach((col, cIdx) => {
      const cx = rightX - (cIdx + 1) * cell - cIdx * gapAcross;
      if (cx < 96) return;
      if (paper === 'lined') {
        ctx.strokeStyle = theme.ruleColor; ctx.lineWidth = 1.4;
        ctx.beginPath(); ctx.moveTo(cx - gapAcross * 0.4, 192); ctx.lineTo(cx - gapAcross * 0.4, 1072); ctx.stroke();
      }
      let cy = 192;
      for (const { tok, span } of col) {
        if (cy + span > 1076) break;
        if (isGenko) { ctx.strokeStyle = theme.ruleColor; ctx.lineWidth = 1.3; ctx.strokeRect(cx, cy, cell, cell); }
        drawToken(ctx, tok, cx, cy, cell, span, inkStyle, serifFont, theme);
        cy += span + gapAlong;
      }
    });
    drawSeal(ctx, seal, 134, 1094, 44, serifFont);
    if (cleanFrom) {
      ctx.fillStyle = theme.headerText; ctx.font = `500 26px ${serifFont}`; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
      Array.from(cleanFrom).forEach((c, i, arr) => ctx.fillText(c, 134, 1044 - (arr.length - 1 - i) * 32));
    }
  } else {
    let bodyTop = 192;
    if (cleanTo) {
      ctx.fillStyle = theme.headerText; ctx.font = `500 28px ${serifFont}`; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      ctx.fillText(t(lang, 'letterSalutation', { name: cleanTo }), 98, bodyTop, W - 200);
      bodyTop += 58;
    }
    const { cell, gapAlong, gapAcross, tracks } = layoutCardTracks(lines, W - 196, 1090 - bodyTop, isGenko, false);
    if (paper === 'lined') {
      ctx.strokeStyle = theme.ruleColor; ctx.lineWidth = 1.4;
      for (let ly = bodyTop + cell; ly < 1104; ly += cell + gapAcross) {
        ctx.beginPath(); ctx.moveTo(96, ly); ctx.lineTo(W - 96, ly); ctx.stroke();
      }
    }
    tracks.forEach((row, rIdx) => {
      const ry = bodyTop + rIdx * (cell + gapAcross);
      if (ry + cell > 1106) return;
      let rx = 98;
      for (const { tok, span } of row) {
        if (isGenko) { ctx.strokeStyle = theme.ruleColor; ctx.lineWidth = 1.3; ctx.strokeRect(rx, ry, cell, cell); }
        drawToken(ctx, tok, rx, ry, span, cell, inkStyle, serifFont, theme);
        rx += span + gapAlong;
      }
    });
    drawSeal(ctx, seal, W - 118, 1144, 44, serifFont);
    if (cleanFrom) {
      ctx.fillStyle = theme.headerText; ctx.font = `500 28px ${serifFont}`; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillText(`— ${cleanFrom}`, W - 156, 1144, W - 280);
    }
  }

  ctx.fillStyle = theme.innerFrame; ctx.fillRect(92, 1200, W - 184, 1.5);
  if (totalHands > 0) {
    ctx.fillStyle = theme.mutedText; ctx.font = `500 20px ${uiFont}`; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText(t(lang, 'letterWrittenBy', { hands: totalHands.toLocaleString(), flags: uniqueFlags }), 92, 1248, 580);
  }
  ctx.fillStyle = theme.headerText; ctx.font = '700 20px "JetBrains Mono", monospace'; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  ctx.fillText(typeof window !== 'undefined' ? window.location.host : 'sinosphere-sans.pages.dev', W - 92, 1248);
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), 'image/png'));
}
