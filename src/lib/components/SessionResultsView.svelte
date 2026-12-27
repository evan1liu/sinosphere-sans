<script lang="ts">
  import { goto } from '$app/navigation';
  import { STROKE_WIDTH } from '$lib/domain/strokePath';
  import { getStripeDonationUrl } from '$lib/domain/donations';
  import { extractSegmentedGlyphStrokes, type PhraseAnalysis } from '$lib/domain/phraseAnalysis';
  import { buildThumbnailSvg } from '$lib/utils/phraseInk';
  import { ORIGIN_BY_ID } from '$lib/constants';
  import { t, type Dict } from '$lib/i18n';
  import { buildReplayUrl } from '$lib/utils/replayCodec';
  import { renderSessionCardBlob } from '$lib/utils/sessionCardPng';
  import { trackEvent } from '$lib/utils/telemetry';
  import { getAppState, isInspectableChar } from '$lib/state/appState.svelte';
  import { formatCount } from '$lib/utils/formatNumber';
  import type { GlyphMeta, LangCode, RegionId, ReplayItem, Stroke } from '$lib/types';
  import GlyphSvg from './GlyphSvg.svelte';
  import Icon from './Icon.svelte';

  export interface SessionPhraseResult {
    id: string;
    phrase: string;
    flags: string;
    region: RegionId;
    dir: 'h' | 'v';
    charCount: number;
    strokes: Stroke[];
    analysis?: PhraseAnalysis | null;
  }

  interface Props {
    lang: LangCode;
    dict: Dict;
    phase: 'results' | 'replay';
    originId: RegionId;
    nickname: string;
    items: ReplayItem[];
    phraseItems?: SessionPhraseResult[];
    saveState: 'idle' | 'saving' | 'done';
    savedCount: number;
    failedCount: number;
    onSyncNickname: () => string;
    onRetryFailed: () => void;
    onStartAnother: () => void;
    onDrawOwn: () => void;
    onClose: () => void;
  }

  let {
    lang,
    dict,
    phase,
    originId,
    nickname,
    items,
    phraseItems = [],
    saveState,
    savedCount,
    failedCount,
    onSyncNickname,
    onRetryFailed,
    onStartAnother,
    onDrawOwn,
    onClose,
  }: Props = $props();

  const appState = getAppState();
  let replaying = $state(true);
  let playTick = $state(1);
  let replayNonce = $state(0);
  let sharingImage = $state(false);

  const stripeUrl = getStripeDonationUrl();
  const currentOrigin = $derived(ORIGIN_BY_ID[originId] || ORIGIN_BY_ID.other);
  const currentOriginLabel = $derived(t(dict, `region_${currentOrigin.id}`));
  const cleanNickname = $derived(nickname.trim());
  const inspectLabel = $derived(t(dict, 'playInspectChar') !== 'playInspectChar' ? t(dict, 'playInspectChar') : 'Inspect character');
  const myFontLabel = $derived(t(dict, 'myFontMakeCta') !== 'myFontMakeCta' ? t(dict, 'myFontMakeCta') : 'Generate my font');

  function inspectItem(item: ReplayItem): void {
    const ch = item.meta?.char;
    if (ch) appState.openCharModal(ch, item.glyphId, { meta: item.meta ?? null });
  }
  const totalCharCount = $derived(items.length + phraseItems.length);
  const maxStrokeCount = $derived(
    Math.max(
      1,
      ...items.map((it) => (it.strokes ? it.strokes.length : 1)),
      ...phraseItems.map((p) => (p.strokes ? p.strokes.length : 1))
    )
  );

  $effect(() => {
    void replayNonce;
    if (!replaying) return;
    if (playTick >= maxStrokeCount) {
      const done = setTimeout(() => (replaying = false), 460);
      return () => clearTimeout(done);
    }
    const timer = setTimeout(() => {
      playTick = Math.min(maxStrokeCount, playTick + 1);
    }, 460);
    return () => clearTimeout(timer);
  });

  function handleReplayStrokes(): void {
    playTick = 1;
    replaying = true;
    replayNonce += 1;
  }

  function buildShareCardItems(): ReplayItem[] {
    const all: ReplayItem[] = [...items];
    for (const p of phraseItems) {
      if (!p.analysis) continue;
      const segs = extractSegmentedGlyphStrokes(p.strokes, p.analysis);
      for (const seg of segs) {
        const cp = seg.char.codePointAt(0);
        const glyphId = cp ? `U+${cp.toString(16).toUpperCase().padStart(4, '0')}` : `P-${seg.index}`;
        all.push({
          glyphId,
          strokes: seg.strokes,
          rawStrokes: seg.rawStrokes,
          isCrossRegion: p.region !== originId && originId !== 'other',
          meta: { id: glyphId, char: seg.char, flags: p.flags } as GlyphMeta,
        });
      }
    }
    return all.slice(0, 10);
  }

  async function handleShareImage(): Promise<void> {
    const shareItems = buildShareCardItems();
    if (sharingImage || shareItems.length === 0) return;
    const validName = onSyncNickname();
    sharingImage = true;
    trackEvent('share_click', { dim: 'results_card', lang });
    try {
      const blob = await renderSessionCardBlob({ originId, nickname: validName, items: shareItems, dict });
      if (!blob) return;
      const file = new File([blob], 'sinosphere-sans-10-hands.png', { type: 'image/png' });
      const shareUrl = buildReplayUrl({ originId, nickname: validName, items: shareItems });
      fetch('/api/metrics/event', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{"event":"replay_share"}',
      }).catch(() => {});

      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({
          title: `${validName ? t(dict, 'whoseTenHands', { name: validName }) : t(dict, 'myTenHands')} · ${t(dict, 'brand')}`,
          url: shareUrl,
          files: [file],
        });
        trackEvent('share_success', { dim: 'results_card', lang });
      } else {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'sinosphere-sans-10-hands.png';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
        trackEvent('share_success', { dim: 'results_card', lang });
      }
    } catch {
      // User dismissed share sheet
    } finally {
      sharingImage = false;
    }
  }

  const headingTitle = $derived(
    phase === 'replay'
      ? cleanNickname
        ? t(dict, 'whoseTenHands', { name: cleanNickname })
        : t(dict, 'tenHandsReplay')
      : cleanNickname
        ? t(dict, 'whoseTenHands', { name: cleanNickname })
        : t(dict, 'myTenHands')
  );
</script>

<div class="modal-header">
  <div style="display:flex;align-items:center;gap:8px;flex:1;min-width:0;overflow:hidden;">
    <strong style="font-size:15px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;">
      {headingTitle}
    </strong>
    <span style="font-size:12.5px;color:var(--ink-soft);white-space:nowrap;flex-shrink:0;">
      {currentOrigin.flag} {currentOriginLabel}
    </span>
  </div>
  <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
    <button type="button" id="replay-strokes-btn" class="btn-ghost" style="padding:5px 10px;font-size:12.5px;" onclick={handleReplayStrokes}>
      <Icon name="play" size={13} /><span>{t(dict, 'replayRun')}</span>
    </button>
    <button type="button" class="menu-trigger" onclick={onClose} aria-label={t(dict, 'close')}>
      <Icon name="x" size={20} />
    </button>
  </div>
</div>

<div class="modal-body results-modal-body">
  <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;">
    <span style="font-size:12.5px;color:var(--ink-soft);">{t(dict, 'replaySubtitle')}</span>
    {#if phase === 'results' && saveState === 'saving'}
      <span style="font-size:12px;color:var(--ink-muted);font-weight:500;">
        {t(dict, 'savingProgress', { saved: formatCount(savedCount), total: formatCount(totalCharCount) })}
      </span>
    {:else if phase === 'results' && saveState === 'done' && failedCount === 0 && savedCount > 0}
      <span style="font-size:12px;color:var(--ok-ink);font-weight:500;">
        {cleanNickname
          ? t(dict, 'addedCountAs', { saved: formatCount(savedCount), total: formatCount(totalCharCount), name: cleanNickname })
          : t(dict, 'addedCount', { saved: formatCount(savedCount), total: formatCount(totalCharCount) })}
      </span>
    {:else if phase === 'results' && saveState === 'done' && failedCount > 0}
      <span style="display:inline-flex;align-items:center;gap:8px;font-size:12px;color:var(--seal);font-weight:500;">
        <span>{t(dict, 'savedPartial', { saved: formatCount(savedCount), total: formatCount(totalCharCount) })}</span>
        <button type="button" class="btn-ghost" style="padding:2px 8px;font-size:11.5px;border-radius:999px;" onclick={onRetryFailed}>
          {t(dict, 'retry')}
        </button>
      </span>
    {/if}
  </div>

  <div class="results-ten-grid">
    {#each items as item, idx (`${item.glyphId}-${idx}-${replayNonce}`)}
      {const sCount = $derived(item.strokes.length)}
      {const visibleCount = $derived(replaying ? Math.min(sCount, playTick) : sCount)}
      {const activeStep = $derived(replaying && playTick <= sCount ? playTick - 1 : -1)}
      <div
        class="results-card-cell results-card-inspectable {item.isCrossRegion ? 'is-cross' : ''}"
        role="button"
        tabindex="0"
        title={inspectLabel}
        aria-label={`${inspectLabel}: ${item.meta?.char || ''}`}
        onclick={() => inspectItem(item)}
        onkeydown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            inspectItem(item);
          }
        }}
      >
        <div class="cell-flags-top"><span class="cell-flags">{item.meta?.flags || ''}</span></div>
        <div class="results-glyph-box">
          <GlyphSvg strokes={item.strokes} glyphId={item.glyphId} strokeWidth={STROKE_WIDTH.COMPACT} autoFit colorByOrder darkMode={appState.isDark} {visibleCount} {activeStep} />
        </div>
        <div class="results-card-footer">
          <span class="results-ref-char">{item.meta?.char || ''}</span>
          <span class="results-ref-strokes">{formatCount(sCount)}</span>
        </div>
      </div>
    {/each}
  </div>

  {#if phraseItems.length > 0}
    <div class="results-phrase-list">
      {#each phraseItems as p, pIdx (`${p.id}-${pIdx}-${replayNonce}`)}
        {const thumb = $derived(buildThumbnailSvg(p.strokes, p.dir === 'v' ? 120 : 340, p.dir === 'v' ? 120 : 88))}
        {const visibleCount = $derived(replaying ? Math.min(thumb.paths.length, playTick) : thumb.paths.length)}
        <div class="results-phrase-card">
          <div class="results-phrase-head">
            <div class="results-phrase-title">
              <span class="results-phrase-text">{#each Array.from(p.phrase) as ch, chIdx (`${chIdx}-${ch}`)}{#if isInspectableChar(ch)}<button type="button" class="results-phrase-char-btn" title={inspectLabel} onclick={() => appState.openCharModal(ch)}>{ch}</button>{:else}{ch}{/if}{/each}</span>
            </div>
            <span class="results-ref-strokes">{formatCount(p.strokes.length)}</span>
          </div>
          <svg class="results-phrase-svg is-{p.dir}" viewBox={thumb.viewBox} role="img" aria-label={p.phrase}>
            {#each thumb.paths.slice(0, visibleCount) as d, sIdx (sIdx)}
              {const ratio = $derived(thumb.paths.length > 1 ? sIdx / (thumb.paths.length - 1) : 0)}
              {const strokeCol = $derived(
                appState.isDark
                  ? `rgb(${Math.round(241 - 2 * ratio)}, ${Math.round(236 - 130 * ratio)}, ${Math.round(226 - 133 * ratio)})`
                  : `rgb(${Math.round(22 + 162 * ratio)}, ${Math.round(22 + 33 * ratio)}, ${Math.round(20 + 24 * ratio)})`
              )}
              <path {d} fill="none" stroke={strokeCol} stroke-width={thumb.strokeWidth} stroke-linecap="round" stroke-linejoin="round" />
            {/each}
          </svg>
        </div>
      {/each}
    </div>
  {/if}

  {#if phase === 'results'}
    <div style="display:flex;flex-direction:column;gap:10px;">
      <div class="post-round-actions">
        <button type="button" class="btn-primary post-round-action-btn" id="share-image-card-btn" disabled={sharingImage} onclick={handleShareImage}>
          <Icon name="share-2" size={15} />
          <span>{sharingImage ? t(dict, 'creatingCard') : t(dict, 'shareImageCard')}</span>
        </button>
        <button type="button" class="btn-ghost post-round-action-btn" id="start-another-ten-btn" onclick={onStartAnother}>
          <Icon name="rotate-ccw" size={15} />
          <span>{t(dict, 'startAnotherTen')}</span>
        </button>
      </div>

      <a href="/my-font" class="ex-link-secondary results-my-font-link" id="post-round-my-font-btn">
        <Icon name="download" size={13} /><span>{myFontLabel}</span><span aria-hidden="true">→</span>
      </a>

      {#if stripeUrl}
        <div class="post-round-donation" id="post-round-donation-bar">
          <div class="post-round-donation-row">
            <span class="post-round-donation-note">{t(dict, 'postRoundDonationNote')}</span>
            <a
              id="post-round-donation-btn"
              class="post-round-donation-btn"
              href="/donations"
              onclick={(e) => {
                trackEvent('donate_click', { dim: 'post_round', lang });
                if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
                  e.preventDefault();
                  onClose();
                  void goto('/donations');
                }
              }}
            >
              <Icon name="coffee" size={13} /><span>{t(dict, 'postRoundDonationCta')}</span><Icon name="arrow-right" size={12} />
            </a>
          </div>
        </div>
      {/if}
    </div>
  {:else}
    <div style="display:flex;justify-content:center;padding-top:4px;">
      <button type="button" class="btn-start-drawing" onclick={onDrawOwn}>
        <span>{t(dict, 'drawYourOwnTen')}</span>
        <Icon name="arrow-right" size={17} />
      </button>
    </div>
  {/if}
</div>

<style>
  .results-card-inspectable {
    cursor: pointer;
    transition: border-color 0.14s ease, background 0.14s ease;
  }
  .results-card-inspectable:hover {
    border-color: var(--ink-muted);
  }
  .results-card-inspectable:focus-visible,
  .results-phrase-char-btn:focus-visible,
  .results-my-font-link:focus-visible {
    outline: 2px solid var(--seal);
    outline-offset: 2px;
  }
  .results-phrase-char-btn {
    font: inherit;
    color: inherit;
    letter-spacing: inherit;
    line-height: inherit;
    background: none;
    border: 0;
    padding: 0;
    margin: 0;
    border-radius: 4px;
    cursor: pointer;
    transition: color 0.14s ease, background 0.14s ease;
  }
  .results-phrase-char-btn:hover {
    color: var(--seal);
    background: var(--paper-deep);
  }
  .results-my-font-link {
    align-self: center;
    padding: 7px 14px;
    font-size: 13px;
  }
</style>
