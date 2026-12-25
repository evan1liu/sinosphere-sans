import React, { useMemo } from 'react';
import { ArrowLeft, ArrowUpRight, Coffee, Download, PenTool } from 'lucide-react';
import { t } from '../../shared/i18n.js';
import { getStripeDonationUrl, isInAppBrowser } from '../../shared/donations.js';
import { trackEvent } from '../utils/telemetry.js';

export default function DonationsView({ lang = 'en', stats = {}, onBack, onStartDrawing, onDownloadFont, downloadingFont = false }) {
  const stripeUrl = getStripeDonationUrl();
  const inAppWebView = useMemo(() => isInAppBrowser(), []);
  const facts = ['donationsFactInfra', 'donationsFactFree'];
  const totalDrawings = Number(stats.totalDrawings || 0);
  const totalContributors = Number(stats.totalContributors || 0);

  return (
    <main className="page-container">
      <button type="button" className="page-back-btn" onClick={onBack}>
        <ArrowLeft size={15} /><span>{t(lang, 'back')}</span>
      </button>
      <div className="donations-shell">
        <header className="donations-header">
          <h1 className="donations-title">{t(lang, 'navDonations')}</h1>
          <p className="donations-lead">{t(lang, 'donationsLead')}</p>
          <p className="donations-creator-row">
            {t(lang, 'donationsCreatorPrefix')}{' '}
            <a href="https://x.com/evan123liu" target="_blank" rel="noopener noreferrer" className="donations-creator-link">@evan123liu</a>
          </p>
        </header>
        {totalDrawings > 0 && (
          <div className="donations-metrics">
            <span className="donations-metric"><strong>{totalDrawings.toLocaleString()}</strong> {t(lang, 'drawings')}</span>
            {totalContributors > 0 && (
              <span className="donations-metric">
                {t(lang, 'peopleUnit', { n: '__N__' }).split('__N__').map((part, i) => (
                  <React.Fragment key={i}>{i === 1 && <strong>{totalContributors.toLocaleString()}</strong>}{part}</React.Fragment>
                ))}
              </span>
            )}
          </div>
        )}
        <section className="lab-panel donations-card">
          <ul className="donations-facts">
            {facts.map((k) => <li key={k}>{t(lang, k)}</li>)}
          </ul>
          <div className="donations-actions">
            {stripeUrl ? (
              <a id="donations-stripe-cta" className="btn-primary donations-primary-btn" href={stripeUrl} target="_blank" rel="noopener noreferrer" onClick={() => trackEvent('donate_click', { dim: 'donations_page', lang })}>
                <Coffee size={15} /><span>{t(lang, 'donateViaStripe')}</span><ArrowUpRight size={15} />
              </a>
            ) : (
              <button id="donations-stripe-cta" type="button" className="btn-primary donations-primary-btn" disabled title={t(lang, 'donationsPendingStripe')}>
                <Coffee size={15} /><span>{t(lang, 'donateViaStripe')}</span>
              </button>
            )}
            <a className="btn-ghost" href="https://github.com/evan1liu/sinosphere-sans" target="_blank" rel="noreferrer" style={{ textDecoration: 'none' }}>
              <span>{t(lang, 'viewOnGitHub')}</span><ArrowUpRight size={14} />
            </a>
          </div>
          {stripeUrl && inAppWebView && <p className="webview-checkout-hint" id="donations-webview-hint">{t(lang, 'webviewCheckoutHint')}</p>}
          {!stripeUrl && <p className="donations-pending-note">{t(lang, 'donationsPendingStripe')}</p>}
        </section>
        <div className="donations-actions">
          <button type="button" className="btn-ghost" onClick={onStartDrawing}><PenTool size={14} /><span>{t(lang, 'startDrawing')}</span></button>
          {onDownloadFont && (
            <button type="button" className="btn-ghost" disabled={downloadingFont} onClick={onDownloadFont}>
              <Download size={14} /><span>{downloadingFont ? t(lang, 'buildingFont') : t(lang, 'downloadFont')}</span>
            </button>
          )}
        </div>
      </div>
    </main>
  );
}
