<script module lang="ts">
  import type {
    PersonalFontPrompt,
    PersonalFontReference,
    PersonalFontRegion,
  } from '$lib/domain/personalFontTypes';
  import type { Point, Stroke } from '$lib/types';

  export const MIN_PERSONAL_FONT_SAMPLES = 4;
  export const RECOMMENDED_PERSONAL_FONT_SAMPLES = 8;
  export const LOCAL_SAMPLES_STORAGE_KEY = 'ss_personal_font_samples_v1';

  export const PERSONAL_FONT_REGIONS: ReadonlyArray<{
    id: PersonalFontRegion;
    flag: string;
    label: string;
  }> = [
    { id: 'tw', flag: '🇹🇼', label: 'TW' },
    { id: 'cn', flag: '🇨🇳', label: 'CN' },
    { id: 'hk', flag: '🇭🇰', label: 'HK' },
    { id: 'jp', flag: '🇯🇵', label: 'JP' },
    { id: 'kr', flag: '🇰🇷', label: 'KR' },
  ];

  const VALID_REGION_SET = new Set<string>(PERSONAL_FONT_REGIONS.map((r) => r.id));

  export const DEFAULT_PREVIEW_SENTENCES: Record<PersonalFontRegion, string> = {
    tw: '春風吹過山海之間，寫下屬於自己的字。한글 あいうえお ㄅㄆㄇ',
    cn: '春风吹过山海之间，写下属于自己的字。한글 あいうえお',
    hk: '春風吹過山海之間，寫出屬於自己嘅字。한글 あいうえお',
    jp: '春の風が山と海を渡り、自分の文字を書く。山水花月',
    kr: '봄바람이 산과 바다를 건너 나의 글씨를 쓴다. 山水花月',
  };

  export const FALLBACK_PROMPTS_BY_REGION: Record<PersonalFontRegion, PersonalFontPrompt[]> = {
    tw: [
      { char: '愛', glyphId: 'U+611B', script: 'hanzi' },
      { char: '永', glyphId: 'U+6C38', script: 'hanzi' },
      { char: '風', glyphId: 'U+98A8', script: 'hanzi' },
      { char: '書', glyphId: 'U+66F8', script: 'hanzi' },
      { char: '海', glyphId: 'U+6D77', script: 'hanzi' },
      { char: '必', glyphId: 'U+5FC5', script: 'hanzi' },
      { char: '花', glyphId: 'U+82B1', script: 'hanzi' },
      { char: '月', glyphId: 'U+6708', script: 'hanzi' },
      { char: '한', glyphId: 'U+D55C', script: 'hangul' },
      { char: '글', glyphId: 'U+AE00', script: 'hangul' },
      { char: 'あ', glyphId: 'U+3042', script: 'hiragana' },
      { char: 'ㄅ', glyphId: 'U+3105', script: 'bopomofo' },
    ],
    cn: [
      { char: '爱', glyphId: 'U+7231', script: 'hanzi' },
      { char: '永', glyphId: 'U+6C38', script: 'hanzi' },
      { char: '风', glyphId: 'U+98CE', script: 'hanzi' },
      { char: '书', glyphId: 'U+4E66', script: 'hanzi' },
      { char: '海', glyphId: 'U+6D77', script: 'hanzi' },
      { char: '必', glyphId: 'U+5FC5', script: 'hanzi' },
      { char: '花', glyphId: 'U+82B1', script: 'hanzi' },
      { char: '月', glyphId: 'U+6708', script: 'hanzi' },
      { char: '한', glyphId: 'U+D55C', script: 'hangul' },
      { char: '글', glyphId: 'U+AE00', script: 'hangul' },
      { char: 'あ', glyphId: 'U+3042', script: 'hiragana' },
      { char: 'の', glyphId: 'U+306E', script: 'hiragana' },
    ],
    hk: [
      { char: '愛', glyphId: 'U+611B', script: 'hanzi' },
      { char: '永', glyphId: 'U+6C38', script: 'hanzi' },
      { char: '風', glyphId: 'U+98A8', script: 'hanzi' },
      { char: '書', glyphId: 'U+66F8', script: 'hanzi' },
      { char: '海', glyphId: 'U+6D77', script: 'hanzi' },
      { char: '必', glyphId: 'U+5FC5', script: 'hanzi' },
      { char: '花', glyphId: 'U+82B1', script: 'hanzi' },
      { char: '月', glyphId: 'U+6708', script: 'hanzi' },
      { char: '한', glyphId: 'U+D55C', script: 'hangul' },
      { char: '글', glyphId: 'U+AE00', script: 'hangul' },
      { char: 'あ', glyphId: 'U+3042', script: 'hiragana' },
      { char: 'の', glyphId: 'U+306E', script: 'hiragana' },
    ],
    jp: [
      { char: '愛', glyphId: 'U+611B', script: 'hanzi' },
      { char: '永', glyphId: 'U+6C38', script: 'hanzi' },
      { char: '風', glyphId: 'U+98A8', script: 'hanzi' },
      { char: '海', glyphId: 'U+6D77', script: 'hanzi' },
      { char: '花', glyphId: 'U+82B1', script: 'hanzi' },
      { char: '月', glyphId: 'U+6708', script: 'hanzi' },
      { char: 'あ', glyphId: 'U+3042', script: 'hiragana' },
      { char: 'の', glyphId: 'U+306E', script: 'hiragana' },
      { char: 'ア', glyphId: 'U+30A2', script: 'katakana' },
      { char: 'ン', glyphId: 'U+30F3', script: 'katakana' },
      { char: '한', glyphId: 'U+D55C', script: 'hangul' },
      { char: '글', glyphId: 'U+AE00', script: 'hangul' },
    ],
    kr: [
      { char: '한', glyphId: 'U+D55C', script: 'hangul' },
      { char: '글', glyphId: 'U+AE00', script: 'hangul' },
      { char: '가', glyphId: 'U+AC00', script: 'hangul' },
      { char: '나', glyphId: 'U+B098', script: 'hangul' },
      { char: '다', glyphId: 'U+B2E4', script: 'hangul' },
      { char: '사', glyphId: 'U+C0AC', script: 'hangul' },
      { char: '랑', glyphId: 'U+B791', script: 'hangul' },
      { char: '愛', glyphId: 'U+611B', script: 'hanzi' },
      { char: '永', glyphId: 'U+6C38', script: 'hanzi' },
      { char: '月', glyphId: 'U+6708', script: 'hanzi' },
      { char: 'あ', glyphId: 'U+3042', script: 'hiragana' },
      { char: 'の', glyphId: 'U+306E', script: 'hiragana' },
    ],
  };

  export function isPersonalFontRegion(value: unknown): value is PersonalFontRegion {
    return typeof value === 'string' && VALID_REGION_SET.has(value);
  }

  export function resolveDefaultPersonalFontRegion(
    selectedOriginId?: string | null,
    lang?: string | null,
    storedRegion?: string | null
  ): PersonalFontRegion {
    if (isPersonalFontRegion(selectedOriginId)) return selectedOriginId;
    if (isPersonalFontRegion(storedRegion)) return storedRegion;
    if (lang === 'zh-TW') return 'tw';
    if (lang === 'zh-CN') return 'cn';
    if (lang === 'ja') return 'jp';
    if (lang === 'ko') return 'kr';
    return 'tw';
  }

  export function getDefaultPreviewSentence(region: PersonalFontRegion): string {
    return DEFAULT_PREVIEW_SENTENCES[region] ?? DEFAULT_PREVIEW_SENTENCES.tw;
  }

  export function isPanSinosphereChar(ch: string): boolean {
    const trimmed = String(ch || '').trim();
    const chars = Array.from(trimmed);
    if (chars.length !== 1) return false;
    const cp = chars[0].codePointAt(0) ?? 0;
    if (cp < 0x0250 || cp > 0xffff) return false;
    if (cp >= 0x0250 && cp <= 0x02ff && cp !== 0x02c7 && cp !== 0x02ca && cp !== 0x02cb && cp !== 0x02d9) {
      return false;
    }
    if ((cp >= 0xff10 && cp <= 0xff19) || (cp >= 0xff21 && cp <= 0xff3a) || (cp >= 0xff41 && cp <= 0xff5a)) {
      return false;
    }
    return true;
  }

  export function charToGlyphId(ch: string): string {
    const cp = Array.from(String(ch || '').trim())[0]?.codePointAt(0) ?? 0;
    return `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;
  }

  function sanitizeStrokes(raw: unknown): Stroke[] {
    if (!Array.isArray(raw)) return [];
    const out: Stroke[] = [];
    for (const s of raw) {
      if (!Array.isArray(s) || s.length === 0) continue;
      const pts: Point[] = [];
      for (const pt of s) {
        if (!Array.isArray(pt) || pt.length < 2) continue;
        const x = Number(pt[0]);
        const y = Number(pt[1]);
        if (Number.isFinite(x) && Number.isFinite(y)) {
          pts.push([Math.round(x * 10) / 10, Math.round(y * 10) / 10]);
        }
      }
      if (pts.length > 0) out.push(pts);
    }
    return out;
  }

  export function sanitizeStoredSamples(raw: unknown): PersonalFontReference[] {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const out: PersonalFontReference[] = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Partial<PersonalFontReference>;
      const ch = String(rec.char || '').trim();
      if (!isPanSinosphereChar(ch) || seen.has(ch)) continue;
      const strokes = sanitizeStrokes(rec.strokes);
      if (strokes.length === 0) continue;
      seen.add(ch);
      out.push({
        char: ch,
        glyphId: typeof rec.glyphId === 'string' && rec.glyphId.startsWith('U+') ? rec.glyphId : charToGlyphId(ch),
        strokes,
        source: rec.source === 'd1' ? 'd1' : 'drawn',
        region: isPersonalFontRegion(rec.region) ? rec.region : undefined,
      });
      if (out.length >= 64) break;
    }
    return out;
  }

  /**
   * Merge locally drawn samples with D1 history drawings.
   * Local studio drawings win on duplicate characters; all unique Pan-Sinosphere drawings are preserved.
   */
  export function mergePersonalFontSamples(
    d1Refs: PersonalFontReference[],
    localRefs: PersonalFontReference[]
  ): PersonalFontReference[] {
    const byChar = new Map<string, PersonalFontReference>();
    for (const ref of sanitizeStoredSamples(d1Refs)) {
      byChar.set(ref.char, { ...ref, source: 'd1' });
    }
    for (const ref of sanitizeStoredSamples(localRefs)) {
      byChar.set(ref.char, { ...ref, source: 'drawn' });
    }
    return Array.from(byChar.values()).slice(0, 64);
  }

  /**
   * Prioritize references for the active region so curated regional prompts and
   * user's fresh local samples always sit inside the encoder's 24-reference window.
   */
  export function prioritizeReferencesForRegion(
    samples: PersonalFontReference[],
    prompts: PersonalFontPrompt[]
  ): PersonalFontReference[] {
    const promptOrder = new Map<string, number>();
    prompts.forEach((p, idx) => promptOrder.set(p.char, idx));

    return [...samples].sort((a, b) => {
      const aPrompt = promptOrder.get(a.char);
      const bPrompt = promptOrder.get(b.char);
      const aIn = aPrompt !== undefined;
      const bIn = bPrompt !== undefined;
      if (aIn && !bIn) return -1;
      if (!aIn && bIn) return 1;
      if (aIn && bIn) return aPrompt! - bPrompt!;
      if (a.source === 'drawn' && b.source !== 'drawn') return -1;
      if (a.source !== 'drawn' && b.source === 'drawn') return 1;
      return 0;
    });
  }
</script>

<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import type { PageData } from './$types';
  import type { ClientDrawingMetaPayload } from '$lib/domain/drawingMetaCodec';
  import type {
    PersonalFontBuildResult,
    PersonalFontManifest,
    PersonalFontPreviewGlyph,
    PersonalFontProgress,
    PersonalFontTier,
  } from '$lib/domain/personalFontTypes';
  import { adaptiveStrokeWidth, pointsToSmoothPath, STROKE_WIDTH } from '$lib/domain/strokePath';
  import { t } from '$lib/i18n';
  import { getAppState } from '$lib/state/appState.svelte';
  import { submitDrawingApi } from '$lib/utils/drawApi';
  import { formatCount } from '$lib/utils/formatNumber';
  import { getAnonIdSync } from '$lib/utils/identity';
  import {
    fetchMyExistingDrawings,
    fetchMyFontManifest,
    PersonalFontEngine,
  } from '$lib/utils/personalFontEngine';
  import BackButton from '$lib/components/BackButton.svelte';
  import Icon from '$lib/components/Icon.svelte';
  import PersonalFontPad from '$lib/components/PersonalFontPad.svelte';
  import PersonalFontPreview from '$lib/components/PersonalFontPreview.svelte';
  import SeoHead from '$lib/components/SeoHead.svelte';

  let { data }: { data: PageData } = $props();
  const appState = getAppState();

  function readStoredRegion(): string | null {
    if (typeof window === 'undefined') return null;
    try {
      return window.localStorage.getItem('sinosphere_region');
    } catch {
      return null;
    }
  }

  function loadLocalSamples(): PersonalFontReference[] {
    if (typeof window === 'undefined') return [];
    try {
      const raw = window.localStorage.getItem(LOCAL_SAMPLES_STORAGE_KEY);
      if (!raw) return [];
      return sanitizeStoredSamples(JSON.parse(raw));
    } catch {
      return [];
    }
  }

  function persistLocalSamples(refs: PersonalFontReference[]): void {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(LOCAL_SAMPLES_STORAGE_KEY, JSON.stringify(refs.slice(0, 64)));
    } catch {
      // ignore storage quota errors
    }
  }

  const initialRegion = resolveDefaultPersonalFontRegion(
    appState.selectedOriginId,
    appState.lang,
    readStoredRegion()
  );

  let region = $state<PersonalFontRegion>(initialRegion);
  let manifest = $state<PersonalFontManifest | null>(null);
  let d1Samples = $state.raw<PersonalFontReference[]>([]);
  let localSamples = $state.raw<PersonalFontReference[]>([]);
  let customChars = $state<string[]>([]);
  let activeChar = $state<string>(FALLBACK_PROMPTS_BY_REGION[initialRegion][0].char);
  let addCharInput = $state('');
  let addCharError = $state('');
  let contributeToCommunity = $state(true);
  let savingSample = $state(false);

  let previewInput = $state<string>(getDefaultPreviewSentence(initialRegion));
  let userEditedPreview = $state(false);
  let showCompare = $state(false);
  let previewGlyphs = $state.raw<PersonalFontPreviewGlyph[]>([]);
  let previewLoading = $state(false);

  let engineStatus = $state<'idle' | 'loading' | 'ready' | 'error'>('idle');
  let engineProgress = $state<PersonalFontProgress | null>(null);
  let engineError = $state('');
  let encodedStyleKey = $state('');

  let exportTier = $state<PersonalFontTier>('core');
  let familyName = $state('My Sinosphere');
  let buildingFont = $state(false);
  let buildProgress = $state<PersonalFontProgress | null>(null);
  let buildError = $state('');
  let buildResult = $state<(PersonalFontBuildResult & { downloadUrl: string }) | null>(null);

  let engine: PersonalFontEngine | null = null;
  let encodeTimer: ReturnType<typeof setTimeout> | null = null;
  let previewTimer: ReturnType<typeof setTimeout> | null = null;
  let encodeSeq = 0;
  let previewSeq = 0;
  let mounted = $state(false);
  let sampleVersion = $state(0);

  const currentPrompts = $derived<PersonalFontPrompt[]>(
    manifest?.promptsByRegion?.[region]?.length
      ? manifest.promptsByRegion[region]
      : FALLBACK_PROMPTS_BY_REGION[region]
  );

  const mergedSamples = $derived<PersonalFontReference[]>(
    mergePersonalFontSamples(d1Samples, localSamples)
  );

  const prioritizedRefs = $derived<PersonalFontReference[]>(
    prioritizeReferencesForRegion(mergedSamples, currentPrompts)
  );

  const sampleMap = $derived.by(() => {
    const m = new Map<string, PersonalFontReference>();
    for (const s of mergedSamples) m.set(s.char, s);
    return m;
  });

  const sampleCount = $derived(mergedSamples.length);
  const remainingNeeded = $derived(Math.max(0, MIN_PERSONAL_FONT_SAMPLES - sampleCount));
  const unlocked = $derived(sampleCount >= MIN_PERSONAL_FONT_SAMPLES);

  const extraChars = $derived.by(() => {
    const promptSet = new Set(currentPrompts.map((p) => p.char));
    const extras: string[] = [];
    const seen = new Set<string>();
    for (const ch of customChars) {
      if (!promptSet.has(ch) && !seen.has(ch)) {
        seen.add(ch);
        extras.push(ch);
      }
    }
    for (const s of mergedSamples) {
      if (!promptSet.has(s.char) && !seen.has(s.char)) {
        seen.add(s.char);
        extras.push(s.char);
      }
    }
    return extras;
  });

  const desiredStyleKey = $derived.by(() => {
    if (!unlocked) return '';
    const refSig = prioritizedRefs
      .slice(0, 24)
      .map((r) => `${r.char}:${r.strokes.length}:${r.strokes[0]?.length ?? 0}`)
      .join('|');
    return `${region}#${sampleVersion}#${refSig}`;
  });

  const coreGlyphCount = $derived(manifest?.coreCount ?? 6800);
  const bmpGlyphCount = $derived(manifest?.bmpCount ?? 39806);

  function ensureEngine(): PersonalFontEngine {
    if (!engine) engine = new PersonalFontEngine();
    return engine;
  }

  function findNextUndrawnChar(prompts: PersonalFontPrompt[], drawnMap: Map<string, PersonalFontReference>, current: string): string {
    const curIdx = prompts.findIndex((p) => p.char === current);
    if (curIdx >= 0) {
      for (let i = curIdx + 1; i < prompts.length; i++) {
        if (!drawnMap.has(prompts[i].char)) return prompts[i].char;
      }
      for (let i = 0; i < curIdx; i++) {
        if (!drawnMap.has(prompts[i].char)) return prompts[i].char;
      }
    } else {
      const first = prompts.find((p) => !drawnMap.has(p.char));
      if (first) return first.char;
    }
    return prompts[0]?.char ?? current;
  }

  function selectRegion(next: PersonalFontRegion): void {
    if (next === region) return;
    region = next;
    try {
      window.localStorage.setItem('sinosphere_region', next);
    } catch {
      // ignore
    }
    if (!userEditedPreview) {
      previewInput = getDefaultPreviewSentence(next);
    }
    const nextPrompts = manifest?.promptsByRegion?.[next]?.length
      ? manifest.promptsByRegion[next]
      : FALLBACK_PROMPTS_BY_REGION[next];
    if (!sampleMap.has(activeChar) && !nextPrompts.some((p) => p.char === activeChar)) {
      activeChar = findNextUndrawnChar(nextPrompts, sampleMap, '');
    }
  }

  function handleAddCustomChar(e: SubmitEvent): void {
    e.preventDefault();
    const trimmed = addCharInput.trim();
    if (!trimmed) return;
    const firstChar = Array.from(trimmed)[0] ?? '';
    if (!isPanSinosphereChar(firstChar)) {
      addCharError = 'Enter a Hanzi, Kanji, Hangul, Kana, or Bopomofo character.';
      return;
    }
    addCharError = '';
    if (!customChars.includes(firstChar)) {
      customChars = [...customChars, firstChar];
    }
    activeChar = firstChar;
    addCharInput = '';
  }

  async function handleSaveSample(strokes: Stroke[], meta?: ClientDrawingMetaPayload): Promise<void> {
    const ch = activeChar;
    if (!ch || strokes.length === 0) return;
    savingSample = true;
    const glyphId = charToGlyphId(ch);
    const ref: PersonalFontReference = {
      char: ch,
      glyphId,
      strokes,
      source: 'drawn',
      region,
    };

    const nextLocal = [ref, ...localSamples.filter((s) => s.char !== ch)].slice(0, 64);
    localSamples = nextLocal;
    persistLocalSamples(nextLocal);
    sampleVersion += 1;

    const nextMergedMap = new Map<string, PersonalFontReference>();
    for (const s of mergePersonalFontSamples(d1Samples, nextLocal)) nextMergedMap.set(s.char, s);
    activeChar = findNextUndrawnChar(currentPrompts, nextMergedMap, ch);
    savingSample = false;

    if (contributeToCommunity) {
      void submitDrawingApi({
        glyphId,
        strokes,
        region,
        meta,
      }).catch(() => {
        // Community submission is strictly best-effort and never blocks personal font creation
      });
    }
  }

  async function runEncodeStyle(styleKey: string, refs: PersonalFontReference[], reg: PersonalFontRegion): Promise<void> {
    if (buildingFont) return;
    const mySeq = ++encodeSeq;
    engineStatus = 'loading';
    engineError = '';
    try {
      const eng = ensureEngine();
      await eng.encodeWriter(refs.slice(0, 24), reg, (p) => {
        if (mySeq === encodeSeq) engineProgress = p;
      });
      if (mySeq !== encodeSeq) return;
      encodedStyleKey = styleKey;
      engineStatus = 'ready';
      engineProgress = null;
    } catch (err) {
      if (mySeq !== encodeSeq) return;
      engineStatus = 'error';
      engineError = (err as Error)?.message || 'Failed to prepare handwriting model.';
    }
  }

  async function runPreview(text: string, reg: PersonalFontRegion, refs: PersonalFontReference[]): Promise<void> {
    if (buildingFont) return;
    const clean = text.trim();
    if (!clean) {
      previewGlyphs = [];
      previewLoading = false;
      return;
    }
    const mySeq = ++previewSeq;
    previewLoading = true;
    try {
      const eng = ensureEngine();
      const glyphs = await eng.previewText(text, reg, refs);
      if (mySeq !== previewSeq) return;
      previewGlyphs = glyphs;
      previewLoading = false;
    } catch (err) {
      if (mySeq !== previewSeq) return;
      previewLoading = false;
      engineError = (err as Error)?.message || 'Could not render handwriting preview.';
    }
  }

  function triggerBlobDownload(url: string, filename: string): void {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  async function handleBuildFont(): Promise<void> {
    if (!unlocked || buildingFont) return;
    buildingFont = true;
    buildError = '';
    buildProgress = {
      phase: 'loading_assets',
      current: 0,
      total: exportTier === 'bmp' ? bmpGlyphCount : coreGlyphCount,
      percent: 4,
      message: 'Preparing personal font...',
    };

    try {
      const eng = ensureEngine();
      const refs = prioritizedRefs.slice(0, 24);
      if (encodedStyleKey !== desiredStyleKey) {
        await eng.encodeWriter(refs, region, (p) => {
          buildProgress = p;
        });
        encodedStyleKey = desiredStyleKey;
        engineStatus = 'ready';
      }
      const res = await eng.buildFont({
        tier: exportTier,
        region,
        familyName: familyName.trim() || 'My Sinosphere',
        refs,
        onProgress: (p) => {
          buildProgress = p;
        },
      });
      if (buildResult?.downloadUrl) {
        URL.revokeObjectURL(buildResult.downloadUrl);
      }
      const downloadUrl = URL.createObjectURL(res.blob);
      buildResult = { ...res, downloadUrl };
      triggerBlobDownload(downloadUrl, res.filename);
    } catch (err) {
      const msg = (err as Error)?.message || 'Font generation failed.';
      if (!/cancelled/i.test(msg)) {
        buildError = msg;
      }
    } finally {
      buildingFont = false;
    }
  }

  function handleCancelBuild(): void {
    engine?.cancel();
  }

  function retryEngine(): void {
    if (!unlocked) return;
    void runEncodeStyle(desiredStyleKey, prioritizedRefs, region);
  }

  onMount(() => {
    mounted = true;
    const savedLocal = loadLocalSamples();
    if (savedLocal.length > 0) localSamples = savedLocal;

    const anonId = getAnonIdSync();
    void Promise.allSettled([fetchMyFontManifest(), fetchMyExistingDrawings(anonId)]).then(
      ([manifestRes, drawingsRes]) => {
        if (manifestRes.status === 'fulfilled') {
          manifest = manifestRes.value;
        }
        if (drawingsRes.status === 'fulfilled' && drawingsRes.value.length > 0) {
          d1Samples = drawingsRes.value;
        }
        const prompts =
          manifest?.promptsByRegion?.[region]?.length
            ? manifest.promptsByRegion[region]
            : FALLBACK_PROMPTS_BY_REGION[region];
        const merged = mergePersonalFontSamples(d1Samples, localSamples);
        const map = new Map(merged.map((s) => [s.char, s]));
        const firstUndrawn = prompts.find((p) => !map.has(p.char));
        if (firstUndrawn) activeChar = firstUndrawn.char;
        else if (prompts[0]) activeChar = prompts[0].char;
      }
    );
  });

  $effect(() => {
    if (!mounted) return;
    if (!unlocked || !desiredStyleKey) {
      previewGlyphs = [];
      encodedStyleKey = '';
      engineStatus = 'idle';
      engineProgress = null;
      return;
    }
    if (desiredStyleKey === encodedStyleKey || buildingFont) return;

    const key = desiredStyleKey;
    const refs = prioritizedRefs;
    const reg = region;
    if (encodeTimer) clearTimeout(encodeTimer);
    encodeTimer = setTimeout(() => {
      void runEncodeStyle(key, refs, reg);
    }, 220);

    return () => {
      if (encodeTimer) {
        clearTimeout(encodeTimer);
        encodeTimer = null;
      }
    };
  });

  $effect(() => {
    if (!mounted || !unlocked || !encodedStyleKey || encodedStyleKey !== desiredStyleKey || buildingFont) {
      return;
    }
    const text = previewInput;
    const reg = region;
    const refs = prioritizedRefs;
    if (previewTimer) clearTimeout(previewTimer);
    previewTimer = setTimeout(() => {
      void runPreview(text, reg, refs);
    }, 180);

    return () => {
      if (previewTimer) {
        clearTimeout(previewTimer);
        previewTimer = null;
      }
    };
  });

  onDestroy(() => {
    if (encodeTimer) clearTimeout(encodeTimer);
    if (previewTimer) clearTimeout(previewTimer);
    if (buildResult?.downloadUrl) URL.revokeObjectURL(buildResult.downloadUrl);
    engine?.dispose();
    engine = null;
  });
</script>

<SeoHead seo={data.seo} />

<main class="page-container mf-page">
  <BackButton fallbackHref="/" />

  <header class="mf-header">
    <h1>{t(appState.dict, 'myFontTitle')}</h1>

    <div class="mf-region-strip" role="radiogroup" aria-label={t(appState.dict, 'myFontRegionLabel')}>
      <span class="mf-region-caption">{t(appState.dict, 'myFontRegionLabel')}</span>
      <div class="mf-region-pills">
        {#each PERSONAL_FONT_REGIONS as opt (opt.id)}
          {const active = $derived(region === opt.id)}
          <button
            type="button"
            class="mf-region-btn {active ? 'is-active' : ''}"
            role="radio"
            aria-checked={active}
            disabled={buildingFont}
            onclick={() => selectRegion(opt.id)}
          >
            <span class="mf-region-flag" aria-hidden="true">{opt.flag}</span>
            <span>{opt.label}</span>
          </button>
        {/each}
      </div>
    </div>
  </header>

  <div class="mf-layout">
    <section class="lab-panel mf-studio" aria-label={t(appState.dict, 'myFontSamplesTitle')}>
      <div class="mf-studio-head">
        <h2>{t(appState.dict, 'myFontSamplesTitle')}</h2>
        <span class="mf-sample-counter {unlocked ? 'is-unlocked' : ''}">
          {formatCount(sampleCount)} / {formatCount(Math.max(currentPrompts.length, RECOMMENDED_PERSONAL_FONT_SAMPLES))}
        </span>
      </div>

      <div class="mf-chip-grid">
        {#each currentPrompts as prompt (prompt.char)}
          {const drawn = $derived(sampleMap.get(prompt.char))}
          {const isActive = $derived(activeChar === prompt.char)}
          <button
            type="button"
            class="mf-chip {drawn ? 'is-drawn' : ''} {isActive ? 'is-active' : ''}"
            aria-pressed={isActive}
            aria-label={prompt.char}
            title={prompt.char}
            onclick={() => (activeChar = prompt.char)}
          >
            {#if drawn}
              <svg viewBox="0 0 1000 1000" class="mf-chip-svg" aria-hidden="true">
                {#each drawn.strokes as pts, idx (idx)}
                  {const d = $derived(pointsToSmoothPath(pts))}
                  {#if d}
                    <path
                      {d}
                      fill="none"
                      stroke="var(--glyph-ink, #161614)"
                      stroke-width={adaptiveStrokeWidth(STROKE_WIDTH.SMALL, drawn.strokes.length)}
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    />
                  {/if}
                {/each}
              </svg>
            {:else}
              <span class="mf-chip-char">{prompt.char}</span>
            {/if}
          </button>
        {/each}

        {#each extraChars as ch (ch)}
          {const drawn = $derived(sampleMap.get(ch))}
          {const isActive = $derived(activeChar === ch)}
          <button
            type="button"
            class="mf-chip mf-chip-extra {drawn ? 'is-drawn' : ''} {isActive ? 'is-active' : ''}"
            aria-pressed={isActive}
            aria-label={ch}
            title={ch}
            onclick={() => (activeChar = ch)}
          >
            {#if drawn}
              <svg viewBox="0 0 1000 1000" class="mf-chip-svg" aria-hidden="true">
                {#each drawn.strokes as pts, idx (idx)}
                  {const d = $derived(pointsToSmoothPath(pts))}
                  {#if d}
                    <path
                      {d}
                      fill="none"
                      stroke="var(--glyph-ink, #161614)"
                      stroke-width={adaptiveStrokeWidth(STROKE_WIDTH.SMALL, drawn.strokes.length)}
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    />
                  {/if}
                {/each}
              </svg>
            {:else}
              <span class="mf-chip-char">{ch}</span>
            {/if}
          </button>
        {/each}
      </div>

      <form class="mf-add-char-form" onsubmit={handleAddCustomChar}>
        <input
          type="text"
          class="mf-add-char-input"
          bind:value={addCharInput}
          maxlength={4}
          placeholder="+ 漢字 / 한글 / かな / ㄅ"
          aria-label="Add custom Pan-Sinosphere character"
        />
        <button type="submit" class="btn-ghost mf-add-char-btn" disabled={!addCharInput.trim()}>
          <span>+</span>
        </button>
      </form>
      {#if addCharError}
        <p class="mf-inline-hint mf-inline-err" role="alert">{addCharError}</p>
      {/if}

      <div class="mf-pad-wrap">
        <PersonalFontPad
          char={activeChar}
          existingStrokes={sampleMap.get(activeChar)?.strokes}
          saving={savingSample}
          disabled={buildingFont}
          primarySave={!unlocked}
          onSave={handleSaveSample}
        />
      </div>

      <label class="mf-contribute-row">
        <input type="checkbox" bind:checked={contributeToCommunity} />
        <span>{t(appState.dict, 'myFontContributeToggle')}</span>
      </label>
    </section>

    <div class="mf-stage">
      <section class="lab-panel mf-specimen-card">
        {#if !unlocked}
          <div class="mf-unlock-bar" role="status" aria-live="polite">
            <div class="mf-unlock-copy">
              <span>{t(appState.dict, 'myFontNeedMoreSamples', { n: remainingNeeded })}</span>
              <span class="mf-unlock-count">{formatCount(sampleCount)} / {formatCount(MIN_PERSONAL_FONT_SAMPLES)}</span>
            </div>
            <div class="mf-progress-track" aria-hidden="true">
              <div
                class="mf-progress-fill"
                style={`width: ${Math.min(100, Math.round((sampleCount / MIN_PERSONAL_FONT_SAMPLES) * 100))}%`}
              ></div>
            </div>
          </div>
        {:else if engineStatus === 'loading' && engineProgress}
          <div class="mf-engine-status" role="status" aria-live="polite">
            <div class="mf-status-row">
              <span>{engineProgress.message}</span>
              <span class="mf-status-pct">{engineProgress.percent}%</span>
            </div>
            <div class="mf-progress-track" aria-hidden="true">
              <div class="mf-progress-fill" style={`width: ${Math.max(6, engineProgress.percent)}%`}></div>
            </div>
          </div>
        {:else if engineStatus === 'error' && engineError}
          <div class="inline-alert error mf-engine-error" role="alert">
            <span>{engineError}</span>
            <button type="button" class="btn-ghost mf-retry-btn" onclick={retryEngine}>
              <Icon name="rotate-ccw" size={14} />
            </button>
          </div>
        {/if}

        <textarea
          class="mf-specimen-input"
          rows={2}
          maxlength={64}
          bind:value={previewInput}
          oninput={() => (userEditedPreview = true)}
          placeholder={t(appState.dict, 'myFontTypePlaceholder')}
          aria-label={t(appState.dict, 'myFontTypePlaceholder')}
          disabled={buildingFont}
        ></textarea>

        <PersonalFontPreview
          glyphs={unlocked ? previewGlyphs : []}
          loading={unlocked && (engineStatus === 'loading' || previewLoading)}
          {showCompare}
          onToggleCompare={(next) => (showCompare = next)}
          onSelectChar={(ch) => {
            if (isPanSinosphereChar(ch)) activeChar = ch;
          }}
        />
      </section>

      <section class="lab-panel mf-export-card" aria-label={t(appState.dict, 'myFontDownloadTtf')}>
        <div class="mf-tier-grid" role="radiogroup" aria-label="Font set size">
          <button
            type="button"
            class="mf-tier-card {exportTier === 'core' ? 'is-active' : ''}"
            role="radio"
            aria-checked={exportTier === 'core'}
            disabled={buildingFont}
            onclick={() => (exportTier = 'core')}
          >
            <span class="mf-tier-name">{t(appState.dict, 'myFontExportCore')}</span>
            <span class="mf-tier-count">
              {formatCount(coreGlyphCount)} {t(appState.dict, 'myFontGlyphsUnit')}
            </span>
          </button>

          <button
            type="button"
            class="mf-tier-card {exportTier === 'bmp' ? 'is-active' : ''}"
            role="radio"
            aria-checked={exportTier === 'bmp'}
            disabled={buildingFont}
            onclick={() => (exportTier = 'bmp')}
          >
            <span class="mf-tier-name">{t(appState.dict, 'myFontExportFull')}</span>
            <span class="mf-tier-count">
              {formatCount(bmpGlyphCount)} {t(appState.dict, 'myFontGlyphsUnit')}
            </span>
          </button>
        </div>

        <div class="mf-export-controls">
          <label class="mf-family-field">
            <span class="mf-field-label">{t(appState.dict, 'myFontFamilyLabel')}</span>
            <input
              type="text"
              class="mf-family-input"
              bind:value={familyName}
              maxlength={40}
              placeholder="My Sinosphere"
              disabled={buildingFont}
            />
          </label>

          <div class="mf-export-actions">
            <button
              id="my-font-download-btn"
              type="button"
              class="cta-pill mf-download-btn"
              disabled={!unlocked || buildingFont}
              onclick={handleBuildFont}
            >
              <Icon name={buildingFont ? 'loader-2' : 'download'} size={16} class={buildingFont ? 'pf-spin' : ''} />
              <span>{t(appState.dict, 'myFontDownloadTtf')}</span>
            </button>

            {#if buildingFont}
              <button type="button" class="btn-ghost mf-cancel-btn" onclick={handleCancelBuild}>
                <span>{t(appState.dict, 'myFontCancel')}</span>
              </button>
            {/if}
          </div>
        </div>

        {#if buildingFont && buildProgress}
          <div class="mf-build-progress" role="status" aria-live="polite">
            <div class="mf-status-row">
              <span>{buildProgress.message}</span>
              <span class="mf-status-pct">
                {#if buildProgress.total > 0}
                  {formatCount(buildProgress.current)} / {formatCount(buildProgress.total)}
                {:else}
                  {buildProgress.percent}%
                {/if}
              </span>
            </div>
            <div class="mf-progress-track" aria-hidden="true">
              <div class="mf-progress-fill" style={`width: ${Math.max(4, buildProgress.percent)}%`}></div>
            </div>
          </div>
        {/if}

        {#if buildError}
          <div class="inline-alert error mf-build-alert" role="alert">{buildError}</div>
        {/if}

        {#if buildResult && !buildingFont}
          <div class="mf-ready-box" role="status" aria-live="polite">
            <div class="mf-ready-row">
              <a
                class="mf-redownload-link"
                href={buildResult.downloadUrl}
                download={buildResult.filename}
              >
                <Icon name="check" size={15} />
                <span>{buildResult.filename}</span>
              </a>
              <span class="mf-ready-meta">
                {formatCount(buildResult.glyphCount)} {t(appState.dict, 'myFontGlyphsUnit')}
              </span>
            </div>
            <p class="mf-install-tip">{t(appState.dict, 'myFontInstallTip')}</p>
          </div>
        {/if}
      </section>
    </div>
  </div>
</main>

<style>
  .mf-page {
    display: flex;
    flex-direction: column;
    gap: 20px;
  }

  .mf-header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 14px 20px;
  }

  .mf-header h1 {
    margin: 0;
    font-size: 26px;
    font-weight: 600;
    letter-spacing: -0.025em;
    color: var(--ink);
  }

  .mf-region-strip {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }

  .mf-region-caption {
    font-size: 12px;
    font-weight: 500;
    color: var(--ink-muted);
  }

  .mf-region-pills {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 3px;
    background: var(--surface);
    border: 1px solid var(--hairline);
    border-radius: 999px;
  }

  .mf-region-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 5px 10px;
    border-radius: 999px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--ink-soft);
    font-size: 12.5px;
    font-weight: 500;
    cursor: pointer;
    transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
  }

  .mf-region-btn:hover:not(:disabled) {
    background: var(--surface-hover);
    color: var(--ink);
  }

  .mf-region-btn.is-active {
    background: var(--pill-active-bg);
    border-color: var(--pill-active-border);
    color: var(--pill-active-ink);
    font-weight: 600;
  }

  .mf-region-btn:disabled {
    opacity: 0.55;
    cursor: default;
  }

  .mf-region-flag {
    font-size: 13px;
    line-height: 1;
  }

  .mf-layout {
    display: grid;
    grid-template-columns: minmax(310px, 396px) minmax(0, 1fr);
    gap: 22px;
    align-items: start;
  }

  .mf-studio {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .mf-studio-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
  }

  .mf-studio-head h2 {
    margin: 0;
    font-size: 14.5px;
    font-weight: 600;
    letter-spacing: -0.01em;
    color: var(--ink);
  }

  .mf-sample-counter {
    font-size: 12.5px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    color: var(--ink-muted);
  }

  .mf-sample-counter.is-unlocked {
    color: var(--ink);
  }

  .mf-chip-grid {
    display: grid;
    grid-template-columns: repeat(6, minmax(0, 1fr));
    gap: 6px;
  }

  .mf-chip {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    aspect-ratio: 1 / 1;
    padding: 4px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--hairline);
    background: var(--paper);
    color: var(--ink-muted);
    cursor: pointer;
    transition: border-color 0.14s ease, background 0.14s ease, transform 0.12s ease;
  }

  .mf-chip:hover {
    border-color: var(--hairline-strong);
    background: var(--surface-hover);
    color: var(--ink);
  }

  .mf-chip.is-drawn {
    background: var(--canvas-bg);
    border-color: var(--hairline-strong);
    color: var(--ink);
  }

  .mf-chip.is-active {
    border-color: var(--seal);
    box-shadow: 0 0 0 1.5px var(--seal-soft);
    background: var(--canvas-bg);
    color: var(--ink);
  }

  .mf-chip-svg {
    width: 100%;
    height: 100%;
    display: block;
    overflow: visible;
  }

  .mf-chip-char {
    font-family: var(--font-cjk);
    font-size: 19px;
    line-height: 1;
  }

  .mf-add-char-form {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .mf-add-char-input {
    flex: 1;
    min-width: 0;
    height: 34px;
    padding: 0 10px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--hairline);
    background: var(--paper);
    color: var(--ink);
    font-size: 13px;
    outline: none;
    transition: border-color 0.14s ease, background 0.14s ease;
  }

  .mf-add-char-input:focus {
    border-color: var(--hairline-strong);
    background: var(--surface);
  }

  .mf-add-char-btn {
    min-height: 34px;
    padding: 0 12px;
    font-size: 16px;
    font-weight: 500;
    cursor: pointer;
  }

  .mf-add-char-btn:disabled {
    cursor: default;
  }

  .mf-inline-hint {
    margin: -6px 0 0;
    font-size: 12px;
    color: var(--ink-muted);
  }

  .mf-inline-err {
    color: var(--err-ink);
  }

  .mf-pad-wrap {
    padding-top: 4px;
    border-top: 1px solid var(--hairline);
  }

  .mf-contribute-row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding-top: 4px;
    font-size: 12.5px;
    color: var(--ink-soft);
    cursor: pointer;
  }

  .mf-contribute-row input {
    width: 15px;
    height: 15px;
    margin: 0;
    accent-color: var(--seal);
    cursor: pointer;
  }

  .mf-stage {
    display: flex;
    flex-direction: column;
    gap: 18px;
    min-width: 0;
  }

  .mf-specimen-card {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .mf-unlock-bar,
  .mf-engine-status,
  .mf-build-progress {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .mf-unlock-copy,
  .mf-status-row {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
    font-size: 13px;
    color: var(--ink-soft);
  }

  .mf-unlock-count,
  .mf-status-pct {
    font-size: 12px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    color: var(--ink-muted);
    white-space: nowrap;
  }

  .mf-progress-track {
    width: 100%;
    height: 4px;
    border-radius: 999px;
    background: var(--paper-deep);
    overflow: hidden;
  }

  .mf-progress-fill {
    height: 100%;
    border-radius: 999px;
    background: var(--seal);
    transition: width 0.22s var(--ease-apple);
  }

  .mf-engine-error {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin: 0;
  }

  .mf-retry-btn {
    min-height: 30px;
    padding: 0 9px;
    cursor: pointer;
  }

  .mf-specimen-input {
    width: 100%;
    padding: 11px 13px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--hairline);
    background: var(--paper);
    color: var(--ink);
    font-family: var(--font-cjk);
    font-size: 15px;
    line-height: 1.5;
    resize: vertical;
    min-height: 62px;
    outline: none;
    transition: border-color 0.14s ease, background 0.14s ease;
  }

  .mf-specimen-input:focus {
    border-color: var(--hairline-strong);
    background: var(--surface);
  }

  .mf-export-card {
    display: flex;
    flex-direction: column;
    gap: 16px;
  }

  .mf-tier-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
  }

  .mf-tier-card {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 4px;
    padding: 12px 14px;
    border-radius: var(--radius-sm);
    border: 1.5px solid var(--hairline);
    background: var(--paper);
    text-align: left;
    cursor: pointer;
    transition: border-color 0.14s ease, background 0.14s ease;
  }

  .mf-tier-card:hover:not(:disabled) {
    border-color: var(--hairline-strong);
    background: var(--surface-hover);
  }

  .mf-tier-card.is-active {
    border-color: var(--btn-outline-border);
    background: var(--surface);
  }

  .mf-tier-card:disabled {
    opacity: 0.6;
    cursor: default;
  }

  .mf-tier-name {
    font-size: 14px;
    font-weight: 600;
    color: var(--ink);
  }

  .mf-tier-count {
    font-size: 12.5px;
    color: var(--ink-muted);
    font-variant-numeric: tabular-nums;
  }

  .mf-export-controls {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    justify-content: space-between;
    gap: 12px;
  }

  .mf-family-field {
    display: flex;
    flex-direction: column;
    gap: 5px;
    flex: 1 1 200px;
    min-width: 0;
  }

  .mf-field-label {
    font-size: 12px;
    font-weight: 500;
    color: var(--ink-muted);
  }

  .mf-family-input {
    height: 42px;
    padding: 0 12px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--hairline);
    background: var(--paper);
    color: var(--ink);
    font-size: 14px;
    outline: none;
    transition: border-color 0.14s ease, background 0.14s ease;
  }

  .mf-family-input:focus {
    border-color: var(--hairline-strong);
    background: var(--surface);
  }

  .mf-export-actions {
    display: inline-flex;
    align-items: center;
    gap: 8px;
  }

  .mf-download-btn {
    min-height: 42px;
    padding: 0 20px;
    font-size: 14px;
    cursor: pointer;
  }

  .mf-download-btn:disabled {
    opacity: 0.45;
    cursor: default;
    transform: none;
    box-shadow: none;
  }

  .mf-cancel-btn {
    min-height: 42px;
    padding: 0 14px;
    cursor: pointer;
  }

  .mf-build-alert {
    margin: 0;
  }

  .mf-ready-box {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 12px 14px;
    border-radius: var(--radius-sm);
    background: var(--ok-bg);
    border: 1px solid var(--ok-border);
  }

  .mf-ready-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }

  .mf-redownload-link {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 13.5px;
    font-weight: 600;
    color: var(--ok-ink);
    text-decoration: underline;
    text-underline-offset: 2px;
    cursor: pointer;
  }

  .mf-ready-meta {
    font-size: 12.5px;
    font-weight: 500;
    color: var(--ok-ink);
    font-variant-numeric: tabular-nums;
  }

  .mf-install-tip {
    margin: 0;
    font-size: 12.5px;
    color: var(--ink-soft);
    line-height: 1.5;
    text-wrap: balance;
  }

  @media (max-width: 860px) {
    .mf-layout {
      grid-template-columns: 1fr;
    }
  }

  @media (max-width: 560px) {
    .mf-tier-grid {
      grid-template-columns: 1fr;
    }

    .mf-export-actions {
      width: 100%;
    }

    .mf-download-btn {
      flex: 1;
    }
  }
</style>
