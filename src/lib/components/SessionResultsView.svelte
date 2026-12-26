<script lang="ts">
  import { goto } from '$app/navigation';
  import { STROKE_WIDTH } from '$lib/domain/strokePath';
  import { getStripeDonationUrl } from '$lib/domain/donations';
  import { ORIGIN_BY_ID } from '$lib/constants';
  import { t, type Dict } from '$lib/i18n';
  import { buildReplayUrl } from '$lib/utils/replayCodec';
  import { renderSessionCardBlob } from '$lib/utils/sessionCardPng';
  import { trackEvent } from '$lib/utils/telemetry';
  import type { LangCode, RegionId, ReplayItem } from '$lib/types';
  import GlyphSvg from './GlyphSvg.svelte';
  import Icon from './Icon.svelte';

  interface Props {
    lang: LangCode;
    dict: Dict;
    phase: 'results' | 'replay';
    originId: RegionId;
    nickname: string;
    items: ReplayItem[];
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
    lang, dict, phase, originId, nickname, items, saveState, savedCount, failedCount,
    onSyncNickname, onRetryFailed, onStartAnother, onDrawOwn, onClose,
  }: Props = $props();

  let replaying = $state(true);
  let playTick = $state(1);
  let replayNonce = $state(0);
  let sharingImage = $state(false);

  const stripeUrl = getStripeDonationUrl();
  const currentOrigin = $derived(ORIGIN_BY_ID[originId] || ORIGIN_BY_ID.other);
  const currentOriginLabel = $derived(t(dict, `region_${currentOrigin.id}`));
  const cleanNickname = $derived(nickname.trim());
  const maxStrokeCount = $derived(Math.max(1, ...items.map((it) => (it.strokes ? it.strokes.length : 1))));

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

  async function handleShareImage(): Promise<void> {
    if (sharingImage || items.length === 0) return;
    const validName = onSyncNickname();
    sharingImage = true;
    trackEvent('share_click', { dim: 'results_card', lang });
    try {
      const blob = await renderSessionCardBlob({ originId, nickname: validName, items, dict });
      if (!blob) return;
      const file = new File([blob], 'sinosphere-sans-10-hands.png', { type: 'image/png' });
      const shareUrl = buildReplayUrl({ originId, nickname: validName, items });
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
        {t(dict, 'savingProgress', { saved: savedCount, total: items.length })}
      </span>
    {:else if phase === 'results' && saveState === 'done' && failedCount === 0 && savedCount > 0}
      <span style="font-size:12px;color:#1f4f2b;font-weight:500;">
        {cleanNickname
          ? t(dict, 'addedCountAs', { saved: savedCount, total: items.length, name: cleanNickname })
          : t(dict, 'addedCount', { saved: savedCount, total: items.length })}
      </span>
    {:else if phase === 'results' && saveState === 'done' && failedCount > 0}
      <span style="display:inline-flex;align-items:center;gap:8px;font-size:12px;color:var(--seal);font-weight:500;">
        <span>{t(dict, 'savedPartial', { saved: savedCount, total: items.length })}</span>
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
      <div class="results-card-cell {item.isCrossRegion ? 'is-cross' : ''}">
        <div class="cell-flags-top"><span class="cell-flags">{item.meta?.flags || ''}</span></div>
        <div class="results-glyph-box">
          <GlyphSvg strokes={item.strokes} glyphId={item.glyphId} strokeWidth={STROKE_WIDTH.COMPACT} autoFit colorByOrder {visibleCount} {activeStep} />
        </div>
        <div class="results-card-footer">
          <span class="results-ref-char">{item.meta?.char || ''}</span>
          <span class="results-ref-strokes">{sCount}</span>
        </div>
      </div>
    {/each}
  </div>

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
      <div style="display:flex;justify-content:center;">
        <a
          href={`/phrases?region=${encodeURIComponent(originId === 'other' ? 'jp' : originId)}`}
          class="btn-ghost"
          style="font-size:12.5px;padding:6px 13px;border-radius:999px;"
          onclick={(e) => {
            if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
              e.preventDefault();
              onClose();
              void goto(`/phrases?region=${encodeURIComponent(originId === 'other' ? 'jp' : originId)}`);
            }
          }}
        >
          <span>{t(dict, 'phraseWriteCta')}</span><Icon name="arrow-right" size={13} />
        </a>
      </div>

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
