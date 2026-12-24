import React from 'react';
import { CATALOG_BY_CHAR } from '../../shared/catalog.js';
import GlyphSvg from './GlyphSvg.jsx';

const LOGO_CHARS = ['漢', '字', '圈', '共', '書'];

export default function LiveLogoWordmark({ atlas = {} }) {
  return (
    <span className="brand-logo-badge" id="brand-logo-badge" aria-label="漢字圈共書">
      {LOGO_CHARS.map((ch) => {
        const meta = CATALOG_BY_CHAR[ch];
        const entry = meta ? atlas[meta.id] : null;
        return (
          <span key={ch} className="brand-logo-cell" aria-hidden="true">
            {entry?.s?.length > 0 ? (
              <GlyphSvg
                strokes={entry.s}
                order={entry.o}
                viewBox="85 85 830 830"
                strokeWidth={58}
                color="#faf9f5"
              />
            ) : (
              <span className="brand-logo-fallback">{ch}</span>
            )}
          </span>
        );
      })}
    </span>
  );
}
