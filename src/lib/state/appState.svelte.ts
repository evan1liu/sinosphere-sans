import { getContext, setContext, untrack } from 'svelte';
import type { AtlasEntry, GlyphDetail, GlyphMeta, LangCode, RegionalReading, RegionId, ReplayPayload, SiteStats } from '$lib/types';
import { isIntricateHistoricalGlyph, type HistoricalScriptId } from '$lib/domain/catalogRanges';
import { REGION_FLAG_MAP } from '$lib/constants';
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

/** Universal floating character window state (opened from home, game, results, letters — ZERO URL change). */
export interface ActiveCharModal {
  char: string;
  glyphId: string;
  meta: GlyphMeta | null;
  atlasEntry: AtlasEntry | null;
  region: string | null;
}

/** Optional SSR-preloaded detail for the floating window (legacy `/?char=` shared links). */
export interface CharModalSeed {
  glyphId: string;
  detail: GlyphDetail | null;
  readings: RegionalReading[];
  related: GlyphMeta[];
}

/** `U+XXXX` glyph id for the first code point of `char` ('' when empty). */
export function charToModalGlyphId(char: string): string {
  const cp = String(char || '').codePointAt(0);
  return cp === undefined ? '' : `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;
}

/** True for a Sinosphere letter worth inspecting (Han, kana, Hangul, Bopomofo, historical scripts) — not ASCII/punctuation. */
export function isInspectableChar(ch: string): boolean {
  const cp = String(ch || '').codePointAt(0) ?? 0;
  return cp >= 0x2e80 && /\p{L}/u.test(ch);
}

const USAGE_REGION_IDS = new Set<string>(['cn', 'jp', 'kr', 'tw', 'hk']);
// Phonetic scripts that belong to exactly one country (kana → JP, Hangul → KR, Bopomofo → TW).
const SINGLE_COUNTRY_SCRIPTS: ReadonlyArray<readonly [RegExp, RegionId]> = [
  [/[\u3040-\u30FF\u31F0-\u31FF\uFF66-\uFF9F\u{1B000}-\u{1B16F}]/u, 'jp'],
  [/[\u1100-\u11FF\u3130-\u318F\uA960-\uA97F\uAC00-\uD7FF]/u, 'kr'],
  [/[\u3100-\u312F\u31A0-\u31BF]/u, 'tw'],
];

const REGIONAL_FLAGS = ['🇨🇳', '🇯🇵', '🇰🇷', '🇹🇼', '🇭🇰'] as const;
const LANG_TO_FLAG: Partial<Record<LangCode, string>> = {
  'zh-CN': '🇨🇳',
  ja: '🇯🇵',
  ko: '🇰🇷',
  'zh-TW': '🇹🇼',
  'zh-HK': '🇭🇰',
};

function hasRegionalFlag(flags: string | null | undefined): boolean {
  if (!flags) return false;
  return REGIONAL_FLAGS.some((f) => flags.includes(f));
}

/**
 * Picks the reading for the player's own country ONLY if the character is actually used there:
 * script must belong to that country, the glyph's usage groups (when regional) must include it,
 * and an official regional reading must exist. Returns the reading narrowed to that single
 * country flag so speech picks the right regional voice (e.g. zh-TW vs zh-CN), else null.
 */
export function pickOwnRegionReading(
  glyph: Pick<GlyphMeta, 'char'> & Partial<Pick<GlyphMeta, 'groups'>> | null | undefined,
  readings: RegionalReading[] | null | undefined,
  originId: RegionId | string | null | undefined
): RegionalReading | null {
  if (!glyph?.char || !originId || originId === 'other' || !readings?.length) return null;
  const flag = REGION_FLAG_MAP[originId];
  if (!flag || !USAGE_REGION_IDS.has(originId)) return null;
  for (const [re, only] of SINGLE_COUNTRY_SCRIPTS) {
    if (re.test(glyph.char) && only !== originId) return null;
  }
  const usage = (glyph.groups || []).filter((g) => USAGE_REGION_IDS.has(g));
  if (usage.length > 0 && !usage.includes(originId)) return null;
  const hit = readings.find((r) => typeof r?.flags === 'string' && r.flags.includes(flag));
  return hit ? { ...hit, flags: flag } : null;
}

/**
 * Picks the best pronunciation target for an in-game `/play` single-character step [R566]:
 * 1. If the character is used in the player's own country, always speak in their own country's voice.
 * 2. Otherwise (cross-region character or Global player), speak in its native regional language
 *    (preferring the active UI locale when matched).
 * 3. Returns null for dead/intricate historical scripts without readings and for non-letter punctuation.
 */
export function pickGameRegionReading(
  glyph:
    | (Pick<GlyphMeta, 'char'> & Partial<Pick<GlyphMeta, 'groups' | 'flags' | 'reading' | 'scriptType' | 'tier'>>)
    | null
    | undefined,
  readings: RegionalReading[] | null | undefined,
  originId: RegionId | string | null | undefined,
  uiLang?: LangCode
): RegionalReading | null {
  if (!glyph?.char) return null;
  const own = pickOwnRegionReading(glyph, readings, originId);
  if (own) return own;

  const isDeadHistorical = isIntricateHistoricalGlyph(glyph);
  const cp = glyph.char.codePointAt(0) ?? 0;
  const isSpeakableLetter = isInspectableChar(glyph.char);

  // Character belongs to player's own country, even if Unihan lacked a local reading string
  if (
    !isDeadHistorical &&
    isSpeakableLetter &&
    cp <= 0xffff &&
    originId &&
    originId !== 'other' &&
    USAGE_REGION_IDS.has(originId)
  ) {
    const flag = REGION_FLAG_MAP[originId];
    const blockedByScript = SINGLE_COUNTRY_SCRIPTS.some(([re, only]) => re.test(glyph.char) && only !== originId);
    const usage = (glyph.groups || []).filter((g) => USAGE_REGION_IDS.has(g));
    const inOwnUsage = usage.length > 0 ? usage.includes(originId) : Boolean(flag && glyph.flags?.includes(flag));
    if (!blockedByScript && inOwnUsage && flag) {
      return { flags: flag, reading: glyph.reading || '' };
    }
  }

  // Cross-region character or Global player: use official regional reading (prefer UI locale when matched)
  if (readings && readings.length > 0) {
    const uiFlag = uiLang ? LANG_TO_FLAG[uiLang] : undefined;
    if (uiFlag) {
      const uiHit = readings.find((r) => typeof r?.flags === 'string' && r.flags.includes(uiFlag));
      if (uiHit) return { ...uiHit, flags: uiFlag };
    }
    const regionalHit = readings.find((r) => hasRegionalFlag(r?.flags));
    if (regionalHit) return regionalHit;
  }

  if (isDeadHistorical || !isSpeakableLetter) return null;
  for (const [re, only] of SINGLE_COUNTRY_SCRIPTS) {
    if (re.test(glyph.char)) {
      const flag = REGION_FLAG_MAP[only];
      if (flag) return { flags: flag, reading: glyph.reading || '' };
    }
  }
  if (cp <= 0xffff && hasRegionalFlag(glyph.flags)) {
    return { flags: glyph.flags!, reading: glyph.reading || '' };
  }
  return null;
}

function navigateTo(href: string, opts?: { replaceState?: boolean }): void {
  if (typeof window === 'undefined') return;
  void import('$app/navigation')
    .then(({ goto }) => goto(href, opts))
    .catch(() => window.location.assign(href));
}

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
  sharedReplay = $state<ReplayPayload | null>(null);
  charModal = $state<ActiveCharModal | null>(null);
  charModalSeed = $state.raw<CharModalSeed | null>(null);
  drawingNonce = $state<number>(0);
  themeMode = $state<ThemeMode>('system');
  systemPrefersDark = $state<boolean>(false);
  isDark = $derived(resolveTheme(this.themeMode, this.systemPrefersDark) === 'dark');

  private drawingListeners = new Set<DrawingSavedListener>();
  private atlasListeners = new Set<DrawingSavedListener>();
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

  /** Subscribe to fresh atlas entries surfaced by the floating character window (e.g. after it loads detail). */
  onAtlasEntry(listener: DrawingSavedListener): () => void {
    this.atlasListeners.add(listener);
    return () => {
      this.atlasListeners.delete(listener);
    };
  }

  publishAtlasEntry(glyphId: string, atlasEntry: AtlasEntry): void {
    for (const fn of this.atlasListeners) {
      try { fn(glyphId, atlasEntry); } catch { /* ignore */ }
    }
  }

  /** Opens the dedicated `/play` game page (optionally for a historical script). */
  openSession(source = 'cta', script: HistoricalScriptId | null = null): void {
    this.sharedReplay = null;
    trackEvent('start_drawing', { dim: script ? `${source}:${script}` : source, lang: this.lang });
    navigateTo(script ? `/play?script=${encodeURIComponent(script)}` : '/play');
  }

  /** Shows a shared replay on `/play` (payload handed over in memory; `href` may carry `#replay=` for refresh-safety). */
  openReplay(payload: ReplayPayload, opts?: { href?: string; replaceState?: boolean }): void {
    this.sharedReplay = payload;
    navigateTo(opts?.href || '/play', { replaceState: Boolean(opts?.replaceState) });
  }

  /** Floating character window — never touches history / URL. */
  openCharModal(
    char: string,
    glyphId?: string | null,
    opts?: { meta?: GlyphMeta | null; atlasEntry?: AtlasEntry | null; region?: string | null }
  ): void {
    const cleanChar = String(char || opts?.meta?.char || '');
    const id = glyphId || opts?.meta?.id || charToModalGlyphId(cleanChar);
    if (!cleanChar || !id) return;
    const meta = opts?.meta ? ($state.snapshot(opts.meta) as GlyphMeta) : null;
    const atlasEntry = opts?.atlasEntry ? ($state.snapshot(opts.atlasEntry) as AtlasEntry) : null;
    if (this.charModalSeed && this.charModalSeed.glyphId !== id) this.charModalSeed = null;
    this.charModal = { char: cleanChar, glyphId: id, meta, atlasEntry, region: opts?.region ?? null };
  }

  closeCharModal(): void {
    this.charModal = null;
    this.charModalSeed = null;
  }

  setCharModalRegion(region: string | null): void {
    if (!this.charModal) return;
    this.charModal = { ...this.charModal, region };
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
