import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link2, PenTool, Play, Share2, Palette, FastForward } from 'lucide-react';
import { t } from '../../shared/i18n.js';
import GlyphSvg from './GlyphSvg.jsx';
import { MAX_LETTER_LEN, buildLetterTimeline, buildLetterUrl, renderLetterCardBlob } from '../utils/letterShare.js';
import '../letter.css';

export default function LetterView({
  lang = 'en',
  atlas = {},
  initialLetter = null,
  defaultFrom = '',
  onEnsureGlyphs,
  onOpenGlyph,
  onStartDrawing,
  onClearInitialLetter,
}) {
  const [isReading, setIsReading] = useState(Boolean(initialLetter?.text));
  const [text, setText] = useState(initialLetter?.text || '生日快樂！');
  const [from, setFrom] = useState(initialLetter?.text ? initialLetter.from || '' : defaultFrom || '');
  const [colorByOrder, setColorByOrder] = useState(Boolean(initialLetter?.colorByOrder));
  const [speed, setSpeed] = useState(1);
  const [globalTick, setGlobalTick] = useState(1);
  const [playing, setPlaying] = useState(true);
  const [replayNonce, setReplayNonce] = useState(0);
  const [copyFeedback, setCopyFeedback] = useState('');
  const [sharingImage, setSharingImage] = useState(false);

  const textareaRef = useRef(null);
  const requestedIdsRef = useRef(new Map());
  const prevRef = useRef({ text, totalSteps: 0, loadedGlyphs: 0 });
  const restartPlayback = () => { setGlobalTick(1); setPlaying(true); setReplayNonce((n) => n + 1); };

  useEffect(() => {
    if (!initialLetter?.text) return;
    setIsReading(true); setText(initialLetter.text); setFrom(initialLetter.from || '');
    setColorByOrder(Boolean(initialLetter.colorByOrder)); restartPlayback();
  }, [initialLetter]);

  const { lines, steps, totalSteps, totalHands, uniqueFlags } = useMemo(
    () => buildLetterTimeline(text, atlas),
    [text, atlas]
  );
  const charCount = useMemo(() => Array.from(text).length, [text]);
  const loadedGlyphCount = useMemo(
    () => lines.reduce((sum, row) => sum + row.filter((tok) => tok.kind === 'glyph').length, 0),
    [lines]
  );

  useEffect(() => {
    if (!onEnsureGlyphs) return;
    const missing = [], seen = new Set();
    for (const row of lines) {
      for (const tok of row) {
        if (!tok.meta || seen.has(tok.meta.id)) continue;
        seen.add(tok.meta.id);
        const entry = atlas[tok.meta.id];
        if (entry?.s?.length > 0 || (entry && entry.n === 0)) continue;
        const knownDrawn = Boolean(entry && entry.n > 0);
        const prevReq = requestedIdsRef.current.get(tok.meta.id);
        if (prevReq === undefined || (knownDrawn && prevReq === false)) {
          requestedIdsRef.current.set(tok.meta.id, knownDrawn);
          missing.push(tok.meta.id);
        }
      }
    }
    if (missing.length > 0) onEnsureGlyphs(missing);
  }, [lines, atlas, onEnsureGlyphs]);

  useEffect(() => {
    const prev = prevRef.current;
    prevRef.current = { text, totalSteps, loadedGlyphs: loadedGlyphCount };
    if (totalSteps === 0) { setGlobalTick(0); setPlaying(false); return; }
    if (text === prev.text) {
      if (loadedGlyphCount > prev.loadedGlyphs) restartPlayback();
      return;
    }
    const appended = prev.text.length > 0 && text.startsWith(prev.text) && text.length - prev.text.length <= 4;
    if (appended && prev.totalSteps > 0 && totalSteps > prev.totalSteps) {
      setGlobalTick((cur) => (playing ? Math.min(cur, prev.totalSteps) : prev.totalSteps + 1));
      setPlaying(true);
    } else restartPlayback();
  }, [text, totalSteps, loadedGlyphCount]);

  const effSpeed = speed * (totalSteps > 80 ? Math.min(1.8, 1 + (totalSteps - 80) / 160) : 1);

  useEffect(() => {
    if (!playing || totalSteps === 0) return undefined;
    const curStep = steps[Math.min(Math.max(globalTick - 1, 0), totalSteps - 1)];
    if (!curStep) return undefined;
    if (globalTick >= totalSteps) {
      const doneTimer = setTimeout(() => setPlaying(false), Math.round(curStep.drawMs / effSpeed) + 80);
      return () => clearTimeout(doneTimer);
    }
    const waitMs = Math.max(45, Math.round((curStep.drawMs + curStep.gapMs) / effSpeed));
    const timer = setTimeout(() => setGlobalTick((g) => Math.min(totalSteps, g + 1)), waitMs);
    return () => clearTimeout(timer);
  }, [playing, globalTick, totalSteps, steps, effSpeed, replayNonce]);

  const handleWriteReply = () => {
    setIsReading(false); setText(''); setFrom(defaultFrom || ''); setGlobalTick(0); setPlaying(false);
    onClearInitialLetter?.();
    setTimeout(() => textareaRef.current?.focus(), 40);
  };

  const handleCopyLink = async () => {
    if (!text.trim()) return;
    const url = buildLetterUrl({ text, from, colorByOrder });
    try {
      await navigator.clipboard.writeText(url);
      setCopyFeedback(t(lang, 'letterLinkCopied'));
      setTimeout(() => setCopyFeedback(''), 2600);
    } catch { window.prompt(t(lang, 'letterCopyLink'), url); }
  };

  const handleShareImage = async () => {
    if (sharingImage || !text.trim()) return;
    setSharingImage(true);
    try {
      const blob = await renderLetterCardBlob({ text, from, colorByOrder, atlas, lang });
      if (!blob) return;
      const file = new File([blob], 'sinosphere-sans-letter.png', { type: 'image/png' });
      const shareUrl = buildLetterUrl({ text, from, colorByOrder });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ title: `${t(lang, 'letterTitle')} · ${t(lang, 'brand')}`, url: shareUrl, files: [file] });
      } else {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = 'sinosphere-sans-letter.png';
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
      }
    } catch { /* dismissed share sheet */ } finally { setSharingImage(false); }
  };

  const presets = useMemo(
    () => Array.from(new Set(['生日快樂！', t(lang, 'letterPreset1'), t(lang, 'letterPreset2'), t(lang, 'letterPreset3')].filter((s) => s && !s.startsWith('letterPreset')))).slice(0, 4),
    [lang]
  );
  const curStepObj = steps[Math.min(Math.max(globalTick - 1, 0), Math.max(0, totalSteps - 1))];
  const activeDurSec = curStepObj ? Math.max(0.06, Math.round(curStepObj.drawMs / effSpeed) / 1000) : 0.18;
  const cleanFrom = from.trim();

  return (
    <main className="page-container letter-page">
      {!isReading && (
        <>
          <div className="lab-hero" style={{ marginBottom: '16px' }}>
            <h1>{t(lang, 'letterTitle')}</h1>
            <p>{t(lang, 'letterSubtitle')}</p>
          </div>
          <section className="letter-composer" aria-label={t(lang, 'letterTitle')}>
            <textarea
              ref={textareaRef}
              className="letter-textarea"
              rows={3}
              value={text}
              onChange={(e) => {
                const chars = Array.from(e.target.value);
                setText(chars.length > MAX_LETTER_LEN ? chars.slice(0, MAX_LETTER_LEN).join('') : e.target.value);
              }}
              placeholder={t(lang, 'letterPlaceholder')}
            />
            <div className="letter-composer-row">
              <label className="letter-from-field">
                <span>{t(lang, 'letterFromLabel')}</span>
                <input type="text" maxLength={32} value={from} onChange={(e) => setFrom(e.target.value)} placeholder={t(lang, 'letterFromPlaceholder')} />
              </label>
              <span className="letter-char-count">{charCount} / {MAX_LETTER_LEN}</span>
            </div>
            <div className="letter-presets">
              {presets.map((p) => (
                <button key={p} type="button" className="preset-chip" onClick={() => { setText(p); restartPlayback(); }}>{p}</button>
              ))}
            </div>
          </section>
        </>
      )}

      <section className="letter-paper" aria-label={t(lang, 'letterTitle')}>
        <div className="letter-paper-head">
          <span className="seal-mark" aria-hidden="true">共</span>
          <span className="letter-paper-brand">
            {lang === 'en' ? t(lang, 'brand') : `${t(lang, 'brandNative')} · ${t(lang, 'brand')}`}
          </span>
        </div>
        <div className="letter-lines">
          {totalSteps === 0 ? (
            <p className="letter-empty-hint">{t(lang, 'letterEmptyHint')}</p>
          ) : (
            lines.map((row, rIdx) => (
              <div key={rIdx} className="letter-line">
                {row.map((tok) => {
                  if (tok.kind === 'space') return <span key={tok.idx} className="letter-space" aria-hidden="true" />;
                  const started = !playing || globalTick > tok.startStep;
                  const localVisible = !playing ? tok.stepCount : Math.max(0, Math.min(tok.stepCount, globalTick - tok.startStep));
                  const isCurrent = playing && globalTick > tok.startStep && globalTick <= tok.startStep + tok.stepCount;
                  const activeStep = isCurrent ? localVisible - 1 : -1;
                  const content = tok.kind === 'glyph' ? (
                    <GlyphSvg key={`${tok.idx}-${replayNonce}`} strokes={tok.entry.s} order={tok.entry.o} strokeWidth={36} colorByOrder={colorByOrder} visibleCount={localVisible} activeStep={activeStep} activeDurationSec={activeDurSec} />
                  ) : (
                    <span className={`letter-fallback ${tok.meta ? 'is-undrawn' : ''} ${isCurrent ? 'is-entering' : ''}`}>{tok.ch}</span>
                  );
                  return tok.meta && onOpenGlyph ? (
                    <button key={tok.idx} type="button" className={`letter-glyph-cell is-clickable ${started ? '' : 'is-pending'}`} title={`${tok.meta.char} ${tok.meta.flags}`} onClick={() => onOpenGlyph(tok.meta)}>{content}</button>
                  ) : (
                    <span key={tok.idx} className={`letter-glyph-cell ${started ? '' : 'is-pending'}`}>{content}</span>
                  );
                })}
              </div>
            ))
          )}
        </div>
        <footer className="letter-footer">
          <div className="letter-attribution">
            {totalHands > 0 ? t(lang, 'letterWrittenBy', { hands: totalHands.toLocaleString(), flags: uniqueFlags }) : '\u00a0'}
          </div>
          <div className="letter-signature">
            {cleanFrom && <span>— {cleanFrom}</span>}
            <span className="letter-seal-stamp" aria-hidden="true">共</span>
          </div>
        </footer>
      </section>

      <div className="letter-toolbar">
        <button type="button" id="letter-replay-btn" className="btn-ghost" disabled={totalSteps === 0} onClick={() => totalSteps > 0 && restartPlayback()}><Play size={14} /><span>{t(lang, 'replayRun')}</span></button>
        <button type="button" className={`btn-ghost ${speed === 2 ? 'active' : ''}`} onClick={() => setSpeed((s) => (s === 1 ? 2 : 1))} aria-pressed={speed === 2}><FastForward size={14} /><span>{speed}×</span></button>
        <button type="button" className={`btn-ghost ${colorByOrder ? 'active' : ''}`} onClick={() => setColorByOrder((c) => !c)} aria-pressed={colorByOrder}><Palette size={14} /><span>{t(lang, 'letterStrokeColors')}</span></button>
        {isReading && <button type="button" className="btn-primary" onClick={handleWriteReply}><PenTool size={14} /><span>{t(lang, 'letterWriteReply')}</span></button>}
        {isReading && onStartDrawing && <button type="button" className="btn-seal" onClick={onStartDrawing}><PenTool size={14} /><span>{t(lang, 'startDrawing')}</span></button>}
        <button type="button" id="letter-copy-link-btn" className={isReading ? 'btn-ghost' : 'btn-primary'} disabled={!text.trim()} onClick={handleCopyLink}><Link2 size={14} /><span>{copyFeedback || t(lang, 'letterCopyLink')}</span></button>
        <button type="button" id="letter-share-img-btn" className={isReading ? 'btn-ghost' : 'btn-seal'} disabled={!text.trim() || sharingImage} onClick={handleShareImage}><Share2 size={14} /><span>{sharingImage ? t(lang, 'creatingCard') : t(lang, 'letterShareImage')}</span></button>
      </div>
    </main>
  );
}
