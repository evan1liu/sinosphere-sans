import React, { useState } from 'react';
import { Coffee, Download, Menu, X } from 'lucide-react';
import { LANGUAGES, t } from '../../shared/i18n.js';
import { getStripeDonationUrl } from '../../shared/donations.js';
import { trackEvent } from '../utils/telemetry.js';
import { isPlainLeftClick, viewHref } from '../utils/urlState.js';
import LiveLogoWordmark from './LiveLogoWordmark.jsx';

const NAV_ITEMS = [
  { id: 'matrix', labelKey: 'navMatrix' },
  { id: 'letter', labelKey: 'navLetter' },
  { id: 'history', labelKey: 'navHistory' },
  { id: 'contributors', labelKey: 'navContributors' },
  { id: 'notes', labelKey: 'navNotes' },
  { id: 'donations', labelKey: 'navDonations' },
];

export default function Header({
  view,
  onNavigate,
  lang,
  onChangeLang,
  atlas = {},
  totalDrawings,
  uniqueDrawn = 0,
  totalCatalog = 0,
  onDownloadFont,
  downloadingFont = false,
}) {
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <>
      <header className="site-header">
        <div className="site-header-inner">
          <div className="header-left">
            <a
              href="/"
              className="brand-btn"
              onClick={(e) => {
                if (isPlainLeftClick(e)) {
                  e.preventDefault();
                  onNavigate('matrix');
                }
              }}
              aria-label="漢字圈共書 · Sinosphere Sans"
            >
              <LiveLogoWordmark atlas={atlas} />
            </a>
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

            {Boolean(getStripeDonationUrl()) && (
              <a
                id="header-support-btn"
                href={viewHref('donations')}
                className={`header-support-pill ${view === 'donations' ? 'active' : ''}`}
                aria-label={t(lang, 'headerSupportLabel')}
                title={t(lang, 'navDonations')}
                onClick={(e) => {
                  trackEvent('donate_click', { dim: 'header_coffee', lang });
                  if (isPlainLeftClick(e)) {
                    e.preventDefault();
                    onNavigate('donations');
                  }
                }}
              >
                <Coffee size={15} aria-hidden="true" />
                <span className="header-support-label">{t(lang, 'headerSupportLabel')}</span>
              </a>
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
                <strong className="drawer-wordmark">{t(lang, 'brandNative')}</strong>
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
                {NAV_ITEMS.filter((item) => item.id !== 'donations' || Boolean(getStripeDonationUrl())).map((item) => (
                  <a
                    key={item.id}
                    href={viewHref(item.id)}
                    className={`drawer-nav-item ${view === item.id ? 'active' : ''}`}
                    onClick={(e) => {
                      if (isPlainLeftClick(e)) {
                        e.preventDefault();
                        onNavigate(item.id);
                        setMenuOpen(false);
                      }
                    }}
                  >
                    <span>{t(lang, item.labelKey)}</span>
                  </a>
                ))}
                {onDownloadFont && (
                  <button
                    type="button"
                    id="drawer-download-font-btn"
                    className="drawer-nav-item"
                    disabled={downloadingFont}
                    onClick={() => {
                      setMenuOpen(false);
                      onDownloadFont();
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                      <Download size={15} />
                      <span>{downloadingFont ? t(lang, 'buildingFont') : t(lang, 'downloadFont')}</span>
                    </span>
                  </button>
                )}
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
