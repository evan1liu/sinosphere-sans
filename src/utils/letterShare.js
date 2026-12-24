/**
 * Shareable "Write a Letter" URL Encoder, Stroke-Proportional Timeline & PNG Card Renderer
 */
import { CATALOG_BY_CHAR, sortFlagsByPopulation } from '../../shared/catalog.js';
import { strokeLength } from '../../shared/averaging.js';
import { t } from '../../shared/i18n.js';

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

export function encodeLetterPayload({ text = '', from = '', colorByOrder = false } = {}) {
  const safeText = normText(text);
  const safeFrom = sliceCp(String(from || '').trim(), MAX_FROM_LEN);
  return `v1~${colorByOrder ? '1' : '0'}~${encodeUtf8B64u(safeFrom)}~${encodeUtf8B64u(safeText)}`;
}

export function decodeLetterPayload(rawHash) {
  if (!rawHash || typeof rawHash !== 'string') return null;
  try {
    let clean = rawHash.trim().replace(/^#/, '').replace(/^letter=/, '').trim();
    if (!clean.startsWith('v1~') && clean.includes('%')) {
      clean = decodeURIComponent(clean).replace(/^#?letter=/, '').trim();
    }
    const parts = clean.split('~');
    if (parts.length !== 4 || parts[0] !== 'v1' || (parts[1] !== '0' && parts[1] !== '1')) return null;
    const rawFrom = decodeUtf8B64u(parts[2]);
    const rawText = decodeUtf8B64u(parts[3]);
    if (rawFrom === null || rawText === null) return null;
    const text = normText(rawText);
    if (!text.trim()) return null;
    return { text, from: sliceCp(rawFrom.trim(), MAX_FROM_LEN), colorByOrder: parts[1] === '1' };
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
      lines[lines.length - 1].push({ idx, ch, kind: 'space', startStep: steps.length, stepCount: 0 });
      return;
    }
    const meta = CATALOG_BY_CHAR[ch] || null;
    const entry = meta ? atlas[meta.id] : null;
    const ordered = getOrderedGlyphStrokes(entry);
    if (meta && !seenIds.has(meta.id)) {
      seenIds.add(meta.id);
      allFlags += meta.flags || '';
      if (entry?.n > 0) { totalHands += entry.n; drawnFlags += meta.flags || ''; }
    }
    const startStep = steps.length;
    if (ordered.length > 0) {
      ordered.forEach((st, sIdx) => {
        const drawMs = Math.round(clamp(95 + (st.len / 1000) * 240, 105, 310));
        steps.push({ drawMs, gapMs: sIdx === ordered.length - 1 ? 170 : 75 });
      });
      lines[lines.length - 1].push({ idx, ch, kind: 'glyph', meta, entry, ordered, startStep, stepCount: ordered.length });
    } else {
      steps.push({ drawMs: 130, gapMs: 110 });
      lines[lines.length - 1].push({ idx, ch, kind: 'fallback', meta, entry, ordered: [], startStep, stepCount: 1 });
    }
  });
  return { lines, steps, totalSteps: steps.length, totalHands, uniqueFlags: sortFlagsByPopulation(drawnFlags || allFlags) };
}

function strokeOrderColor(idx, total) {
  if (total <= 1) return '#161614';
  const r = idx / (total - 1);
  return `rgb(${Math.round(22 + 162 * r)}, ${Math.round(22 + 33 * r)}, ${Math.round(20 + 24 * r)})`;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function layoutCardRows(lines, innerW, innerH) {
  for (const cell of [124, 104, 88, 76, 66, 56, 48]) {
    const gapX = Math.round(cell * 0.08);
    const gapY = Math.round(cell * 0.24);
    const visualRows = [];
    for (const line of lines) {
      if (line.length === 0) { visualRows.push([]); continue; }
      let cur = [], w = 0;
      for (const tok of line) {
        const tw = tok.kind === 'space' ? Math.round(cell * 0.5) : cell;
        if (cur.length > 0 && w + gapX + tw > innerW) { visualRows.push(cur); cur = []; w = 0; }
        cur.push({ tok, w: tw });
        w += (cur.length > 1 ? gapX : 0) + tw;
      }
      if (cur.length > 0) visualRows.push(cur);
    }
    const totalH = visualRows.length * cell + Math.max(0, visualRows.length - 1) * gapY;
    if (totalH <= innerH || cell === 48) return { cell, gapX, gapY, visualRows, totalH };
  }
  return { cell: 48, gapX: 4, gapY: 12, visualRows: [], totalH: 0 };
}

function drawSeal(ctx, x, y, size, fontSize, serifFont) {
  ctx.fillStyle = '#b8372c';
  roundRect(ctx, x, y, size, size, Math.round(size * 0.18));
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.font = `600 ${fontSize}px ${serifFont}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('共', x + size / 2, y + size / 2 + 1);
}

export async function renderLetterCardBlob({ text = '', from = '', colorByOrder = false, atlas = {}, lang = 'en' }) {
  const W = 1080, H = 1350;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  const uiFont = 'Inter, "Noto Sans TC", "Noto Sans SC", "Noto Sans JP", "Noto Sans KR", -apple-system, sans-serif';
  const serifFont = '"Noto Serif TC", "Noto Serif JP", "Noto Serif SC", Georgia, serif';

  ctx.fillStyle = '#f7f5f0';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#dfd9cd';
  ctx.lineWidth = 2;
  roundRect(ctx, 48, 44, W - 96, H - 88, 22);
  ctx.fill();
  ctx.stroke();

  drawSeal(ctx, 92, 82, 44, 26, serifFont);
  ctx.fillStyle = '#161614';
  ctx.font = `700 26px ${uiFont}`;
  ctx.textAlign = 'left';
  ctx.fillText(lang === 'en' ? t(lang, 'brand') : `${t(lang, 'brandNative')} · ${t(lang, 'brand')}`, 152, 105);
  ctx.fillStyle = '#ece7dc';
  ctx.fillRect(92, 146, W - 184, 2);

  const { lines, totalHands, uniqueFlags } = buildLetterTimeline(text, atlas);
  const { cell, gapX, gapY, visualRows, totalH } = layoutCardRows(lines, W - 192, 910);
  const offsetY = 186 + Math.max(0, Math.round((910 - Math.min(totalH, 910)) * 0.28));

  visualRows.forEach((row, rIdx) => {
    const ry = offsetY + rIdx * (cell + gapY);
    if (ry + cell > 1108) return;
    let rx = 96;
    for (const { tok, w } of row) {
      if (tok.kind === 'glyph') {
        const pad = Math.round(cell * 0.08), gSize = cell - pad * 2;
        tok.ordered.forEach((st, sIdx) => {
          const col = colorByOrder ? strokeOrderColor(sIdx, tok.ordered.length) : '#161614';
          ctx.strokeStyle = col; ctx.fillStyle = col;
          ctx.lineWidth = Math.max(3, gSize * 0.048);
          ctx.lineCap = 'round'; ctx.lineJoin = 'round';
          ctx.beginPath();
          st.pts.forEach(([px, py], pi) => {
            const sx = rx + pad + (px / 1000) * gSize, sy = ry + pad + (py / 1000) * gSize;
            if (pi === 0) ctx.moveTo(sx, sy); else ctx.lineTo(sx, sy);
          });
          if (st.pts.length === 1) {
            ctx.arc(rx + pad + (st.pts[0][0] / 1000) * gSize, ry + pad + (st.pts[0][1] / 1000) * gSize, ctx.lineWidth / 2, 0, Math.PI * 2);
            ctx.fill();
          } else ctx.stroke();
        });
      } else if (tok.kind === 'fallback') {
        ctx.fillStyle = tok.meta ? '#6c665d' : '#262522';
        ctx.font = `400 ${Math.round(cell * 0.68)}px ${serifFont}`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(tok.ch, rx + w / 2, ry + cell / 2 + 2);
      }
      rx += w + gapX;
    }
  });

  drawSeal(ctx, W - 126, 1144, 34, 20, serifFont);
  const cleanFrom = sliceCp(String(from || '').trim(), MAX_FROM_LEN);
  if (cleanFrom) {
    ctx.fillStyle = '#4e4a43'; ctx.font = `500 28px ${serifFont}`; ctx.textAlign = 'right';
    ctx.fillText(`— ${cleanFrom}`, W - 140, 1162, W - 260);
  }
  ctx.fillStyle = '#ece7dc'; ctx.fillRect(92, 1204, W - 184, 2);
  if (totalHands > 0) {
    ctx.fillStyle = '#6f6a60'; ctx.font = `500 20px ${uiFont}`; ctx.textAlign = 'left';
    ctx.fillText(t(lang, 'letterWrittenBy', { hands: totalHands.toLocaleString(), flags: uniqueFlags }), 92, 1252, 560);
  }
  ctx.fillStyle = '#161614'; ctx.font = '700 20px "JetBrains Mono", monospace'; ctx.textAlign = 'right';
  ctx.fillText(typeof window !== 'undefined' ? window.location.host : 'sinosphere-sans.pages.dev', W - 92, 1252);
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), 'image/png'));
}
