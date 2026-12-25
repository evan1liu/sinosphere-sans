import { getContext, setContext, untrack } from 'svelte';
import type { AtlasEntry, LangCode, RegionId, ReplayPayload, SiteStats } from '$lib/types';
import type { Dict } from '$lib/i18n';
import { loadStoredNickname } from '$lib/utils/identity';
import { downloadCommunityFont, fetchFontManifest, type FontManifestSummary } from '$lib/utils/fontDownload';
import { trackEvent } from '$lib/utils/telemetry';

const APP_STATE_KEY = Symbol('sinosphere_app_state');

export interface InitialAppData {
  lang: LangCode;
  dict: Dict;
  stats: SiteStats;
  logoAtlas: Record<string, AtlasEntry>;
}

type DrawingSavedListener = (glyphId: string, atlasEntry: AtlasEntry) => void;

export class AppState {
  lang = $state<LangCode>('en');
  dict = $state<Dict>({});
  stats = $state<SiteStats>({ totalDrawings: 0, totalContributors: 0, uniqueDrawn: 0, onlineNow: 0 });
  logoAtlas = $state<Record<string, AtlasEntry>>({});
  contributorName = $state<string>('');
  selectedOriginId = $state<RegionId | null>(null);
  downloadingFont = $state<boolean>(false);
  fontDownloadToast = $state<boolean>(false);
  fontManifest = $state<FontManifestSummary | null>(null);
  sessionOpen = $state<boolean>(false);
  sharedReplay = $state<ReplayPayload | null>(null);
  drawingNonce = $state<number>(0);

  private drawingListeners = new Set<DrawingSavedListener>();
  private fontToastTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(initial?: InitialAppData) {
    if (initial) this.hydrateFromServer(initial);
  }

  hydrateFromServer(data: InitialAppData): void {
    untrack(() => {
      this.lang = data.lang;
      this.dict = data.dict;
      this.mergeStats(data.stats);
      this.logoAtlas = { ...this.logoAtlas, ...data.logoAtlas };
      if (typeof window !== 'undefined' && !this.contributorName) {
        this.contributorName = loadStoredNickname();
      }
    });
  }

  mergeStats(next: Partial<SiteStats> | null | undefined): void {
    if (!next) return;
    const prev = this.stats;
    const mergedRegionContributors = next.regionContributors
      ? { ...(prev.regionContributors || {}), ...next.regionContributors }
      : prev.regionContributors;
    if (mergedRegionContributors && prev.regionContributors && next.regionContributors) {
      for (const k of Object.keys(mergedRegionContributors)) {
        mergedRegionContributors[k] = Math.max(prev.regionContributors[k] || 0, next.regionContributors[k] || 0);
      }
    }
    const mergedRegionDrawings = next.regionDrawings
      ? { ...(prev.regionDrawings || {}), ...next.regionDrawings }
      : prev.regionDrawings;
    if (mergedRegionDrawings && prev.regionDrawings && next.regionDrawings) {
      for (const k of Object.keys(mergedRegionDrawings)) {
        mergedRegionDrawings[k] = Math.max(prev.regionDrawings[k] || 0, next.regionDrawings[k] || 0);
      }
    }
    this.stats = {
      ...prev,
      ...next,
      totalDrawings: Math.max(prev.totalDrawings || 0, next.totalDrawings ?? 0),
      totalContributors: Math.max(prev.totalContributors || 0, next.totalContributors ?? 0),
      uniqueDrawn: Math.max(prev.uniqueDrawn || 0, next.uniqueDrawn ?? 0),
      ...(mergedRegionContributors ? { regionContributors: mergedRegionContributors } : {}),
      ...(mergedRegionDrawings ? { regionDrawings: mergedRegionDrawings } : {}),
    };
  }

  mergeLogoAtlas(entries: Record<string, AtlasEntry> | null | undefined): void {
    if (!entries) return;
    this.logoAtlas = { ...this.logoAtlas, ...entries };
  }

  onDrawingSaved(listener: DrawingSavedListener): () => void {
    this.drawingListeners.add(listener);
    return () => {
      this.drawingListeners.delete(listener);
    };
  }

  notifyDrawingSaved(glyphId: string, atlasEntry: AtlasEntry): void {
    this.mergeLogoAtlas({ [glyphId]: atlasEntry });
    this.drawingNonce += 1;
    for (const fn of this.drawingListeners) {
      try { fn(glyphId, atlasEntry); } catch { /* ignore */ }
    }
  }

  openSession(source = 'cta'): void {
    this.sharedReplay = null;
    this.sessionOpen = true;
    trackEvent('start_drawing', { dim: source, lang: this.lang });
  }

  openReplay(payload: ReplayPayload): void {
    this.sharedReplay = payload;
    this.sessionOpen = false;
  }

  closeSession(): void {
    this.sessionOpen = false;
    if (this.sharedReplay) {
      this.sharedReplay = null;
      if (typeof window !== 'undefined' && window.location.hash.startsWith('#replay=')) {
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
      }
    }
  }

  async changeLang(nextLang: LangCode): Promise<void> {
    if (nextLang === this.lang) return;
    try { window.localStorage.setItem('sinosphere_lang', nextLang); } catch { /* ignore */ }
    try {
      const res = (await fetch(`/api/i18n?lang=${encodeURIComponent(nextLang)}`).then((r) => r.json())) as {
        ok?: boolean; lang?: LangCode; dict?: Dict;
      };
      if (res?.ok && res.dict && res.lang) {
        this.lang = res.lang;
        this.dict = res.dict;
        if (typeof document !== 'undefined') document.documentElement.lang = res.lang;
        trackEvent('lang_change', { dim: res.lang, lang: res.lang });
      }
    } catch { /* non-blocking */ }
  }

  notifyFontDownload(source = 'drawer'): void {
    this.fontDownloadToast = true;
    trackEvent('font_download_start', { dim: source, lang: this.lang });
    if (this.fontToastTimer) clearTimeout(this.fontToastTimer);
    if (typeof window !== 'undefined') {
      this.fontToastTimer = setTimeout(() => {
        this.fontDownloadToast = false;
        this.fontToastTimer = null;
      }, 12000);
    }
    if (!this.fontManifest) {
      void fetchFontManifest().then((m) => {
        if (m) this.fontManifest = m;
      });
    }
  }

  dismissFontToast(): void {
    this.fontDownloadToast = false;
    if (this.fontToastTimer) {
      clearTimeout(this.fontToastTimer);
      this.fontToastTimer = null;
    }
  }

  async triggerDownloadFont(source = 'drawer'): Promise<void> {
    if (this.downloadingFont) return;
    this.downloadingFont = true;
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    trackEvent('font_download_start', { dim: source, lang: this.lang });
    try {
      if (await downloadCommunityFont()) {
        this.fontDownloadToast = true;
        const ms = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0);
        trackEvent('font_download_done', { dim: source, val: ms, lang: this.lang });
      }
    } catch (err) {
      console.error('Font export error:', err);
    } finally {
      this.downloadingFont = false;
    }
  }
}

export function setAppState(state: AppState): AppState {
  setContext(APP_STATE_KEY, state);
  return state;
}

export function getAppState(): AppState {
  return getContext<AppState>(APP_STATE_KEY);
}
