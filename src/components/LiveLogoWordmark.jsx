import React, { useEffect, useMemo, useRef, useState } from 'react';
import { buildLetterTimeline } from '../utils/letterShare.js';
import GlyphSvg from './GlyphSvg.jsx';

const LOGO_TEXT = '漢字圈共書';

export default function LiveLogoWordmark({ atlas = {}, replayNonce = 0 }) {
  const { lines, steps, totalSteps } = useMemo(
    () => buildLetterTimeline(LOGO_TEXT, atlas),
    [atlas]
  );
  const row = lines[0] || [];
  const loadedCount = useMemo(
    () => row.filter((tok) => tok.kind === 'glyph').length,
    [row]
  );

  const [tick, setTick] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [runId, setRunId] = useState(0);
  const prevLoadedRef = useRef(0);

  useEffect(() => {
    if (loadedCount === 0 || totalSteps === 0) return;
    if (loadedCount > prevLoadedRef.current) {
      prevLoadedRef.current = loadedCount;
      setTick(1);
      setPlaying(true);
      setRunId((n) => n + 1);
    }
  }, [loadedCount, totalSteps]);

  useEffect(() => {
    if (replayNonce === 0 || totalSteps === 0) return;
    setTick(1);
    setPlaying(true);
    setRunId((n) => n + 1);
  }, [replayNonce, totalSteps]);

  useEffect(() => {
    if (!playing || totalSteps === 0) return undefined;
    const cur = steps[Math.min(Math.max(tick - 1, 0), totalSteps - 1)];
    if (!cur) return undefined;
    if (tick >= totalSteps) {
      const done = setTimeout(() => setPlaying(false), cur.drawMs + 60);
      return () => clearTimeout(done);
    }
    const timer = setTimeout(() => setTick((g) => Math.min(totalSteps, g + 1)), cur.drawMs + cur.gapMs);
    return () => clearTimeout(timer);
  }, [playing, tick, totalSteps, steps, runId]);

  const curStep = steps[Math.min(Math.max(tick - 1, 0), Math.max(0, totalSteps - 1))];
  const activeDurSec = curStep ? Math.max(0.1, Math.round(curStep.drawMs) / 1000) : 0.24;

  return (
    <span className="live-logo" id="live-logo-wordmark" aria-label={LOGO_TEXT}>
      {row.map((tok) => {
        const started = loadedCount === 0 || !playing || tick > tok.startStep;
        const visible = !playing ? tok.stepCount : Math.max(0, Math.min(tok.stepCount, tick - tok.startStep));
        const isCurrent = playing && tick > tok.startStep && tick <= tok.startStep + tok.stepCount;
        return (
          <span key={tok.idx} className={`live-logo-cell ${started ? '' : 'is-pending'}`} aria-hidden="true">
            {tok.kind === 'glyph' ? (
              <GlyphSvg
                key={`${tok.idx}-${runId}`}
                strokes={tok.entry.s}
                order={tok.entry.o}
                viewBox="85 85 830 830"
                strokeWidth={54}
                color="#161614"
                activeColor="#b8372c"
                showUpcomingGhost={false}
                visibleCount={visible}
                activeStep={isCurrent ? visible - 1 : -1}
                activeDurationSec={activeDurSec}
              />
            ) : (
              <span className="live-logo-fallback">{tok.ch}</span>
            )}
          </span>
        );
      })}
    </span>
  );
}
