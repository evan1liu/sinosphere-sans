import React, { useMemo } from 'react';
import { REGION_OPTIONS } from '../../shared/catalog.js';
import { t } from '../../shared/i18n.js';
import { pickComparisonPair } from '../../shared/regionalShowdown.js';
import '../regionalShowdown.css';

const REGION_FLAGS = Object.fromEntries(REGION_OPTIONS.map((r) => [r.id, r.flags]));

function formatCompactOrder(order) {
  if (!Array.isArray(order) || order.length === 0) return '';
  return order.map((n) => n + 1).join('→');
}

export default function RegionalShowdownBar({
  lang = 'en',
  regionalShowdown = null,
  selectedRegion = null,
  onSelectRegion,
}) {
  const regions = Array.isArray(regionalShowdown?.regions) ? regionalShowdown.regions : [];
  const activeRegion = !selectedRegion || selectedRegion === 'all' ? null : selectedRegion;

  const comparisonPair = useMemo(
    () => pickComparisonPair(regionalShowdown, activeRegion),
    [regionalShowdown, activeRegion]
  );

  if (regions.length < 2) return null;

  const handleSelect = (regionId) => {
    if (typeof onSelectRegion === 'function') {
      onSelectRegion(regionId);
    }
  };

  const showStrokeCountDiff =
    comparisonPair && comparisonPair[0].strokeCount !== comparisonPair[1].strokeCount;

  return (
    <div className="rs-bar" id="regional-showdown-bar">
      <div
        className="rs-pill-strip"
        role="group"
        aria-label={t(lang, 'regionsToggle')}
      >
        <button
          type="button"
          className={activeRegion === null ? 'rs-pill rs-pill-all is-active' : 'rs-pill rs-pill-all'}
          aria-pressed={activeRegion === null}
          onClick={() => handleSelect(null)}
        >
          {t(lang, 'allGroups')}
        </button>

        {regions.map((entry) => {
          const isActive = activeRegion === entry.region;
          const flag = REGION_FLAGS[entry.region] || '🌐';
          const regionLabel = t(lang, `region_${entry.region}`);
          return (
            <button
              key={entry.region}
              type="button"
              className={isActive ? 'rs-pill is-active' : 'rs-pill'}
              aria-pressed={isActive}
              aria-label={`${regionLabel} (${entry.drawingCount})`}
              title={`${regionLabel} (${entry.drawingCount})`}
              onClick={() => handleSelect(entry.region)}
            >
              <span className="rs-pill-flag" aria-hidden="true">
                {flag}
              </span>
              <span className="rs-pill-count">{entry.drawingCount}</span>
            </button>
          );
        })}
      </div>

      {comparisonPair && (
        <div className="rs-callout" id="regional-showdown-callout">
          {comparisonPair.map((entry, idx) => {
            const flag = REGION_FLAGS[entry.region] || '🌐';
            const isActive = activeRegion === entry.region;
            const summary = showStrokeCountDiff
              ? t(lang, 'strokesUnit', { n: entry.strokeCount })
              : formatCompactOrder(entry.consensusOrder);
            const regionLabel = t(lang, `region_${entry.region}`);

            return (
              <React.Fragment key={entry.region}>
                {idx > 0 && (
                  <span className="rs-callout-vs" aria-hidden="true">
                    vs
                  </span>
                )}
                <button
                  type="button"
                  className={isActive ? 'rs-callout-side is-active' : 'rs-callout-side'}
                  aria-pressed={isActive}
                  aria-label={`${regionLabel} ${summary}`}
                  onClick={() => handleSelect(entry.region)}
                >
                  <span className="rs-callout-flag" aria-hidden="true">
                    {flag}
                  </span>
                  <span className="rs-callout-seq">{summary}</span>
                </button>
              </React.Fragment>
            );
          })}
        </div>
      )}
    </div>
  );
}
