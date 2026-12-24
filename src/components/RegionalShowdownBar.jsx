import React from 'react';
import { REGION_OPTIONS } from '../../shared/catalog.js';
import { t } from '../../shared/i18n.js';
import '../regionalShowdown.css';

const REGION_FLAGS = Object.fromEntries(REGION_OPTIONS.map((r) => [r.id, r.flags]));

export default function RegionalShowdownBar({
  lang = 'en',
  regionalShowdown = null,
  selectedRegion = null,
  onSelectRegion,
}) {
  const regions = Array.isArray(regionalShowdown?.regions) ? regionalShowdown.regions : [];
  const activeRegion = !selectedRegion || selectedRegion === 'all' ? null : selectedRegion;

  if (regions.length < 2) return null;

  const handleSelect = (regionId) => {
    if (typeof onSelectRegion === 'function') {
      onSelectRegion(regionId);
    }
  };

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
    </div>
  );
}
