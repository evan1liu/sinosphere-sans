import React, { useMemo } from 'react';
import { strokeLength } from '../../shared/averaging.js';

function pointsToPath(pts) {
  if (!pts || pts.length === 0) return '';
  if (pts.length === 1) {
    const [x, y] = pts[0];
    return `M ${x} ${y} L ${x + 1} ${y + 1}`;
  }
  let d = `M ${pts[0][0]} ${pts[0][1]}`;
  for (let i = 1; i < pts.length; i++) {
    d += ` L ${pts[i][0]} ${pts[i][1]}`;
  }
  return d;
}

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
  strokeWidth = 34,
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
    return seq
      .map((canonicalIdx, stepIdx) => {
        const pts = strokes[canonicalIdx];
        if (!pts || pts.length === 0) return null;
        return {
          canonicalIdx,
          stepIdx,
          pts,
          d: pointsToPath(pts),
          len: Math.max(20, Math.round(strokeLength(pts) + 20)),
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
              '--dash-dur': `${Math.max(0.28, Math.min(0.65, s.len / 1100))}s`,
              '--dash-delay': `${(waveOffsetSec + s.stepIdx * 0.16).toFixed(2)}s`,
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
