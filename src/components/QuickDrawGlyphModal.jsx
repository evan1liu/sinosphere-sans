import React, { useCallback, useEffect, useRef, useState } from 'react';
import { X, Undo2, Trash2, Check, Loader2 } from 'lucide-react';
import { BOX_SIZE, fitBox, validateStrokes } from '../../shared/averaging.js';
import { traceSmoothStroke } from '../../shared/strokePath.js';
import { t } from '../../shared/i18n.js';
import { ORIGIN_CHOICES, ORIGIN_BY_ID } from '../utils/shareSession.js';
import { orderStepColor } from './GlyphSvg.jsx';
import '../quickDraw.css';

const REGION_KEY = 'sinosphere_region';
const LANG_REGION = { 'zh-CN': 'cn', ja: 'jp', ko: 'kr', 'zh-TW': 'tw' };
const CTA_LABEL = { en: 'Add to letter & typeface', 'zh-TW': '加入信件與共創字體', 'zh-CN': '加入信件与共创字体', ja: '手紙と書体に追加', ko: '편지와 서체에 추가' };
const normRegion = (v) => { const id = typeof v === 'string' ? v : v?.id || v?.backendRegion; return id && ORIGIN_BY_ID[id] ? id : null; };
export const saveRegion = (id) => { try { window.localStorage.setItem(REGION_KEY, id); } catch { /* ignore */ } };
export function resolveRegion(initialRegion, lang) {
  let saved = null;
  try { saved = typeof window !== 'undefined' ? window.localStorage.getItem(REGION_KEY) : null; } catch { /* ignore */ }
  return normRegion(initialRegion) || normRegion(saved) || LANG_REGION[lang] || 'other';
}
export function compactStrokes(strokes) {
  return fitBox((strokes || []).filter((s) => s?.length)).map((s) => {
    const step = s.length > 24 ? Math.ceil(s.length / 24) : 1;
    const out = [];
    for (let i = 0; i < s.length; i += step) { const p = [Math.round(s[i][0]), Math.round(s[i][1])]; const prev = out[out.length - 1]; if (!prev || prev[0] !== p[0] || prev[1] !== p[1]) out.push(p); }
    const last = s[s.length - 1];
    if (last) { const p = [Math.round(last[0]), Math.round(last[1])]; const prev = out[out.length - 1]; if (!prev || prev[0] !== p[0] || prev[1] !== p[1]) out.push(p); }
    return out;
  });
}

function paintPad(canvas, cssSize, ghostChar, committed, live) {
  const ctx = canvas?.getContext('2d');
  if (!canvas || !ctx) return;
  const dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 3);
  const size = Math.max(120, cssSize || canvas.clientWidth || 340);
  const px = Math.round(size * dpr);
  if (canvas.width !== px || canvas.height !== px) { canvas.width = px; canvas.height = px; }
  const map = (v) => (v / BOX_SIZE) * size, pad = map(20), half = size / 2;
  ctx.save(); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#fdfcf9'; ctx.fillRect(0, 0, size, size);
  ctx.strokeStyle = '#c8c0b1'; ctx.lineWidth = Math.max(1, map(6)); ctx.strokeRect(pad, pad, size - pad * 2, size - pad * 2);
  ctx.strokeStyle = '#d7d1c4'; ctx.lineWidth = Math.max(1, map(4)); ctx.setLineDash([Math.max(4, map(16)), Math.max(3.5, map(14))]);
  ctx.beginPath(); ctx.moveTo(half, pad); ctx.lineTo(half, size - pad); ctx.moveTo(pad, half); ctx.lineTo(size - pad, half); ctx.stroke(); ctx.setLineDash([]);
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  if (ghostChar) {
    ctx.fillStyle = 'rgba(22, 22, 20, 0.085)';
    ctx.font = `400 ${Math.round(size * 0.74)}px "Noto Sans TC", "Noto Sans JP", "Noto Sans SC", "Noto Sans KR", sans-serif`;
    ctx.fillText(ghostChar, half, size * 0.515);
  }
  const all = live ? [...committed, live] : committed, lw = Math.max(5, map(36));
  ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.lineWidth = lw;
  for (let i = 0; i < all.length; i++) {
    const pts = all[i]; if (!pts?.length) continue;
    const col = orderStepColor(i, all.length); ctx.strokeStyle = col; ctx.fillStyle = col;
    if (pts.length === 1) { ctx.beginPath(); ctx.arc(map(pts[0][0]), map(pts[0][1]), lw / 2, 0, Math.PI * 2); ctx.fill(); }
    else { traceSmoothStroke(ctx, pts, map, map); ctx.stroke(); }
  }
  if (committed.length > 0) {
    const r = Math.max(6.5, map(23));
    ctx.font = `700 ${Math.max(8, Math.round(map(26)))}px "JetBrains Mono", ui-monospace, monospace`;
    ctx.lineWidth = Math.max(1.4, map(5));
    for (let i = 0; i < committed.length; i++) {
      const pt = committed[i]?.[0]; if (!pt) continue;
      const col = orderStepColor(i, all.length), sx = map(pt[0]), sy = map(pt[1]);
      ctx.fillStyle = '#ffffff'; ctx.beginPath(); ctx.arc(sx, sy, r, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = col; ctx.stroke(); ctx.fillStyle = col; ctx.fillText(String(i + 1), sx, sy + 0.5);
    }
  }
  ctx.restore();
}

export function GlyphDrawPad({ lang = 'en', glyphId, char, region, onChangeRegion, ctaLabel, submitId, submitting = false, error = '', onClearError, onSubmit }) {
  const [strokes, setStrokes] = useState([]);
  const [localError, setLocalError] = useState('');
  const padRef = useRef(null), canvasRef = useRef(null);
  const stRef = useRef({ size: 340, strokes: [], active: null, ptrId: null, mounted: true, char: '' });
  stRef.current.char = char || ''; stRef.current.strokes = strokes;
  const redraw = useCallback(() => { const s = stRef.current; paintPad(canvasRef.current, s.size, s.char, s.strokes, s.active); }, []);
  const resetPad = useCallback(() => { stRef.current.ptrId = null; stRef.current.active = null; stRef.current.strokes = []; setStrokes([]); setLocalError(''); onClearError?.(); }, [onClearError]);
  const handleUndo = useCallback(() => {
    if (submitting) return;
    setLocalError(''); onClearError?.();
    setStrokes((prev) => { const next = prev.slice(0, -1); stRef.current.strokes = next; return next; });
  }, [submitting, onClearError]);

  useEffect(() => { resetPad(); }, [glyphId, resetPad]);
  useEffect(() => { redraw(); }, [strokes, char, redraw]);
  useEffect(() => {
    stRef.current.mounted = true;
    const wrap = padRef.current;
    const sync = () => { if (wrap?.clientWidth > 0) { stRef.current.size = wrap.clientWidth; redraw(); } };
    sync();
    const ro = wrap && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(sync) : null;
    ro?.observe(wrap); document.fonts?.ready?.then(() => { if (stRef.current.mounted) redraw(); });
    return () => { stRef.current.mounted = false; ro?.disconnect(); };
  }, [glyphId, redraw]);
  useEffect(() => {
    const onKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && stRef.current.strokes.length && !submitting) { e.preventDefault(); handleUndo(); }
    };
    window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey);
  }, [submitting, handleUndo]);

  const toBox = (cx, cy) => {
    const r = canvasRef.current.getBoundingClientRect();
    return [Math.round(Math.max(0, Math.min(BOX_SIZE, ((cx - r.left) / Math.max(1, r.width)) * BOX_SIZE)) * 10) / 10, Math.round(Math.max(0, Math.min(BOX_SIZE, ((cy - r.top) / Math.max(1, r.height)) * BOX_SIZE)) * 10) / 10];
  };
  const pushPt = (pt) => {
    const cur = stRef.current.active;
    if (!cur?.length) { stRef.current.active = [pt]; return true; }
    if (cur.length >= 580 || Math.hypot(pt[0] - cur[cur.length - 1][0], pt[1] - cur[cur.length - 1][1]) < 6) return false;
    cur.push(pt); return true;
  };
  const onPointerDown = (e) => {
    if (submitting || stRef.current.ptrId !== null || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault(); window.getSelection?.()?.removeAllRanges?.();
    try { e.currentTarget.setPointerCapture?.(e.pointerId); } catch { /* ignore */ }
    stRef.current.ptrId = e.pointerId; stRef.current.active = [toBox(e.clientX, e.clientY)];
    if (localError) setLocalError(''); onClearError?.(); redraw();
  };
  const onPointerMove = (e) => {
    if (stRef.current.ptrId !== e.pointerId) return;
    e.preventDefault();
    const evs = e.nativeEvent?.getCoalescedEvents?.();
    let changed = false;
    if (evs?.length) { for (const ev of evs) if (pushPt(toBox(ev.clientX, ev.clientY))) changed = true; }
    else changed = pushPt(toBox(e.clientX, e.clientY));
    if (changed) redraw();
  };
  const finishStroke = (e) => {
    if (stRef.current.ptrId === null || (e && e.pointerId !== stRef.current.ptrId)) return;
    e?.preventDefault?.();
    if (e?.currentTarget?.hasPointerCapture?.(e.pointerId)) { try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* ignore */ } }
    stRef.current.ptrId = null;
    const finished = stRef.current.active; stRef.current.active = null;
    if (finished?.length) { const c = [...finished]; setStrokes((prev) => { const next = [...prev, c]; stRef.current.strokes = next; return next; }); }
    else redraw();
  };
  const shownError = error || localError;
  return (
    <div className="modal-body quick-draw-body">
      <div className="quick-draw-regions" role="group" aria-label={t(lang, 'whereAreYouFrom')}>
        {ORIGIN_CHOICES.map((opt) => {
          const active = region === opt.id, label = t(lang, `region_${opt.id}`);
          return (
            <button key={opt.id} type="button" className={`quick-draw-region-pill ${active ? 'is-active' : ''}`} aria-pressed={active} aria-label={label} title={label} disabled={submitting} onClick={() => onChangeRegion?.(opt.id)}>
              <span className="quick-draw-region-flag">{opt.flag}</span>{active && <span>{label}</span>}
            </button>
          );
        })}
      </div>
      <div ref={padRef} className="canvas-frame quick-draw-pad">
        <canvas ref={canvasRef} className="quick-draw-canvas" aria-label={char} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={finishStroke} onPointerCancel={finishStroke} onLostPointerCapture={finishStroke} onContextMenu={(e) => e.preventDefault()} />
        {strokes.length > 0 && <span className="quick-draw-stroke-badge" aria-hidden="true">{t(lang, 'strokesUnit', { n: strokes.length })}</span>}
      </div>
      {shownError && <div className="inline-alert error quick-draw-error" role="alert">{shownError}</div>}
      <div className="quick-draw-tools">
        <button type="button" className="btn-ghost" disabled={strokes.length === 0 || submitting} onClick={handleUndo}><Undo2 size={14} /><span>{t(lang, 'undo')}</span></button>
        <button type="button" className="btn-ghost" disabled={strokes.length === 0 || submitting} onClick={() => !submitting && resetPad()}><Trash2 size={14} /><span>{t(lang, 'clear')}</span></button>
      </div>
      <button type="button" id={submitId} className="cta-pill quick-draw-submit" disabled={strokes.length === 0 || submitting} onClick={() => {
        if (submitting || strokes.length === 0) return;
        const check = validateStrokes(strokes);
        if (!check.ok) { setLocalError(check.reason || 'Drawing could not be saved.'); return; }
        setLocalError(''); onSubmit?.(strokes);
      }}>
        {submitting ? <Loader2 size={15} className="quick-draw-spin" /> : <Check size={16} />}
        <span>{submitting ? t(lang, 'saving') : ctaLabel}</span>
      </button>
    </div>
  );
}

export default function QuickDrawGlyphModal({ lang = 'en', glyphMeta, initialRegion, onSelectRegion, onSubmitDrawing, onClose }) {
  const [region, setRegion] = useState(() => resolveRegion(initialRegion, lang));
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const stRef = useRef({ inside: false, mounted: true });
  useEffect(() => { const next = normRegion(initialRegion); if (next) setRegion(next); }, [initialRegion]);
  useEffect(() => { setError(''); setSubmitting(false); }, [glyphMeta?.id]);
  useEffect(() => { stRef.current.mounted = true; return () => { stRef.current.mounted = false; }; }, []);
  useEffect(() => {
    if (!glyphMeta) return undefined;
    const onKey = (e) => { if (e.key === 'Escape' && !submitting) { e.preventDefault(); onClose?.(); } };
    window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey);
  }, [glyphMeta, submitting, onClose]);
  if (!glyphMeta) return null;
  const reading = glyphMeta.reading ? String(glyphMeta.reading).split('/')[0].trim() : '';
  return (
    <div className="modal-backdrop quick-draw-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) stRef.current.inside = false; }} onMouseDown={(e) => { if (e.target === e.currentTarget) e.preventDefault(); }} onClick={(e) => { e.preventDefault(); e.stopPropagation(); if (stRef.current.inside) { stRef.current.inside = false; return; } if (e.target === e.currentTarget && !submitting) onClose?.(); }} role="dialog" aria-modal="true" aria-label={glyphMeta.char}>
      <div className="modal-sheet modal-sheet-compact quick-draw-modal" onPointerDown={() => { stRef.current.inside = true; }} onClick={(e) => { stRef.current.inside = false; e.stopPropagation(); }}>
        <div className="modal-header">
          <div className="quick-draw-target">
            <span className="quick-draw-char">{glyphMeta.char}</span>
            {glyphMeta.flags && <span className="quick-draw-flags">{glyphMeta.flags}</span>}
            {reading && <span className="quick-draw-reading">{reading}</span>}
          </div>
          <button type="button" className="menu-trigger" disabled={submitting} onClick={() => onClose?.()} aria-label={t(lang, 'close')}><X size={20} /></button>
        </div>
        <GlyphDrawPad lang={lang} glyphId={glyphMeta.id} char={glyphMeta.char} region={region} onChangeRegion={(id) => { setRegion(id); saveRegion(id); onSelectRegion?.(id); }} ctaLabel={CTA_LABEL[lang] || CTA_LABEL.en} submitting={submitting} error={error} onClearError={() => setError('')} onSubmit={async (strokes) => {
          setSubmitting(true); saveRegion(region);
          try {
            const result = onSubmitDrawing ? await onSubmitDrawing({ glyphId: glyphMeta.id, strokes, region }) : { ok: false };
            if (!stRef.current.mounted) return;
            if (result && result.ok === false) { setError(result.error || result.reason || 'Drawing could not be saved.'); setSubmitting(false); return; }
            onClose?.(result);
          } catch (err) { if (stRef.current.mounted) { setError(err?.message || 'Drawing could not be saved.'); setSubmitting(false); } }
        }} />
      </div>
    </div>
  );
}
