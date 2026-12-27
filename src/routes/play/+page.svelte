<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { goto } from '$app/navigation';
  import type { PageData } from './$types';
  import { getAppState } from '$lib/state/appState.svelte';
  import { canGoBackInApp } from '$lib/utils/navigation';
  import { decodeReplayPayloadBasic } from '$lib/utils/replayCodec';
  import type { GlyphMeta, ReplayPayload } from '$lib/types';
  import BackButton from '$lib/components/BackButton.svelte';
  import DrawingSessionModal from '$lib/components/DrawingSessionModal.svelte';
  import SeoHead from '$lib/components/SeoHead.svelte';

  let { data }: { data: PageData } = $props();
  const appState = getAppState();

  // Replay handed over in memory (contributors / legacy `/#replay=` links) or decoded from `#replay=` / `?replay=`.
  let replay = $state.raw<ReplayPayload | null>(untrack(() => appState.sharedReplay));
  let sessionKey = $state(0);

  async function hydrateReplayMeta(parsed: ReplayPayload): Promise<void> {
    const ids = parsed.items.map((it) => it.glyphId).join(',');
    if (!ids) return;
    try {
      const res = (await fetch(`/api/glyph-meta?ids=${encodeURIComponent(ids)}`).then((r) => r.json())) as {
        byId?: Record<string, GlyphMeta>;
      };
      if (res?.byId && replay === parsed) {
        replay = { ...parsed, items: parsed.items.map((it) => ({ ...it, meta: res.byId?.[it.glyphId] || it.meta })) };
      }
    } catch { /* keep basic meta */ }
  }

  onMount(() => {
    appState.sharedReplay = null;
    if (replay) return;
    const hash = window.location.hash;
    const param = new URLSearchParams(window.location.search).get('replay');
    const raw = hash.startsWith('#replay=') ? hash : param ? `replay=${param}` : '';
    const parsed = raw ? decodeReplayPayloadBasic(raw) : null;
    if (!parsed) return;
    replay = parsed;
    sessionKey += 1;
    void hydrateReplayMeta(parsed);
  });

  function handleClose(): void {
    if (canGoBackInApp()) window.history.back();
    else void goto('/');
  }
</script>

<SeoHead seo={data.seo} />

<main class="page-container play-page">
  <h1 class="sr-only">{data.seo.title}</h1>
  <BackButton fallbackHref="/" />

  {#key `${data.script ?? ''}|${sessionKey}`}
    <DrawingSessionModal
      mode="page"
      dict={appState.dict}
      initialReplay={replay}
      initialScript={data.script}
      onClose={handleClose}
    />
  {/key}
</main>

<style>
  .play-page {
    display: flex;
    flex-direction: column;
    gap: 4px;
    flex: 1;
  }
  .play-page :global(.page-back-btn) {
    align-self: flex-start;
  }
</style>
