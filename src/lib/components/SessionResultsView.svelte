<script lang="ts">
  import { goto } from '$app/navigation';
  import { STROKE_WIDTH } from '$lib/domain/strokePath';
  import { getStripeDonationUrl } from '$lib/domain/donations';
  import { extractSegmentedGlyphStrokes, type PhraseAnalysis } from '$lib/domain/phraseAnalysis';
  import { buildThumbnailSvg } from '$lib/utils/phraseLabSvg';
  import { ORIGIN_BY_ID } from '$lib/constants';
  import { t, type Dict } from '$lib/i18n';
  import { buildReplayUrl } from '$lib/utils/replayCodec';
  import { renderSessionCardBlob } from '$lib/utils/sessionCardPng';
  import { trackEvent } from '$lib/utils/telemetry';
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
    analysis: PhraseAnalysis;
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

  let replaying = $state(true);
  let playTick = $state(1);
  let replayNonce = $state(0);
  let sharingImage = $state(false);

  const stripeUrl = getStripeDonationUrl();
  const currentOrigin = $derived(ORIGIN_BY_ID[originId] || ORIGIN_BY_ID.other);
  const currentOriginLabel = $derived(t(dict, `region_${currentOrigin.id}`));
  const cleanNickname = $derived(nickname.trim());
  const totalCharCount = $derived(
    items.length + phraseItems.reduce((sum, p) => sum + p.charCount, 0)
  );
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

  const primaryPhraseLabHref = $derived.by(() => {
    const first = phraseItems[0];
    if (first) {
      const qs = new URLSearchParams({
        region: first.region === 'other' ? 'jp' : first.region,
        phrase: first.phrase,
        dir: first.dir,
        tab: 'lab',
      });
      return `/phrases?${qs.toString()}`;
    }
    return `/phrases?region=${encodeURIComponent(originId === 'other' ? 'jp' : originId)}`;
  });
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
        {t(dict, 'savingProgress', { saved: savedCount, total: totalCharCount })}
      </span>
    {:else if phase === 'results' && saveState === 'done' && failedCount === 0 && savedCount > 0}
      <span style="font-size:12px;color:#1f4f2b;font-weight:500;">
        {cleanNickname
          ? t(dict, 'addedCountAs', { saved: savedCount, total: totalCharCount, name: cleanNickname })
          : t(dict, 'addedCount', { saved: savedCount, total: totalCharCount })}
      </span>
    {:else if phase === 'results' && saveState === 'done' && failedCount > 0}
      <span style="display:inline-flex;align-items:center;gap:8px;font-size:12px;color:var(--seal);font-weight:500;">
        <span>{t(dict, 'savedPartial', { saved: savedCount, total: totalCharCount })}</span>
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

  {#if phraseItems.length > 0}
    <div class="results-phrase-list">
      {#each phraseItems as p, pIdx (`${p.id}-${pIdx}-${replayNonce}`)}
        {const thumb = $derived(buildThumbnailSvg(p.strokes, p.dir === 'v' ? 120 : 340, p.dir === 'v' ? 120 : 88))}
        {const visibleCount = $derived(replaying ? Math.min(thumb.paths.length, playTick) : thumb.paths.length)}
        {const labHref = $derived(`/phrases?region=${encodeURIComponent(p.region === 'other' ? 'jp' : p.region)}&phrase=${encodeURIComponent(p.phrase)}&dir=${p.dir}&tab=lab`)}
        <div class="results-phrase-card">
          <div class="results-phrase-head">
            <div class="results-phrase-title">
              <span class="phrase-flags" aria-hidden="true">{p.flags}</span>
              <span class="results-phrase-text">{p.phrase}</span>
              <span class="phrase-dir-pill">{p.dir === 'v' ? '↓' : '→'} {p.dir === 'v' ? t(dict, 'phraseDirV') : t(dict, 'phraseDirH')}</span>
            </div>
            <div class="results-phrase-badges">
              <span class="results-phrase-chars">{t(dict, 'phraseCharCountBadge', { n: p.charCount })}</span>
              <span class="results-phrase-kern">{p.analysis.kerningPct > 0 ? '+' : ''}{p.analysis.kerningPct}%</span>
            </div>
          </div>
          <svg class="results-phrase-svg is-{p.dir}" viewBox={thumb.viewBox} role="img" aria-label={p.phrase}>
            {#each thumb.paths.slice(0, visibleCount) as d, sIdx (sIdx)}
              {const ratio = $derived(thumb.paths.length > 1 ? sIdx / (thumb.paths.length - 1) : 0)}
              {const strokeCol = $derived(`rgb(${Math.round(22 + 162 * ratio)}, ${Math.round(22 + 33 * ratio)}, ${Math.round(20 + 24 * ratio)})`)}
              <path {d} fill="none" stroke={strokeCol} stroke-width={thumb.strokeWidth} stroke-linecap="round" stroke-linejoin="round" />
            {/each}
          </svg>
          {#if p.analysis.ocrSubsequences?.length}
            <div class="results-phrase-segs">
              {#each p.analysis.clusters as c (c.index)}
                <span class="results-phrase-seg-chip">{c.char} <span>{Math.round(c.relScale * 100)}%</span></span>
              {/each}
              {#each p.analysis.ocrSubsequences.filter((s) => s.charCount < p.charCount).slice(0, 3) as sub (`${sub.charStart}-${sub.charEnd}`)}
                <span class="results-phrase-seg-chip is-sub">{sub.text}</span>
              {/each}
            </div>
          {/if}
          <div class="results-phrase-foot">
            <a
              href={labHref}
              class="results-phrase-lab-link"
              onclick={(e) => {
                if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
                  e.preventDefault();
                  onClose();
                  void goto(labHref);
                }
              }}
            >
              <span>{t(dict, 'phraseOpenLab')}</span>
              <Icon name="arrow-right" size={13} />
            </a>
          </div>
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
      {#if phraseItems.length === 0}
        <div style="display:flex;justify-content:center;">
          <a
            href={primaryPhraseLabHref}
            class="btn-ghost"
            style="font-size:12.5px;padding:6px 13px;border-radius:999px;"
            onclick={(e) => {
              if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
                e.preventDefault();
                onClose();
                void goto(primaryPhraseLabHref);
              }
            }}
          >
            <span>{t(dict, 'phraseWriteCta')}</span><Icon name="arrow-right" size={13} />
          </a>
        </div>
      {/if}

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
