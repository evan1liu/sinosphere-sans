import React, { useMemo } from 'react';
import { strokeLength } from '../../shared/averaging.js';
import { pointsToSmoothPath, STROKE_WIDTH } from '../../shared/strokePath.js';

/** Interpolate ink from deep sumi (#161614) to cinnabar (#b8372c), or ivory to amber on dark paper. */
export function orderStepColor(stepIdx, total, darkMode = false) {
  if (total <= 1) return darkMode ? '#efe5d0' : '#161614';
  const t = stepIdx / (total - 1);
  if (darkMode) {
    const r = Math.round(239 + (227 - 239) * t);
    const g = Math.round(229 + (154 - 229) * t);
    const b = Math.round(208 + (84 - 208) * t);
    return `rgb(${r}, ${g}, ${b})`;
  }
  const r = Math.round(22 + (184 - 22) * t);
  const g = Math.round(22 + (55 - 22) * t);
  const b = Math.round(20 + (44 - 20) * t);
  return `rgb(${r}, ${g}, ${b})`;
}

export default function GlyphSvg({
  strokes = [],
  order = null,
  size = '100%',
  viewBox = '0 0 1000 1000',
  strokeWidth = STROKE_WIDTH.STANDARD,
  color = '#161614',
  activeColor = '#b8372c',
  colorByOrder = false,
  darkMode = false,
  showUpcomingGhost = true,
  showNumbers = false,
  visibleCount = null,
  activeStep = -1,
  activeDurationSec = 0.45,
  animateWave = false,
  waveOffsetSec = 0,
  showGrid = 'none',
  ghostChar = '',
  className = '',
}) {
  const orderedStrokes = useMemo(() => {
    if (!strokes || strokes.length === 0) return [];
    const seq =
      Array.isArray(order) && order.length === strokes.length
        ? order
        : strokes.map((_, i) => i);
    let cumMs = 0;
    return seq
      .map((canonicalIdx, stepIdx) => {
        const pts = strokes[canonicalIdx];
        if (!pts || pts.length === 0) return null;
        const rawLen = strokeLength(pts);
        const durMs = Math.round(Math.max(155, Math.min(460, 140 + (rawLen / 1000) * 340)));
        const delayMs = cumMs;
        cumMs += durMs + 95;
        return {
          canonicalIdx,
          stepIdx,
          pts,
          d: pointsToSmoothPath(pts),
          len: Math.max(20, Math.round(rawLen + 20)),
          durSec: durMs / 1000,
          delaySec: delayMs / 1000,
        };
      })
      .filter(Boolean);
  }, [strokes, order]);

  const maxVisible = visibleCount === null ? orderedStrokes.length : visibleCount;

  return (
    <svg
      viewBox={viewBox}
      width={size}
      height={size}
      className={className}
      aria-hidden="true"
      style={{ display: 'block', overflow: 'visible' }}
    >
      {showGrid !== 'none' && (
        <g stroke="#d7d1c4" strokeWidth="4" fill="none">
          <rect x="20" y="20" width="960" height="960" stroke="#c8c0b1" strokeWidth="6" />
          <line x1="500" y1="20" x2="500" y2="980" strokeDasharray="16 14" />
          <line x1="20" y1="500" x2="980" y2="500" strokeDasharray="16 14" />
          {showGrid === 'mi' && (
            <>
              <line x1="20" y1="20" x2="980" y2="980" strokeDasharray="12 16" stroke="#e2dcd0" />
              <line x1="980" y1="20" x2="20" y2="980" strokeDasharray="12 16" stroke="#e2dcd0" />
            </>
          )}
        </g>
      )}

      {ghostChar && (
        <text x="500" y="515" className="canvas-ghost-char">
          {ghostChar}
        </text>
      )}

      {orderedStrokes.map((s) => {
        if (s.stepIdx >= maxVisible) {
          if (!showUpcomingGhost) return null;
          // Show very faint upcoming stroke skeleton during step-by-step playback
          return (
            <path
              key={`ghost-${s.canonicalIdx}`}
              d={s.d}
              fill="none"
              stroke="#ddd7cb"
              strokeWidth={strokeWidth * 0.72}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          );
        }

        const isActive = activeStep === s.stepIdx;
        const strokeColor = isActive
          ? activeColor
          : colorByOrder
          ? orderStepColor(s.stepIdx, orderedStrokes.length, darkMode)
          : color;

        const animStyle = animateWave
          ? {
              '--dash-len': s.len,
              '--dash-dur': `${s.durSec.toFixed(2)}s`,
              '--dash-delay': `${(waveOffsetSec + s.delaySec).toFixed(2)}s`,
            }
          : isActive
          ? {
              '--dash-len': s.len,
              '--dash-dur': `${activeDurationSec}s`,
              '--dash-delay': '0s',
            }
          : undefined;

        return (
          <g key={`stroke-${s.canonicalIdx}-${isActive ? 'act' : 'st'}`}>
            <path
              d={s.d}
              fill="none"
              stroke={strokeColor}
              strokeWidth={isActive ? strokeWidth * 1.18 : strokeWidth}
              strokeLinecap="round"
              strokeLinejoin="round"
              className={animateWave || isActive ? 'animated-stroke-path' : undefined}
              style={animStyle}
            />
            {showNumbers && s.pts[0] && (
              <g transform={`translate(${s.pts[0][0]}, ${s.pts[0][1]})`}>
                <circle
                  r={isActive ? 34 : 26}
                  fill={isActive ? '#b8372c' : '#ffffff'}
                  stroke={isActive ? '#b8372c' : strokeColor}
                  strokeWidth="6"
                />
                <text
                  x="0"
                  y="2"
                  textAnchor="middle"
                  dominantBaseline="central"
                  fill={isActive ? '#ffffff' : strokeColor}
                  fontSize={isActive ? '34' : '28'}
                  fontWeight="700"
                  fontFamily="JetBrains Mono, monospace"
                >
                  {s.stepIdx + 1}
                </text>
              </g>
            )}
          </g>
        );
      })}
    </svg>
  );
}
