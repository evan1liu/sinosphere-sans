import { goto } from '$app/navigation';
import { decodeReplayPayloadBasic } from '$lib/utils/replayCodec';
import type { HistoricalScriptId } from '$lib/domain/catalogRanges';
import type { GlyphMeta, GroupId, ReplayPayload } from '$lib/types';

export function buildHomeQueryUrl(tab: GroupId, q: string, script: HistoricalScriptId = 'all'): string {
  const sp = new URLSearchParams();
  if (tab === 'historical') {
    sp.set('group', 'historical');
    if (script && script !== 'all') sp.set('script', script);
  } else if (tab && tab !== 'all') {
    sp.set('tab', tab);
  }
  if (q.trim()) sp.set('q', q.trim());
  const qs = sp.toString();
  return qs ? `/?${qs}` : '/';
}

export function handleLegacyHomeHashes(onReplay: (payload: ReplayPayload) => void): boolean {
  if (typeof window === 'undefined') return false;
  const h = window.location.hash;
  const sp = new URLSearchParams(window.location.search);
  if (h === '#letter' || h.startsWith('#letter=')) {
    void goto(`/letter${h}`, { replaceState: true });
    return true;
  }
  if (h === '#history') {
    void goto('/history', { replaceState: true });
    return true;
  }
  if (h === '#contributors') {
    const cid = sp.get('contributor');
    void goto(cid ? `/contributors/${encodeURIComponent(cid)}` : '/contributors', { replaceState: true });
    return true;
  }
  if (h === '#about') {
    void goto('/about', { replaceState: true });
    return true;
  }
  if (h === '#donations') {
    void goto('/donations', { replaceState: true });
    return true;
  }
  if (h.startsWith('#replay=')) {
    const parsed = decodeReplayPayloadBasic(h);
    if (parsed) {
      const ids = parsed.items.map((it) => it.glyphId).join(',');
      fetch(`/api/glyph-meta?ids=${encodeURIComponent(ids)}`)
        .then((r) => r.json())
        .then((metaRes: { byId?: Record<string, GlyphMeta> }) => {
          if (metaRes?.byId) {
            parsed.items = parsed.items.map((it) => ({ ...it, meta: metaRes.byId?.[it.glyphId] || it.meta }));
          }
          onReplay(parsed);
        })
        .catch(() => onReplay(parsed));
    }
  }
  return false;
}
