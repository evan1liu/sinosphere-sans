/**
 * Shared stylus / Apple Pencil pointer arbitration, palm rejection, coalesced-event
 * sanitization, and iPadOS Safari gesture guards for all drawing pads [R268, R325].
 */

export type StylusPointerType = 'mouse' | 'touch' | 'pen' | 'unknown';

/** Window after stylus activity during which accidental palm touches are suppressed. */
export const PALM_REJECT_WINDOW_MS = 450;

export interface GuardPointerLike {
  pointerId?: number;
  pointerType?: string;
  button?: number;
  buttons?: number;
  pressure?: number;
  tiltX?: number;
  tiltY?: number;
  twist?: number;
  altitudeAngle?: number;
  timeStamp?: number;
  type?: string;
}

export interface CoalescedPointEventLike {
  clientX: number;
  clientY: number;
  getCoalescedEvents?: () => ReadonlyArray<CoalescedPointEventLike>;
}

export type PointerDownDecision =
  | { action: 'ignore'; reason: 'non_primary_mouse' | 'palm_suppressed' | 'busy' }
  | { action: 'start'; pointerId: number; pointerType: StylusPointerType; prior: 'none' | 'commit' | 'discard'; priorPointerId: number | null };

export type PointerMoveDecision =
  | { action: 'ignore' }
  | { action: 'move'; pointerId: number; pointerType: StylusPointerType }
  | { action: 'recover_start'; pointerId: number; pointerType: StylusPointerType; prior: 'none' | 'commit' | 'discard'; priorPointerId: number | null };

export type PointerEndKind = 'up' | 'cancel' | 'lostcapture' | 'blur';

export type PointerEndDecision =
  | { action: 'ignore' }
  | { action: 'commit'; pointerId: number; pointerType: StylusPointerType; appendFinalPoint: boolean }
  | { action: 'discard'; pointerId: number; pointerType: StylusPointerType };

export const normalizeStylusPointerType = (raw: string | undefined): StylusPointerType =>
  raw === 'mouse' || raw === 'touch' || raw === 'pen' ? raw : 'unknown';

/**
 * Classifies pointer type with stylus tilt/altitude awareness so a tilted Apple Pencil
 * contact misreported as `touch` is never rejected as an accidental palm touch [R268].
 */
export function resolveStylusPointerType(e?: GuardPointerLike | null): StylusPointerType {
  if (!e) return 'unknown';
  const raw = normalizeStylusPointerType(e.pointerType);
  if (raw === 'pen') return 'pen';
  const hasTiltX = typeof e.tiltX === 'number' && Number.isFinite(e.tiltX) && Math.abs(e.tiltX) > 0;
  const hasTiltY = typeof e.tiltY === 'number' && Number.isFinite(e.tiltY) && Math.abs(e.tiltY) > 0;
  const hasAltitude =
    typeof e.altitudeAngle === 'number' &&
    Number.isFinite(e.altitudeAngle) &&
    e.altitudeAngle > 0 &&
    e.altitudeAngle < Math.PI / 2 - 0.01;
  if (hasTiltX || hasTiltY || hasAltitude) return 'pen';
  return raw;
}

/**
 * True only when the stylus tip is physically touching the glass (primary button down or
 * positive tip pressure); strictly false during Apple Pencil Hover (`buttons === 0`, `pressure <= 0`).
 */
export function isPenPhysicallyInContact(e?: GuardPointerLike | null): boolean {
  if (!e) return false;
  if (typeof e.buttons === 'number' && Number.isFinite(e.buttons) && (e.buttons & 1) !== 0) return true;
  if (typeof e.pressure === 'number' && Number.isFinite(e.pressure) && e.pressure > 0) return true;
  return false;
}

export function getEventTimestamp(e?: { timeStamp?: number } | null): number {
  if (e && typeof e.timeStamp === 'number' && Number.isFinite(e.timeStamp) && e.timeStamp > 0) return e.timeStamp;
  return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
}

/**
 * Safely reads `getCoalescedEvents()` on Safari/iPadOS: catches exceptions, filters
 * non-finite or bogus `(0, 0)` coalesced points when parent is away from origin, and
 * appends the parent tip coordinate if coalesced events lag behind it.
 */
export function extractCoalescedPointerEvents<T extends CoalescedPointEventLike>(e: T): T[] {
  const parentFinite = Number.isFinite(e.clientX) && Number.isFinite(e.clientY);
  const parentFar = parentFinite && Math.hypot(e.clientX, e.clientY) > 16;
  if (typeof e.getCoalescedEvents === 'function') {
    try {
      const raw = e.getCoalescedEvents();
      if (raw && raw.length > 0) {
        const valid: T[] = [];
        for (let i = 0; i < raw.length; i++) {
          const ev = raw[i] as T;
          if (!ev || !Number.isFinite(ev.clientX) || !Number.isFinite(ev.clientY)) continue;
          if (parentFar && ev.clientX === 0 && ev.clientY === 0) continue;
          valid.push(ev);
        }
        if (valid.length > 0) {
          const last = valid[valid.length - 1];
          if (parentFinite && Math.hypot(e.clientX - last.clientX, e.clientY - last.clientY) > 0.5) valid.push(e);
          return valid;
        }
      }
    } catch { /* ignore Safari getCoalescedEvents exceptions */ }
  }
  return parentFinite ? [e] : [];
}

/** Wraps `setPointerCapture` in try/catch so rapid Apple Pencil lift never aborts stroke start. */
export function trySetPointerCapture(el: Element | null | undefined, pointerId: number): boolean {
  if (!el || typeof el.setPointerCapture !== 'function') return false;
  try { el.setPointerCapture(pointerId); return true; } catch { return false; }
}

/** Safely releases capture when a newer pointer takes over. */
export function tryReleasePointerCapture(el: Element | null | undefined, pointerId: number): void {
  if (!el || typeof el.releasePointerCapture !== 'function') return;
  try {
    if (typeof el.hasPointerCapture !== 'function' || el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId);
  } catch { /* ignore */ }
}

/**
 * Attaches non-passive touch & gesture `preventDefault()` listeners directly on a drawing
 * surface so iPadOS Safari Scribble, double-tap zoom, and scroll cannot swallow fast strokes.
 */
export function attachDrawingSurfaceGuards(el: EventTarget | null | undefined): () => void {
  if (!el || typeof el.addEventListener !== 'function') return () => {};
  const block = (e: Event) => { if (e.cancelable) e.preventDefault(); };
  const opts: AddEventListenerOptions = { passive: false };
  for (const type of ['touchstart', 'touchmove', 'gesturestart', 'gesturechange']) el.addEventListener(type, block, opts);
  return () => {
    for (const type of ['touchstart', 'touchmove', 'gesturestart', 'gesturechange']) el.removeEventListener(type, block);
  };
}

/**
 * Pure pointer arbitration & palm-rejection state machine shared across all drawing pads.
 */
export class StylusPointerGuard {
  private activeId: number | null = null;
  private activeType: StylusPointerType = 'unknown';
  private lastPenActivityMs = -Infinity;
  private readonly palmRejectMs: number;

  constructor(palmRejectMs = PALM_REJECT_WINDOW_MS) {
    this.palmRejectMs = Math.max(0, palmRejectMs);
  }

  get activePointerId(): number | null { return this.activeId; }
  get activePointerType(): StylusPointerType { return this.activeType; }
  get isActive(): boolean { return this.activeId !== null; }
  get lastPenMs(): number { return this.lastPenActivityMs; }

  recordPenActivity(input: string | GuardPointerLike | null | undefined, nowMs?: number): void {
    const ptrType =
      typeof input === 'string' || input == null
        ? normalizeStylusPointerType(input ?? undefined)
        : resolveStylusPointerType(input);
    const ts =
      typeof nowMs === 'number' && Number.isFinite(nowMs)
        ? nowMs
        : typeof input === 'object' && input !== null
          ? getEventTimestamp(input)
          : getEventTimestamp(null);
    if (ptrType === 'pen' && Number.isFinite(ts) && ts > this.lastPenActivityMs) {
      this.lastPenActivityMs = ts;
    }
  }

  resetActive(): void { this.activeId = null; this.activeType = 'unknown'; }
  resetAll(): void { this.resetActive(); this.lastPenActivityMs = -Infinity; }

  onPointerDown(e: GuardPointerLike, nowMs = getEventTimestamp(e)): PointerDownDecision {
    const ptrType = resolveStylusPointerType(e);
    const ptrId = typeof e.pointerId === 'number' ? e.pointerId : 0;
    if (ptrType === 'mouse' && typeof e.button === 'number' && e.button !== 0) {
      return { action: 'ignore', reason: 'non_primary_mouse' };
    }
    if (ptrType === 'pen') {
      this.recordPenActivity('pen', nowMs);
      const priorPointerId = this.activeId;
      const prior: 'none' | 'commit' | 'discard' =
        priorPointerId === null ? 'none' : this.activeType === 'touch' ? 'discard' : 'commit';
      this.activeId = ptrId;
      this.activeType = 'pen';
      return { action: 'start', pointerId: ptrId, pointerType: 'pen', prior, priorPointerId };
    }
    if (ptrType === 'touch') {
      if (this.activeId !== null) return { action: 'ignore', reason: this.activeType === 'pen' ? 'palm_suppressed' : 'busy' };
      const delta = nowMs - this.lastPenActivityMs;
      if (this.lastPenActivityMs !== -Infinity && delta > -5000 && delta < this.palmRejectMs) {
        return { action: 'ignore', reason: 'palm_suppressed' };
      }
      this.activeId = ptrId;
      this.activeType = 'touch';
      return { action: 'start', pointerId: ptrId, pointerType: 'touch', prior: 'none', priorPointerId: null };
    }
    if (this.activeId !== null) return { action: 'ignore', reason: 'busy' };
    this.activeId = ptrId;
    this.activeType = ptrType;
    return { action: 'start', pointerId: ptrId, pointerType: ptrType, prior: 'none', priorPointerId: null };
  }

  onPointerMove(e: GuardPointerLike, nowMs = getEventTimestamp(e)): boolean {
    if (resolveStylusPointerType(e) === 'pen') this.recordPenActivity('pen', nowMs);
    if (this.activeId === null) return false;
    return (typeof e.pointerId === 'number' ? e.pointerId : 0) === this.activeId;
  }

  /**
   * Move handler that also recovers from iPadOS WebKit's hover -> tilted-contact race where
   * `pointerdown` is dropped and active stylus `pointermove` arrives while the tip is down.
   * Strictly ignores Apple Pencil Hover (`buttons === 0 && (!pressure || pressure <= 0)`).
   */
  onPointerMoveDecision(e: GuardPointerLike, nowMs = getEventTimestamp(e)): PointerMoveDecision {
    const ptrType = resolveStylusPointerType(e);
    if (ptrType === 'pen') this.recordPenActivity('pen', nowMs);
    const ptrId = typeof e.pointerId === 'number' ? e.pointerId : 0;
    if (this.activeId !== null && ptrId === this.activeId) {
      return { action: 'move', pointerId: this.activeId, pointerType: this.activeType };
    }
    if ((this.activeId === null || this.activeType === 'touch') && ptrType === 'pen' && isPenPhysicallyInContact(e)) {
      const start = this.onPointerDown(e, nowMs);
      if (start.action === 'start') {
        return {
          action: 'recover_start',
          pointerId: start.pointerId,
          pointerType: start.pointerType,
          prior: start.prior,
          priorPointerId: start.priorPointerId,
        };
      }
    }
    return { action: 'ignore' };
  }

  onPointerEnd(e: GuardPointerLike | null | undefined, kind: PointerEndKind, nowMs = getEventTimestamp(e)): PointerEndDecision {
    if (resolveStylusPointerType(e) === 'pen') this.recordPenActivity('pen', nowMs);
    if (this.activeId === null) return { action: 'ignore' };
    if (kind !== 'blur' && e && typeof e.pointerId === 'number' && e.pointerId !== this.activeId) return { action: 'ignore' };

    // iPadOS Safari can fire a spurious `lostpointercapture` immediately after a tilted
    // stylus touchdown while the tip is still physically pressing the glass; keep tracking
    // and let `pointerup`/`pointercancel`/`blur` end the stroke cleanly.
    if (kind === 'lostcapture' && this.activeType === 'pen' && isPenPhysicallyInContact(e)) {
      this.recordPenActivity('pen', nowMs);
      return { action: 'ignore' };
    }

    const pointerId = this.activeId, pointerType = this.activeType;
    if (pointerType === 'pen') this.recordPenActivity('pen', nowMs);
    this.activeId = null;
    this.activeType = 'unknown';

    if (kind === 'cancel' || kind === 'blur') {
      return pointerType === 'touch'
        ? { action: 'discard', pointerId, pointerType }
        : { action: 'commit', pointerId, pointerType, appendFinalPoint: false };
    }
    return { action: 'commit', pointerId, pointerType, appendFinalPoint: kind === 'up' };
  }
}
