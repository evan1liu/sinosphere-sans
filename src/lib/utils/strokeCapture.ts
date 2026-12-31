/**
 * Shared client-side stroke & telemetry capture helper wired into BOTH SessionDrawPad
 * and QuickDrawGlyphModal ([R325]). Filters micro-jitter (>= 6 box units), allows up to
 * 4,096 pts/stroke with smooth 2× in-place decimation so continuous cursive writing
 * (一筆書 / 草書) never freezes mid-stroke, while recording dt, pointerType, pressure, and tilt.
 */
import { BOX_SIZE } from '$lib/domain/strokeGeometry';
import {
  hasNonTrivialPressure, hasNonZeroTilt, normalizePointerType, normalizeUiLang,
  type ClientDrawingMetaPayload, type ClientStrokeTimingPayload, type DrawingSurface, type PointerTypeCode, type UiLangMeta,
} from '$lib/domain/drawingMetaCodec';
import { extractCoalescedPointerEvents, resolveStylusPointerType } from '$lib/utils/stylusGuard';
import type { LangCode, Point, Stroke } from '$lib/types';

export const MAX_CAPTURE_STROKE_POINTS = 4096;
export const MIN_CAPTURE_POINT_STEP = 6;
const MIN_FINAL_UP_POINT_STEP = 2;
const MAX_DUR = 600_000, MAX_DT = 60_000;

export interface CaptureRect { left: number; top: number; width: number; height: number; }
export interface PointerSampleEvent {
  clientX: number;
  clientY: number;
  pointerId?: number;
  timeStamp?: number;
  pointerType?: string;
  buttons?: number;
  pressure?: number;
  tiltX?: number;
  tiltY?: number;
  twist?: number;
  altitudeAngle?: number;
  type?: string;
  getCoalescedEvents?: () => ReadonlyArray<PointerSampleEvent>;
}
export interface EndStrokeOptions {
  rect?: CaptureRect | null;
  appendFinalPoint?: boolean;
  force?: boolean;
}
export interface CapturedStrokeRecord {
  startMs: number;
  endMs: number;
  gapMs: number;
  dt: number[];
  pointerType: PointerTypeCode;
  pressure?: number[];
  tiltX?: number[];
  tiltY?: number[];
}
export interface CaptureStateSnapshot {
  strokes: CapturedStrokeRecord[];
  undoCount: number;
  clearCount: number;
  accumulatedDrawMs: number;
  pointerType: PointerTypeCode;
  canvasCssW: number;
  dpr10: number;
}

const clampInt = (v: number, min: number, max: number): number => {
  if (!Number.isFinite(v)) return min;
  const r = Math.round(v);
  return r < min ? min : r > max ? max : r;
};
const nowTs = (): number => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());
const eventTs = (e: PointerSampleEvent): number => (typeof e.timeStamp === 'number' && Number.isFinite(e.timeStamp) && e.timeStamp > 0 ? e.timeStamp : nowTs());
const sampleTs = (ev: PointerSampleEvent, parent: PointerSampleEvent): number =>
  typeof ev.timeStamp === 'number' && Number.isFinite(ev.timeStamp) && ev.timeStamp > 0 ? ev.timeStamp : eventTs(parent);
const qPressure = (v: number | undefined): number => (typeof v === 'number' && Number.isFinite(v) ? clampInt(v * 1000, 0, 1000) : 0);
const qTilt = (v: number | undefined): number => (typeof v === 'number' && Number.isFinite(v) ? clampInt(v, -90, 90) : 0);

export function resolveSquareMeetRect(rect: CaptureRect): CaptureRect {
  const w = Math.max(1, rect.width), h = Math.max(1, rect.height);
  if (Math.abs(w - h) <= 1) return { left: rect.left, top: rect.top, width: w, height: h };
  const side = Math.min(w, h);
  return { left: rect.left + (w - side) * 0.5, top: rect.top + (h - side) * 0.5, width: side, height: side };
}

export function clientToBoxPoint(clientX: number, clientY: number, rect: CaptureRect): Point {
  const sq = resolveSquareMeetRect(rect);
  return [
    Math.round(Math.max(0, Math.min(BOX_SIZE, ((clientX - sq.left) / sq.width) * BOX_SIZE)) * 10) / 10,
    Math.round(Math.max(0, Math.min(BOX_SIZE, ((clientY - sq.top) / sq.height) * BOX_SIZE)) * 10) / 10,
  ];
}

function getCoalescedSamples(e: PointerSampleEvent): ReadonlyArray<PointerSampleEvent> {
  return extractCoalescedPointerEvents(e);
}

const cloneRec = (r: CapturedStrokeRecord): CapturedStrokeRecord => ({
  startMs: r.startMs, endMs: r.endMs, gapMs: r.gapMs, dt: [...r.dt], pointerType: r.pointerType,
  ...(r.pressure ? { pressure: [...r.pressure] } : {}),
  ...(r.tiltX ? { tiltX: [...r.tiltX] } : {}),
  ...(r.tiltY ? { tiltY: [...r.tiltY] } : {}),
});

export class StrokeCaptureSession {
  private committed: CapturedStrokeRecord[] = [];
  private undoCount = 0;
  private clearCount = 0;
  private accumulatedDrawMs = 0;
  private visitFirstDownMs: number | null = null;
  private visitLastEndMs: number | null = null;
  private pointerType: PointerTypeCode = 'unknown';
  private canvasCssW = 0;
  private dpr10 = 0;

  private activePointerId: number | null = null;
  private activePoints: Stroke | null = null;
  private activeRect: CaptureRect | null = null;
  private activeTimes: number[] = [];
  private activePressures: number[] = [];
  private activeTiltXs: number[] = [];
  private activeTiltYs: number[] = [];
  private activePointerType: PointerTypeCode = 'unknown';
  private activeStartMs = 0;
  private activeLastMs = 0;
  private activeGapMs = 0;
  private prevVisitFirstDownMs: number | null = null;
  private prevPointerType: PointerTypeCode = 'unknown';

  get activeStroke(): Stroke | null { return this.activePoints; }
  get isDrawing(): boolean { return this.activePointerId !== null; }

  private clearActive(): void {
    this.activePointerId = null; this.activePoints = null; this.activeRect = null;
    this.activeTimes = []; this.activePressures = []; this.activeTiltXs = []; this.activeTiltYs = [];
    this.activePointerType = 'unknown'; this.activeStartMs = 0; this.activeLastMs = 0; this.activeGapMs = 0;
    this.prevVisitFirstDownMs = null; this.prevPointerType = 'unknown';
  }

  reset(snapshot?: CaptureStateSnapshot | null): void {
    this.clearActive(); this.visitFirstDownMs = null; this.visitLastEndMs = null;
    if (snapshot) {
      this.committed = snapshot.strokes.map(cloneRec);
      this.undoCount = clampInt(snapshot.undoCount, 0, 255);
      this.clearCount = clampInt(snapshot.clearCount, 0, 255);
      this.accumulatedDrawMs = clampInt(snapshot.accumulatedDrawMs, 0, MAX_DUR);
      this.pointerType = normalizePointerType(snapshot.pointerType);
      this.canvasCssW = clampInt(snapshot.canvasCssW, 0, 65_535);
      this.dpr10 = clampInt(snapshot.dpr10, 0, 255);
    } else {
      this.committed = []; this.undoCount = 0; this.clearCount = 0; this.accumulatedDrawMs = 0;
      this.pointerType = 'unknown'; this.canvasCssW = 0; this.dpr10 = 0;
    }
  }

  beginStroke(e: PointerSampleEvent, rect: CaptureRect, dpr?: number): Stroke | null {
    if (this.activePointerId !== null) return null;
    const samples = getCoalescedSamples(e);
    const first = samples[0] ?? e;
    const t = sampleTs(first, e);
    const ptr = resolveStylusPointerType(e) === 'pen' || resolveStylusPointerType(first) === 'pen'
      ? 'pen'
      : resolveStylusPointerType(e);
    this.prevVisitFirstDownMs = this.visitFirstDownMs;
    this.prevPointerType = this.pointerType;
    if (rect.width > 0) this.canvasCssW = clampInt(rect.width, 0, 65_535);
    const resolvedDpr = typeof dpr === 'number' && Number.isFinite(dpr) && dpr > 0 ? dpr
      : typeof window !== 'undefined' && typeof window.devicePixelRatio === 'number' ? window.devicePixelRatio : 0;
    if (resolvedDpr > 0) this.dpr10 = clampInt(resolvedDpr * 10, 0, 255);
    if (ptr === 'pen') this.pointerType = 'pen'; else if (ptr !== 'unknown' && this.pointerType !== 'pen') this.pointerType = ptr;
    const prevEnd = this.committed.length > 0 ? this.committed[this.committed.length - 1].endMs : null;
    if (this.visitFirstDownMs === null) this.visitFirstDownMs = t;

    const firstP = typeof first.pressure === 'number' && Number.isFinite(first.pressure) && (first.pressure > 0 || !e.pressure) ? first.pressure : e.pressure;
    const firstTx = typeof first.tiltX === 'number' && Number.isFinite(first.tiltX) && (first.tiltX !== 0 || !e.tiltX) ? first.tiltX : e.tiltX;
    const firstTy = typeof first.tiltY === 'number' && Number.isFinite(first.tiltY) && (first.tiltY !== 0 || !e.tiltY) ? first.tiltY : e.tiltY;

    this.activePointerId = typeof e.pointerId === 'number' ? e.pointerId : 0;
    this.activeRect = rect;
    this.activePoints = [clientToBoxPoint(first.clientX, first.clientY, rect)];
    this.activeTimes = [t];
    this.activePressures = [qPressure(firstP)];
    this.activeTiltXs = [qTilt(firstTx)];
    this.activeTiltYs = [qTilt(firstTy)];
    this.activePointerType = ptr;
    this.activeStartMs = t; this.activeLastMs = t;
    this.activeGapMs = prevEnd !== null ? clampInt(t - prevEnd, 0, MAX_DUR) : 0;

    for (let i = 1; i < samples.length; i++) {
      this.appendSample(samples[i], e, rect);
    }
    return this.activePoints;
  }

  private appendSample(ev: PointerSampleEvent, parent: PointerSampleEvent, rect: CaptureRect): boolean {
    if (!this.activePoints) return false;
    const pt = clientToBoxPoint(ev.clientX, ev.clientY, rect);
    const last = this.activePoints[this.activePoints.length - 1];
    if (Math.hypot(pt[0] - last[0], pt[1] - last[1]) < MIN_CAPTURE_POINT_STEP) return false;
    if (this.activePoints.length >= MAX_CAPTURE_STROKE_POINTS) this.decimateActiveStroke();
    const t = Math.max(this.activeLastMs, sampleTs(ev, parent));
    const rawP = typeof ev.pressure === 'number' && Number.isFinite(ev.pressure) && (ev.pressure > 0 || !parent.pressure) ? ev.pressure : parent.pressure;
    const rawTx = typeof ev.tiltX === 'number' && Number.isFinite(ev.tiltX) && (ev.tiltX !== 0 || !parent.tiltX) ? ev.tiltX : parent.tiltX;
    const rawTy = typeof ev.tiltY === 'number' && Number.isFinite(ev.tiltY) && (ev.tiltY !== 0 || !parent.tiltY) ? ev.tiltY : parent.tiltY;
    this.activePoints.push(pt); this.activeTimes.push(t);
    this.activePressures.push(qPressure(rawP)); this.activeTiltXs.push(qTilt(rawTx)); this.activeTiltYs.push(qTilt(rawTy));
    this.activeLastMs = t;
    return true;
  }

  /**
   * Halves the active stroke buffer in place (keeping index 0, every 2nd point, and the
   * exact current tip endpoint while syncing timestamps/pressure/tilt in lockstep) so an
   * extreme continuous cursive stroke never freezes mid-stroke.
   */
  private decimateActiveStroke(): void {
    const pts = this.activePoints;
    if (!pts || pts.length < 3) return;
    const n = pts.length;
    let w = 0;
    for (let i = 0; i < n; i += 2) {
      pts[w] = pts[i];
      this.activeTimes[w] = this.activeTimes[i];
      this.activePressures[w] = this.activePressures[i];
      this.activeTiltXs[w] = this.activeTiltXs[i];
      this.activeTiltYs[w] = this.activeTiltYs[i];
      w++;
    }
    const last = n - 1;
    if (last % 2 !== 0) {
      pts[w] = pts[last];
      this.activeTimes[w] = this.activeTimes[last];
      this.activePressures[w] = this.activePressures[last];
      this.activeTiltXs[w] = this.activeTiltXs[last];
      this.activeTiltYs[w] = this.activeTiltYs[last];
      w++;
    }
    pts.length = w;
    this.activeTimes.length = w;
    this.activePressures.length = w;
    this.activeTiltXs.length = w;
    this.activeTiltYs.length = w;
  }

  moveStroke(e: PointerSampleEvent, rect: CaptureRect): boolean {
    if (this.activePointerId === null || !this.activePoints) return false;
    if ((typeof e.pointerId === 'number' ? e.pointerId : 0) !== this.activePointerId) return false;
    this.activeRect = rect;
    let changed = false;
    for (const ev of getCoalescedSamples(e)) {
      if (this.appendSample(ev, e, rect)) changed = true;
    }
    return changed;
  }

  discardActiveStroke(): boolean {
    if (this.activePointerId === null && this.activePoints === null) return false;
    if (this.committed.length === 0) {
      this.visitFirstDownMs = this.prevVisitFirstDownMs;
      this.pointerType = this.prevPointerType;
    }
    this.clearActive();
    return true;
  }

  endStroke(
    e?: PointerSampleEvent | null,
    opts?: EndStrokeOptions
  ): { stroke: Stroke; snapshot: CaptureStateSnapshot } | null {
    if (this.activePointerId === null || !this.activePoints) return null;
    if (!opts?.force && e && typeof e.pointerId === 'number' && e.pointerId !== this.activePointerId) return null;

    const shouldAppendFinal =
      opts?.appendFinalPoint ??
      Boolean(e && e.type !== 'pointercancel' && e.type !== 'lostpointercapture');
    const finalRect = opts?.rect ?? this.activeRect;
    if (
      shouldAppendFinal &&
      e &&
      finalRect &&
      typeof e.clientX === 'number' &&
      Number.isFinite(e.clientX) &&
      typeof e.clientY === 'number' &&
      Number.isFinite(e.clientY)
    ) {
      const pt = clientToBoxPoint(e.clientX, e.clientY, finalRect);
      const last = this.activePoints[this.activePoints.length - 1];
      const minStep = this.activePoints.length === 1 ? MIN_FINAL_UP_POINT_STEP : MIN_CAPTURE_POINT_STEP;
      if (Math.hypot(pt[0] - last[0], pt[1] - last[1]) >= minStep) {
        if (this.activePoints.length >= MAX_CAPTURE_STROKE_POINTS) this.decimateActiveStroke();
        const t = Math.max(this.activeLastMs, eventTs(e));
        const prevP = this.activePressures.length > 0 ? this.activePressures[this.activePressures.length - 1] : 0;
        const prevTx = this.activeTiltXs.length > 0 ? this.activeTiltXs[this.activeTiltXs.length - 1] : 0;
        const prevTy = this.activeTiltYs.length > 0 ? this.activeTiltYs[this.activeTiltYs.length - 1] : 0;
        const finalP = typeof e.pressure === 'number' && Number.isFinite(e.pressure) && e.pressure > 0 ? qPressure(e.pressure) : prevP;
        const finalTx = typeof e.tiltX === 'number' && Number.isFinite(e.tiltX) && (e.tiltX !== 0 || prevTx === 0) ? qTilt(e.tiltX) : prevTx;
        const finalTy = typeof e.tiltY === 'number' && Number.isFinite(e.tiltY) && (e.tiltY !== 0 || prevTy === 0) ? qTilt(e.tiltY) : prevTy;
        this.activePoints.push(pt);
        this.activeTimes.push(t);
        this.activePressures.push(finalP);
        this.activeTiltXs.push(finalTx);
        this.activeTiltYs.push(finalTy);
        this.activeLastMs = t;
      }
    }

    const endMs = Math.max(this.activeLastMs, e ? eventTs(e) : this.activeLastMs);
    const n = this.activeTimes.length, dt = new Array<number>(n);
    if (n > 0) { dt[0] = 0; for (let i = 1; i < n; i++) dt[i] = clampInt(this.activeTimes[i] - this.activeTimes[i - 1], 0, MAX_DT); }
    const keepP = this.activePointerType === 'pen' || hasNonTrivialPressure([this.activePressures]);
    const keepT = hasNonZeroTilt([this.activeTiltXs], [this.activeTiltYs]);
    this.committed.push({
      startMs: this.activeStartMs, endMs, gapMs: this.activeGapMs, dt, pointerType: this.activePointerType,
      ...(keepP ? { pressure: [...this.activePressures] } : {}),
      ...(keepT ? { tiltX: [...this.activeTiltXs], tiltY: [...this.activeTiltYs] } : {}),
    });
    this.visitLastEndMs = endMs;
    const stroke = [...this.activePoints];
    this.clearActive();
    return { stroke, snapshot: this.getSnapshot() };
  }

  undo(): CaptureStateSnapshot {
    if (this.committed.length > 0) { this.committed.pop(); this.undoCount = Math.min(255, this.undoCount + 1); }
    return this.getSnapshot();
  }

  clear(): CaptureStateSnapshot {
    const had = this.committed.length > 0 || this.activePoints !== null;
    this.clearActive(); this.committed = [];
    if (had) this.clearCount = Math.min(255, this.clearCount + 1);
    return this.getSnapshot();
  }

  getDrawDurationMs(): number {
    const span = this.visitFirstDownMs !== null && this.visitLastEndMs !== null ? Math.max(0, Math.round(this.visitLastEndMs - this.visitFirstDownMs)) : 0;
    return clampInt(this.accumulatedDrawMs + span, 0, MAX_DUR);
  }

  getSnapshot(): CaptureStateSnapshot {
    return {
      strokes: this.committed.map(cloneRec), undoCount: this.undoCount, clearCount: this.clearCount,
      accumulatedDrawMs: this.getDrawDurationMs(), pointerType: this.pointerType, canvasCssW: this.canvasCssW, dpr10: this.dpr10,
    };
  }
}

export function buildClientDrawingMeta(
  snapshot: CaptureStateSnapshot | null | undefined,
  { surface, uiLang, strokes }: { surface: DrawingSurface; uiLang?: LangCode | UiLangMeta | null; strokes?: ReadonlyArray<Stroke> }
): ClientDrawingMetaPayload {
  const cleanLang = normalizeUiLang(uiLang);
  if (!snapshot) return { surface, ...(cleanLang !== 'unknown' ? { uiLang: cleanLang } : {}) };
  const pointerType = normalizePointerType(snapshot.pointerType);
  const recs = snapshot.strokes;
  const aligned = recs.length > 0 && (!strokes || (recs.length === strokes.length && recs.every((r, i) => r.dt.length === strokes[i].length)));
  let strokesTiming: ClientStrokeTimingPayload[] | undefined;
  if (aligned) {
    const keepP = pointerType === 'pen' || hasNonTrivialPressure(recs.map((r) => r.pressure));
    const keepT = hasNonZeroTilt(recs.map((r) => r.tiltX), recs.map((r) => r.tiltY));
    strokesTiming = recs.map((r, i) => ({
      g: i === 0 ? 0 : clampInt(r.gapMs, 0, MAX_DUR),
      dt: r.dt,
      ...(keepP && r.pressure?.length === r.dt.length ? { p: r.pressure } : {}),
      ...(keepT && r.tiltX?.length === r.dt.length && r.tiltY?.length === r.dt.length ? { tx: r.tiltX, ty: r.tiltY } : {}),
    }));
  }
  return {
    ...(pointerType !== 'unknown' ? { pointerType } : {}),
    surface,
    ...(snapshot.canvasCssW > 0 ? { canvasCssW: snapshot.canvasCssW } : {}),
    ...(snapshot.dpr10 > 0 ? { dpr10: snapshot.dpr10 } : {}),
    ...(snapshot.accumulatedDrawMs > 0 ? { drawDurationMs: snapshot.accumulatedDrawMs } : {}),
    ...(snapshot.undoCount > 0 ? { undoCount: snapshot.undoCount } : {}),
    ...(snapshot.clearCount > 0 ? { clearCount: snapshot.clearCount } : {}),
    ...(cleanLang !== 'unknown' ? { uiLang: cleanLang } : {}),
    ...(strokesTiming ? { strokesTiming } : {}),
  };
}
