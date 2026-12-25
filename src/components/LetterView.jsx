import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Mail, PenTool, Play, Share2, AlignLeft, AlignVerticalJustifyStart } from 'lucide-react';
import { t } from '../../shared/i18n.js';
import { STROKE_WIDTH } from '../../shared/strokePath.js';
import GlyphSvg from './GlyphSvg.jsx';
import QuickDrawGlyphModal from './QuickDrawGlyphModal.jsx';
import { MAX_LETTER_LEN, buildLetterTimeline, buildLetterUrl, splitGraphemes } from '../utils/letterShare.js';
import { getAnonIdSync } from '../utils/identity.js';
import { charHref, isPlainLeftClick } from '../utils/urlState.js';
import {
  LETTER_PAPERS, LETTER_INKS, LETTER_SEALS,
  getPaperTheme, getSealTheme, resolveInkStyle, formatLetterDate,
} from '../utils/letterThemes.js';
import '../letter.css';

export default function LetterView({
  lang = 'en',
  atlas = {},
  initialLetter = null,
  loadingLetter = false,
  defaultFrom = '',
  selectedOriginId = null,
  onSelectOrigin,
  onSubmitDrawing,
  onBack,
  onEnsureGlyphs,
  onOpenGlyph,
  onStartDrawing,
  onClearInitialLetter,
}) {
  const [drawMissingMeta, setDrawMissingMeta] = useState(null);
  const [isReading, setIsReading] = useState(Boolean(initialLetter?.text));
  const [envelopeSealed, setEnvelopeSealed] = useState(Boolean(initialLetter?.text));
  const [envelopeOpening, setEnvelopeOpening] = useState(false);
  const [text, setText] = useState(initialLetter?.text || '');
  const [to, setTo] = useState(initialLetter?.to || '');
  const [from, setFrom] = useState(initialLetter?.text ? initialLetter.from || '' : defaultFrom || '');
  const [paper, setPaper] = useState(initialLetter?.paper || 'washi');
  const [ink, setInk] = useState(initialLetter?.ink || (initialLetter?.colorByOrder ? 'order' : 'sumi'));
  const [dir, setDir] = useState(initialLetter?.dir || 'h');
  const [seal, setSeal] = useState(initialLetter?.seal || 'gong');
  const [globalTick, setGlobalTick] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [replayNonce, setReplayNonce] = useState(0);
  const [shareFeedback, setShareFeedback] = useState('');
  const [sharing, setSharing] = useState(false);

  const textareaRef = useRef(null);
  const savedShareRef = useRef({ sig: '', url: '' });
  const requestedIdsRef = useRef(new Map());
  const prevRef = useRef({ text, totalSteps: 0, loadedGlyphs: 0 });
  const restartPlayback = () => { setGlobalTick(1); setPlaying(true); setReplayNonce((n) => n + 1); };

  useEffect(() => {
    if (!initialLetter?.text) return;
    setIsReading(true);
    setEnvelopeSealed(true);
    setEnvelopeOpening(false);
    setText(initialLetter.text);
    setTo(initialLetter.to || '');
    setFrom(initialLetter.from || '');
    setPaper(initialLetter.paper || 'washi');
    setInk(initialLetter.ink || (initialLetter.colorByOrder ? 'order' : 'sumi'));
    setDir(initialLetter.dir || 'h');
    setSeal(initialLetter.seal || 'gong');
    setGlobalTick(0);
    setPlaying(false);
  }, [initialLetter]);

  const { lines, steps, totalSteps, totalHands, uniqueFlags } = useMemo(
    () => buildLetterTimeline(text, atlas),
    [text, atlas]
  );
  const charCount = useMemo(() => splitGraphemes(text).length, [text]);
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
    if (totalSteps === 0 || envelopeSealed) { setGlobalTick(0); setPlaying(false); return; }
    if (text === prev.text) {
      if (loadedGlyphCount > prev.loadedGlyphs) restartPlayback();
      return;
    }
    const appended = prev.text.length > 0 && text.startsWith(prev.text) && text.length - prev.text.length <= 4;
    if (appended && prev.totalSteps > 0 && totalSteps > prev.totalSteps) {
      setGlobalTick((cur) => (playing ? Math.min(cur, prev.totalSteps) : prev.totalSteps + 1));
      setPlaying(true);
    } else restartPlayback();
  }, [text, totalSteps, loadedGlyphCount, envelopeSealed]);

  const effSpeed = 1;

  useEffect(() => {
    if (!playing || totalSteps === 0 || envelopeSealed) return undefined;
    const curStep = steps[Math.min(Math.max(globalTick - 1, 0), totalSteps - 1)];
    if (!curStep) return undefined;
    if (globalTick >= totalSteps) {
      const doneTimer = setTimeout(() => setPlaying(false), Math.round(curStep.drawMs / effSpeed) + 80);
      return () => clearTimeout(doneTimer);
    }
    const waitMs = Math.max(45, Math.round((curStep.drawMs + curStep.gapMs) / effSpeed));
    const timer = setTimeout(() => setGlobalTick((g) => Math.min(totalSteps, g + 1)), waitMs);
    return () => clearTimeout(timer);
  }, [playing, globalTick, totalSteps, steps, effSpeed, replayNonce, envelopeSealed]);

  const handleOpenEnvelope = () => {
    if (envelopeOpening) return;
    setEnvelopeOpening(true);
    setTimeout(() => {
      setEnvelopeSealed(false);
      setEnvelopeOpening(false);
      if (totalSteps > 0) restartPlayback();
    }, 460);
  };

  const handleCreateOwn = () => {
    setIsReading(false);
    setEnvelopeSealed(false);
    setText('');
    setTo('');
    setFrom(defaultFrom || '');
    setGlobalTick(0);
    setPlaying(false);
    onClearInitialLetter?.();
    setTimeout(() => textareaRef.current?.focus(), 40);
  };

  const handleShareLetter = async () => {
    if (!text.trim() || sharing) return;
    const payload = { text, to, from, paper, ink, dir, seal, colorByOrder: ink === 'order' };
    let shareUrl = initialLetter?.id ? `${window.location.origin}/l/${initialLetter.id}` : '';
    const sig = JSON.stringify(payload);
    if (!shareUrl && savedShareRef.current.sig === sig && savedShareRef.current.url) {
      shareUrl = savedShareRef.current.url;
    }
    if (!shareUrl) {
      setSharing(true);
      try {
        const res = await fetch('/api/letters', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ ...payload, anonId: getAnonIdSync() }),
        }).then((r) => r.json());
        if (res?.ok && res.url) {
          shareUrl = res.url;
          savedShareRef.current = { sig, url: shareUrl };
        }
      } catch {
        // offline fallback below
      } finally {
        setSharing(false);
      }
    }
    if (!shareUrl) shareUrl = buildLetterUrl(payload);
    const title = t(lang, 'brandNative');
    if (typeof navigator !== 'undefined' && navigator.share) {
      try {
        await navigator.share({ title, url: shareUrl });
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(shareUrl);
      setShareFeedback(t(lang, 'letterLinkCopied'));
      setTimeout(() => setShareFeedback(''), 2600);
    } catch {
      window.prompt(t(lang, 'letterShareLink'), shareUrl);
    }
  };

  const paperTheme = getPaperTheme(paper);
  const sealTheme = getSealTheme(seal);
  const inkStyle = resolveInkStyle(paper, ink);
  const curStepObj = steps[Math.min(Math.max(globalTick - 1, 0), Math.max(0, totalSteps - 1))];
  const activeDurSec = curStepObj ? Math.max(0.06, Math.round(curStepObj.drawMs / effSpeed) / 1000) : 0.18;
  const cleanTo = to.trim();
  const cleanFrom = from.trim();
  const dateLabel = useMemo(() => formatLetterDate(lang), [lang]);
  const paperVars = {
    '--lp-bg': paperTheme.paperBg,
    '--lp-border': paperTheme.border,
    '--lp-frame': paperTheme.innerFrame,
    '--lp-rule': paperTheme.ruleColor,
    '--lp-muted': paperTheme.mutedText,
    '--lp-head': paperTheme.headerText,
    '--lp-ink': inkStyle.strokeColor,
  };

  return (
    <main className="page-container letter-page">
      {onBack && (
        <button type="button" className="page-back-btn" id="letter-back-btn" onClick={onBack}>
          <ArrowLeft size={15} />
          <span>{t(lang, 'back')}</span>
        </button>
      )}
      {!isReading && !loadingLetter && (
        <>
          <div className="lab-hero" style={{ marginBottom: '12px' }}>
            <h1>{t(lang, 'letterTitle')}</h1>
          </div>
          <section className="letter-composer" aria-label={t(lang, 'letterTitle')}>
            <textarea
              ref={textareaRef}
              className="letter-textarea"
              rows={3}
              value={text}
              onChange={(e) => {
                const chars = splitGraphemes(e.target.value);
                setText(chars.length > MAX_LETTER_LEN ? chars.slice(0, MAX_LETTER_LEN).join('') : e.target.value);
              }}
              placeholder={t(lang, 'letterPlaceholder')}
            />
            <div className="letter-composer-row">
              <label className="letter-name-field">
                <span>{t(lang, 'letterToLabel')}</span>
                <input type="text" maxLength={32} value={to} onChange={(e) => setTo(e.target.value)} placeholder={t(lang, 'letterToPlaceholder')} />
              </label>
              <label className="letter-name-field">
                <span>{t(lang, 'letterFromLabel')}</span>
                <input type="text" maxLength={32} value={from} onChange={(e) => setFrom(e.target.value)} placeholder={t(lang, 'letterFromPlaceholder')} />
              </label>
              <span className="letter-char-count">{charCount} / {MAX_LETTER_LEN}</span>
            </div>

            <div className="letter-custom-bar">
              <div className="letter-custom-group" role="group" aria-label="Paper style">
                {LETTER_PAPERS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className={`paper-pill ${paper === p.id ? 'active' : ''}`}
                    onClick={() => setPaper(p.id)}
                  >
                    <span className="paper-dot" style={{ background: p.swatch, borderColor: p.swatchRing }} />
                    <span>{t(lang, `letterPaper${p.id[0].toUpperCase()}${p.id.slice(1)}`)}</span>
                  </button>
                ))}
              </div>
              <div className="letter-custom-group" role="group" aria-label="Ink, direction, and seal">
                {LETTER_INKS.map((i) => (
                  <button
                    key={i.id}
                    type="button"
                    className={`ink-dot-btn ${ink === i.id ? 'active' : ''}`}
                    title={i.id}
                    aria-label={i.id}
                    onClick={() => setInk(i.id)}
                  >
                    <span className="ink-dot" style={{ background: i.swatch }} />
                  </button>
                ))}
                <span className="custom-divider" aria-hidden="true" />
                <button
                  type="button"
                  className={`dir-pill ${dir === 'v' ? 'active' : ''}`}
                  onClick={() => setDir((d) => (d === 'h' ? 'v' : 'h'))}
                  title={dir === 'v' ? t(lang, 'letterDirV') : t(lang, 'letterDirH')}
                >
                  {dir === 'v' ? <AlignVerticalJustifyStart size={13} /> : <AlignLeft size={13} />}
                  <span>{dir === 'v' ? t(lang, 'letterDirV') : t(lang, 'letterDirH')}</span>
                </button>
                <span className="custom-divider" aria-hidden="true" />
                {LETTER_SEALS.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    className={`seal-pick-btn is-${s.shape} ${seal === s.id ? 'active' : ''}`}
                    style={{ background: s.bg }}
                    onClick={() => setSeal(s.id)}
                    aria-label={s.char}
                  >
                    {s.char}
                  </button>
                ))}
              </div>
            </div>
          </section>
        </>
      )}

      {loadingLetter ? (
        <section className={`letter-envelope is-${paper}`} style={paperVars}>
          <div className="envelope-body">
            <div className="envelope-tap">{t(lang, 'loading')}</div>
          </div>
        </section>
      ) : envelopeSealed ? (
        <section
          className={`letter-envelope is-${paper} ${envelopeOpening ? 'is-opening' : ''}`}
          style={paperVars}
          onClick={handleOpenEnvelope}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && handleOpenEnvelope()}
          aria-label={t(lang, 'letterEnvelopeTap')}
        >
          <div className="envelope-flap" />
          <div className="envelope-body">
            {cleanTo && <div className="envelope-to">{t(lang, 'letterSalutation', { name: cleanTo })}</div>}
            <div className={`envelope-seal is-${sealTheme.shape}`} style={{ background: sealTheme.bg }}>
              <span>{sealTheme.char}</span>
            </div>
            <div className="envelope-meta">
              {cleanFrom && <span className="envelope-from">{cleanFrom}</span>}
              <span className="envelope-tap">{t(lang, 'letterEnvelopeTap')}</span>
            </div>
          </div>
        </section>
      ) : (
        <section className={`letter-paper is-${paper} is-${dir}`} style={paperVars} aria-label={t(lang, 'letterTitle')}>
          <div className="letter-paper-inner">
            <div className="letter-paper-head">
              <span className="letter-paper-brand">{t(lang, 'brandNative')}</span>
              <span className="letter-paper-date">{dateLabel}</span>
            </div>

            <div className={`letter-body is-${dir}`}>
              {cleanTo && (
                <div className={`letter-salutation is-${dir}`}>
                  {t(lang, 'letterSalutation', { name: cleanTo })}
                </div>
              )}
              <div className={`letter-lines is-${dir}`}>
                {totalSteps > 0 &&
                  lines.map((row, rIdx) => (
                    <div key={rIdx} className={`letter-line is-${dir}`}>
                      {row.map((tok) => {
                        if (tok.kind === 'space') {
                          return paper === 'genko'
                            ? <span key={tok.idx} className="letter-glyph-cell is-genko-space" aria-hidden="true" />
                            : <span key={tok.idx} className="letter-space" aria-hidden="true" />;
                        }
                        const started = !playing || globalTick > tok.startStep;
                        const localVisible = !playing ? tok.stepCount : Math.max(0, Math.min(tok.stepCount, globalTick - tok.startStep));
                        const isCurrent = playing && globalTick > tok.startStep && globalTick <= tok.startStep + tok.stepCount;
                        const activeStep = isCurrent ? localVisible - 1 : -1;
                        const content = tok.kind === 'glyph' ? (
                          <GlyphSvg
                            key={`${tok.idx}-${replayNonce}`}
                            strokes={tok.entry.s}
                            order={tok.entry.o}
                            viewBox="85 85 830 830"
                            strokeWidth={STROKE_WIDTH.COMPACT}
                            color={inkStyle.strokeColor}
                            activeColor={inkStyle.activeColor}
                            colorByOrder={inkStyle.colorByOrder}
                            darkMode={inkStyle.darkMode}
                            showUpcomingGhost={false}
                            visibleCount={localVisible}
                            activeStep={activeStep}
                            activeDurationSec={activeDurSec}
                          />
                        ) : tok.kind === 'latin' ? (
                          <GlyphSvg
                            key={`${tok.idx}-${replayNonce}`}
                            strokes={tok.latin.strokes}
                            order={tok.latin.order}
                            viewBox={paper === 'genko' || dir === 'v' ? tok.latin.genkoViewBox : tok.latin.viewBox}
                            strokeWidth={STROKE_WIDTH.SMALL}
                            color={inkStyle.strokeColor}
                            activeColor={inkStyle.activeColor}
                            colorByOrder={inkStyle.colorByOrder}
                            darkMode={inkStyle.darkMode}
                            showUpcomingGhost={false}
                            visibleCount={localVisible}
                            activeStep={activeStep}
                            activeDurationSec={activeDurSec}
                          />
                        ) : tok.kind === 'emoji' ? (
                          <span className={`letter-emoji ${isCurrent ? 'is-entering' : ''}`}>{tok.ch}</span>
                        ) : (
                          <span className={`letter-fallback ${tok.meta ? 'is-undrawn' : ''} ${isCurrent ? 'is-entering' : ''}`}>{tok.ch}</span>
                        );
                        const isUndrawnCatalogChar = tok.kind === 'fallback' && Boolean(tok.meta) && Boolean(onSubmitDrawing);
                        const isLatinCell = tok.kind === 'latin' && paper !== 'genko' && dir !== 'v';
                        const cls = `letter-glyph-cell ${isLatinCell ? 'is-latin' : tok.kind === 'emoji' && paper !== 'genko' ? 'is-emoji' : tok.narrow && paper !== 'genko' ? 'is-narrow' : ''} ${started ? '' : 'is-pending'} ${isUndrawnCatalogChar ? 'is-drawable-missing' : ''}`;
                        const cellStyle = isLatinCell ? { '--char-w': tok.latin.advance } : undefined;
                        if (isUndrawnCatalogChar) {
                          return (
                            <button
                              key={tok.idx}
                              type="button"
                              className={`${cls} is-clickable`}
                              title={t(lang, 'drawMissingChar', { char: tok.meta.char })}
                              onClick={() => setDrawMissingMeta(tok.meta)}
                            >
                              {content}
                            </button>
                          );
                        }
                        return tok.meta && onOpenGlyph ? (
                          <a key={tok.idx} href={charHref(tok.meta.char)} className={`${cls} is-clickable`} title={`${tok.meta.char} ${tok.meta.flags}`} onClick={(e) => { if (isPlainLeftClick(e)) { e.preventDefault(); onOpenGlyph(tok.meta); } }}>{content}</a>
                        ) : (
                          <span key={tok.idx} className={cls} style={cellStyle}>{content}</span>
                        );
                      })}
                    </div>
                  ))}
              </div>
            </div>

            <footer className="letter-footer">
              <div className="letter-attribution">
                {totalHands > 0 ? t(lang, 'letterWrittenBy', { hands: totalHands.toLocaleString(), flags: uniqueFlags }) : '\u00a0'}
              </div>
              <div className="letter-signature">
                {cleanFrom && <span>— {cleanFrom}</span>}
                <span className={`letter-seal-stamp is-${sealTheme.shape}`} style={{ background: sealTheme.bg }} aria-hidden="true">
                  {sealTheme.char}
                </span>
              </div>
            </footer>
          </div>
        </section>
      )}

      <div className="letter-toolbar">
        {!envelopeSealed && (
          <button type="button" id="letter-replay-btn" className="btn-ghost" disabled={totalSteps === 0} onClick={() => totalSteps > 0 && restartPlayback()}>
            <Play size={14} /><span>{t(lang, 'replayRun')}</span>
          </button>
        )}
        {!isReading && !envelopeSealed && (
          <button type="button" className="btn-ghost" disabled={!text.trim()} onClick={() => setEnvelopeSealed(true)}>
            <Mail size={14} /><span>{t(lang, 'letterPreviewEnvelope')}</span>
          </button>
        )}
        <button type="button" id="letter-share-btn" className={isReading ? 'btn-ghost' : 'btn-seal'} disabled={!text.trim()} onClick={handleShareLetter}>
          <Share2 size={14} /><span>{shareFeedback || t(lang, 'letterShareLink')}</span>
        </button>
        {isReading && (
          <button type="button" id="letter-create-own-btn" className="btn-primary" onClick={handleCreateOwn}>
            <PenTool size={14} /><span>{t(lang, 'letterCreateOwn')}</span>
          </button>
        )}
        {isReading && onStartDrawing && (
          <button type="button" id="letter-start-drawing-btn" className="btn-seal" onClick={onStartDrawing}>
            <PenTool size={14} /><span>{t(lang, 'startDrawing')}</span>
          </button>
        )}
      </div>

      {drawMissingMeta && onSubmitDrawing && (
        <QuickDrawGlyphModal
          lang={lang}
          glyphMeta={drawMissingMeta}
          initialRegion={selectedOriginId}
          onSelectRegion={(rid) => onSelectOrigin?.({ id: rid, backendRegion: rid })}
          onSubmitDrawing={onSubmitDrawing}
          onClose={(result) => {
            setDrawMissingMeta(null);
            if (result?.ok) restartPlayback();
          }}
        />
      )}
    </main>
  );
}
