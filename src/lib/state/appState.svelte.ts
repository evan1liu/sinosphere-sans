import { getContext, setContext, untrack } from 'svelte';
import type { AtlasEntry, LangCode, RegionId, ReplayPayload, SiteStats } from '$lib/types';
import type { HistoricalScriptId } from '$lib/domain/catalogRanges';
import type { Dict } from '$lib/i18n';
import { loadStoredNickname } from '$lib/utils/identity';
import { applyResolvedThemeToDom, getSystemPrefersDark, loadStoredThemeMode, parseThemeMode, resolveTheme, saveStoredThemeMode, THEME_STORAGE_KEY, type ThemeMode } from '$lib/utils/theme';
import { downloadCommunityFont, fetchFontManifest, type FontManifestSummary } from '$lib/utils/fontDownload';
import { trackEvent } from '$lib/utils/telemetry';
import { mergeAtlasEntry, mergeAtlasMap, mergeStatsSnapshot } from './statsMerge';

export { mergeAtlasEntry, mergeAtlasMap, mergeStatsSnapshot };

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
  stats = $state<SiteStats>({ totalDrawings: 0, totalContributors: 0, uniqueDrawn: 0, coreDrawn: 0, extDrawn: 0, onlineNow: 0 });
  logoAtlas = $state<Record<string, AtlasEntry>>({});
  contributorName = $state<string>('');
  selectedOriginId = $state<RegionId | null>(null);
  downloadingFont = $state<boolean>(false);
  fontDownloadToast = $state<boolean>(false);
  fontManifest = $state<FontManifestSummary | null>(null);
  sessionOpen = $state<boolean>(false);
  sessionScript = $state<HistoricalScriptId | null>(null);
  sharedReplay = $state<ReplayPayload | null>(null);
  drawingNonce = $state<number>(0);
  themeMode = $state<ThemeMode>('system');
  systemPrefersDark = $state<boolean>(false);
  isDark = $derived(resolveTheme(this.themeMode, this.systemPrefersDark) === 'dark');

  private drawingListeners = new Set<DrawingSavedListener>();
  private fontToastTimer: ReturnType<typeof setTimeout> | null = null;
  private clientChosenLang: LangCode | null = null;

  constructor(initial?: InitialAppData) {
    if (initial) this.hydrateFromServer(initial);
  }

  hydrateFromServer(data: InitialAppData): void {
    untrack(() => {
      if (!this.clientChosenLang || data.lang === this.clientChosenLang) {
        this.lang = data.lang;
        this.dict = data.dict;
      }
      this.mergeStats(data.stats);
      this.logoAtlas = mergeAtlasMap(this.logoAtlas, data.logoAtlas);
      if (typeof window !== 'undefined' && !this.contributorName) {
        this.contributorName = loadStoredNickname();
      }
    });
  }

  mergeStats(next: Partial<SiteStats> | null | undefined): void {
    if (!next) return;
    this.stats = mergeStatsSnapshot(this.stats, next);
  }

  mergeLogoAtlas(entries: Record<string, AtlasEntry> | null | undefined): void {
    if (!entries) return;
    this.logoAtlas = mergeAtlasMap(this.logoAtlas, entries);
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

  openSession(source = 'cta', script: HistoricalScriptId | null = null): void {
    this.sharedReplay = null;
    this.sessionScript = script;
    this.sessionOpen = true;
    trackEvent('start_drawing', { dim: script ? `${source}:${script}` : source, lang: this.lang });
  }

  openReplay(payload: ReplayPayload): void {
    this.sharedReplay = payload;
    this.sessionScript = null;
    this.sessionOpen = false;
  }

  closeSession(): void {
    this.sessionOpen = false;
    this.sessionScript = null;
    if (this.sharedReplay) {
      this.sharedReplay = null;
      if (typeof window !== 'undefined' && window.location.hash.startsWith('#replay=')) {
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
      }
    }
  }

  initTheme(): () => void {
    if (typeof window === 'undefined') return () => {};
    this.themeMode = loadStoredThemeMode();
    this.systemPrefersDark = getSystemPrefersDark();
    applyResolvedThemeToDom(resolveTheme(this.themeMode, this.systemPrefersDark));
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)') ?? null;
    const onMedia = (e: MediaQueryListEvent) => { this.systemPrefersDark = e.matches; if (this.themeMode === 'system') applyResolvedThemeToDom(resolveTheme('system', e.matches)); };
    const onStorage = (e: StorageEvent) => { if (e.key === THEME_STORAGE_KEY) { this.themeMode = parseThemeMode(e.newValue); applyResolvedThemeToDom(resolveTheme(this.themeMode, this.systemPrefersDark)); } };
    mq?.addEventListener?.('change', onMedia);
    window.addEventListener('storage', onStorage);
    return () => { mq?.removeEventListener?.('change', onMedia); window.removeEventListener('storage', onStorage); };
  }
  setThemeMode(next: ThemeMode): void { this.themeMode = parseThemeMode(next); saveStoredThemeMode(this.themeMode); applyResolvedThemeToDom(resolveTheme(this.themeMode, this.systemPrefersDark)); }

  async changeLang(nextLang: LangCode): Promise<void> {
    if (nextLang === this.lang && this.clientChosenLang === nextLang) return;
    this.clientChosenLang = nextLang;
    try { window.localStorage.setItem('sinosphere_lang', nextLang); } catch { /* ignore */ }
    try {
      if (typeof document !== 'undefined') {
        const secure = typeof window !== 'undefined' && window.location.protocol === 'https:' ? '; Secure' : '';
        document.cookie = `ss_lang=${encodeURIComponent(nextLang)}; Path=/; Max-Age=34560000; SameSite=Lax${secure}`;
        document.documentElement.lang = nextLang;
      }
    } catch { /* ignore */ }
    try {
      const res = (await fetch(`/api/i18n?lang=${encodeURIComponent(nextLang)}`, {
        cache: 'no-store',
        credentials: 'same-origin',
      }).then((r) => r.json())) as {
        ok?: boolean; lang?: LangCode; dict?: Dict;
      };
      if (res?.ok && res.dict && res.lang && this.clientChosenLang === nextLang) {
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
