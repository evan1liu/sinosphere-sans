import React, { useState } from 'react';
import { Menu, X } from 'lucide-react';
import { LANGUAGES, t } from '../../shared/i18n.js';

const NAV_ITEMS = [
  { id: 'matrix', labelKey: 'navMatrix' },
  { id: 'letter', labelKey: 'navLetter' },
  { id: 'history', labelKey: 'navHistory' },
  { id: 'contributors', labelKey: 'navContributors' },
  { id: 'notes', labelKey: 'navNotes' },
];

export default function Header({
  view,
  onNavigate,
  lang,
  onChangeLang,
  totalDrawings,
  uniqueDrawn = 0,
  totalCatalog = 0,
}) {
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <>
      <header className="site-header">
        <div className="site-header-inner">
          <div className="header-left">
            <button
              type="button"
              className="brand-btn"
              onClick={() => onNavigate('matrix')}
              aria-label="Sinosphere Sans Home"
            >
              <span className="seal-mark" aria-hidden="true">共</span>
              <span className="brand-title">{t(lang, 'brand')}</span>
            </button>
          </div>

          <div className="header-right">
            {view === 'matrix' && totalCatalog > 0 ? (
              <div className="counter-pill" id="homepage-char-progress" aria-live="polite">
                <span className="counter-num">{uniqueDrawn.toLocaleString()}</span>
                <span> / {totalCatalog.toLocaleString()}</span>
              </div>
            ) : (
              <div className="counter-pill" aria-live="polite">
                <span className="counter-num">{(totalDrawings || 0).toLocaleString()}</span>{' '}
                <span>{t(lang, 'drawings')}</span>
              </div>
            )}

            <button
              type="button"
              className="menu-trigger"
              id="header-menu-btn"
              aria-label={t(lang, 'menu')}
              onClick={() => setMenuOpen(true)}
            >
              <Menu size={20} />
            </button>
          </div>
        </div>
      </header>

      {menuOpen && (
        <div
          className="drawer-backdrop"
          onClick={() => setMenuOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label="Navigation menu"
        >
          <div className="drawer-panel" onClick={(e) => e.stopPropagation()}>
            <div>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span className="seal-mark">共</span>
                  <strong>{t(lang, 'brand')}</strong>
                </div>
                <button
                  type="button"
                  className="menu-trigger"
                  onClick={() => setMenuOpen(false)}
                  aria-label={t(lang, 'close')}
                >
                  <X size={18} />
                </button>
              </div>

              <nav className="drawer-nav">
                {NAV_ITEMS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={`drawer-nav-item ${view === item.id ? 'active' : ''}`}
                    onClick={() => {
                      onNavigate(item.id);
                      setMenuOpen(false);
                    }}
                  >
                    <span>{t(lang, item.labelKey)}</span>
                  </button>
                ))}
              </nav>

              <div
                style={{
                  marginTop: '24px',
                  paddingTop: '16px',
                  borderTop: '1px solid var(--hairline)',
                }}
              >
                <div
                  style={{
                    fontSize: '11px',
                    textTransform: 'uppercase',
                    letterSpacing: '0.06em',
                    color: 'var(--ink-muted)',
                  }}
                >
                  {t(lang, 'languageLabel')}
                </div>
                <div className="lang-row">
                  {LANGUAGES.map((l) => (
                    <button
                      key={l.code}
                      type="button"
                      className={`lang-chip ${lang === l.code ? 'active' : ''}`}
                      onClick={() => onChangeLang(l.code)}
                    >
                      {l.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div
              style={{
                marginTop: '24px',
                paddingTop: '16px',
                borderTop: '1px solid var(--hairline)',
              }}
            >
              <div style={{ fontSize: '11px', color: 'var(--ink-muted)', lineHeight: 1.5 }}>
                {t(lang, 'footerRegions')}
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
