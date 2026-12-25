import React, { memo } from 'react';
import { Play } from 'lucide-react';
import { CATALOG_BY_ID, REGION_OPTIONS } from '../../shared/catalog.js';
import { t } from '../../shared/i18n.js';
import { STROKE_WIDTH } from '../../shared/strokePath.js';
import { ORIGIN_BY_ID } from '../utils/shareSession.js';
import { charHref, isPlainLeftClick } from '../utils/urlState.js';
import GlyphSvg from './GlyphSvg.jsx';

export const REGION_FLAG_MAP = {
  ...Object.fromEntries(REGION_OPTIONS.map((r) => [r.id, r.flags])),
  tw_hk: '🇹🇼',
};

export function formatRelativeTime(iso, lang, nowMs) {
  const ts = Date.parse(iso || '');
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 10) return t(lang, 'justNow');
  if (diffSec < 60) return t(lang, 'secondsAgo', { n: diffSec });
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return t(lang, 'minutesAgo', { n: diffMin });
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return t(lang, 'hoursAgo', { n: diffHr });
  return t(lang, 'daysAgo', { n: Math.floor(diffHr / 24) });
}

const RunGlyphStrip = memo(function RunGlyphStrip({ runId, items, onOpenGlyph }) {
  return (
    <div className="run-glyphs-strip">
      {items.map((item, idx) => {
        const meta = CATALOG_BY_ID[item.glyphId];
        const hasStrokes = Array.isArray(item.strokes) && item.strokes.length > 0;
        return meta ? (
          <a
            key={`${runId}-${item.id || idx}`}
            href={charHref(meta.char)}
            className="run-glyph-tile"
            title={meta.flags ? `${item.char} ${meta.flags}` : item.char}
            onClick={(e) => { if (isPlainLeftClick(e)) { e.preventDefault(); onOpenGlyph(meta); } }}
          >
            <div className="run-glyph-box">
              {hasStrokes ? (
                <GlyphSvg strokes={item.strokes} strokeWidth={STROKE_WIDTH.SMALL} colorByOrder />
              ) : (
                <span style={{ fontFamily: 'var(--font-cjk)', fontSize: '26px', color: 'var(--ink)' }}>
                  {item.char}
                </span>
              )}
            </div>
            <span className="run-glyph-char">{item.char}</span>
          </a>
        ) : (
          <div key={`${runId}-${item.id || idx}`} className="run-glyph-tile" title={item.char}>
            <div className="run-glyph-box">
              {hasStrokes ? (
                <GlyphSvg strokes={item.strokes} strokeWidth={STROKE_WIDTH.SMALL} colorByOrder />
              ) : (
                <span style={{ fontFamily: 'var(--font-cjk)', fontSize: '26px', color: 'var(--ink)' }}>
                  {item.char}
                </span>
              )}
            </div>
            <span className="run-glyph-char">{item.char}</span>
          </div>
        );
      })}
    </div>
  );
});

const RunCard = memo(function RunCard({ run, lang, nowMs, onOpenGlyph, onReplayRun, onOpenOwner }) {
  const regionKey = ORIGIN_BY_ID[run.region] ? run.region : 'other';
  const hasReplayable = run.items.some((it) => it.strokes && it.strokes.length > 0);
  const charLabel =
    run.charCount === 1
      ? t(lang, 'charWrittenSingular')
      : t(lang, 'charsWritten', { n: run.charCount });
  const label = run.contributorName || t(lang, `region_${regionKey}`);

  return (
    <article className="run-card">
      <div className="run-card-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flex: '1 1 auto', minWidth: 0, maxWidth: '100%', flexWrap: 'wrap' }}>
          {onOpenOwner && run.ownerId ? (
            <a
              href={`/contributors?contributor=${encodeURIComponent(run.ownerId)}`}
              className="run-owner-btn"
              onClick={(e) => {
                if (isPlainLeftClick(e)) {
                  e.preventDefault();
                  onOpenOwner({ id: run.ownerId, displayName: run.contributorName || '', region: regionKey });
                }
              }}
            >
              <span style={{ fontSize: '16px', lineHeight: 1, flexShrink: 0 }}>{REGION_FLAG_MAP[run.region] || '🌐'}</span>
              <span style={{ fontWeight: 600, fontSize: '13.5px', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>
            </a>
          ) : (
            <>
              <span style={{ fontSize: '16px', lineHeight: 1, flexShrink: 0 }}>{REGION_FLAG_MAP[run.region] || '🌐'}</span>
              <span style={{ fontWeight: 600, fontSize: '13.5px', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>
            </>
          )}
          <span className="run-meta-dot">·</span>
          <span style={{ fontFamily: 'var(--font-mono)', fontSize: '12px', color: 'var(--ink-soft)' }}>
            {charLabel}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
          <span style={{ fontFamily: 'var(--font-mono)', fontSize: '12px', color: 'var(--ink-muted)' }}>
            {formatRelativeTime(run.endedAt, lang, nowMs)}
          </span>
          {hasReplayable && (
            <button
              type="button"
              className="btn-ghost"
              style={{ padding: '4px 9px', fontSize: '12px' }}
              onClick={() => onReplayRun(run)}
            >
              <Play size={12} />
              <span>{t(lang, 'replayRun')}</span>
            </button>
          )}
        </div>
      </div>

      <RunGlyphStrip runId={run.id} items={run.items} onOpenGlyph={onOpenGlyph} />
    </article>
  );
});

export default RunCard;
