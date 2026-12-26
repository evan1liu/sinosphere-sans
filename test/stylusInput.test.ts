import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from 'svelte/compiler';
import { describe, expect, it } from 'vitest';
import { StrokeCaptureSession } from '$lib/utils/strokeCapture';
import {
  PALM_REJECT_WINDOW_MS,
  StylusPointerGuard,
  attachDrawingSurfaceGuards,
  extractCoalescedPointerEvents,
  trySetPointerCapture,
} from '$lib/utils/stylusGuard';
import type { Stroke } from '$lib/types';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RECT = { left: 0, top: 0, width: 360, height: 360 };

describe('iPadOS Apple Pencil fast writing, palm rejection & coalesced input guards (#3055)', () => {
  it('commits overlapping rapid Apple Pencil strokes without dropping a single stroke or connecting them', () => {
    const guard = new StylusPointerGuard();
    const capture = new StrokeCaptureSession();
    const committed: Stroke[] = [];

    const press = (id: number, x: number, y: number, t: number) => {
      const dec = guard.onPointerDown({ pointerId: id, pointerType: 'pen', timeStamp: t }, t);
      expect(dec.action).toBe('start');
      if (dec.action === 'start' && dec.prior === 'commit') {
        const prev = capture.endStroke(null, { rect: RECT, force: true, appendFinalPoint: false });
        if (prev) committed.push(prev.stroke);
      }
      capture.beginStroke({ pointerId: id, pointerType: 'pen', clientX: x, clientY: y, timeStamp: t, pressure: 0.55 }, RECT, 2);
    };

    // Rapid 12-stroke burst where stroke N+1 lands BEFORE stroke N's pointerup arrives
    for (let i = 0; i < 12; i++) {
      const id = 100 + i;
      const t = 1000 + i * 65;
      press(id, 40 + i * 20, 40, t);
      expect(guard.onPointerMove({ pointerId: id, pointerType: 'pen', timeStamp: t + 18 }, t + 18)).toBe(true);
      capture.moveStroke({ pointerId: id, pointerType: 'pen', clientX: 40 + i * 20, clientY: 220, timeStamp: t + 18, pressure: 0.6 }, RECT);
      if (i > 0) {
        // Delayed pointerup & lostpointercapture from the prior stroke must NOT kill the newly started stroke
        expect(guard.onPointerEnd({ pointerId: id - 1, pointerType: 'pen', timeStamp: t + 22 }, 'up', t + 22).action).toBe('ignore');
        expect(guard.onPointerEnd({ pointerId: id - 1, pointerType: 'pen', timeStamp: t + 23 }, 'lostcapture', t + 23).action).toBe('ignore');
      }
    }
    const lastUp = guard.onPointerEnd({ pointerId: 111, pointerType: 'pen', timeStamp: 1900 }, 'up', 1900);
    expect(lastUp).toEqual({ action: 'commit', pointerId: 111, pointerType: 'pen', appendFinalPoint: true });
    const finalRes = capture.endStroke({ pointerId: 111, pointerType: 'pen', clientX: 260, clientY: 260, timeStamp: 1900 }, { rect: RECT, appendFinalPoint: true });
    if (finalRes) committed.push(finalRes.stroke);

    expect(committed).toHaveLength(12);
    expect(guard.isActive).toBe(false);
    // Verify stroke 0 stayed vertical (never connected diagonally to stroke 1's start x)
    expect(committed[0][0][0]).toBeCloseTo(committed[0][committed[0].length - 1][0], 1);

    // Same pointerId reuse (iPadOS WebKit reusing pointerId=1 across consecutive pen strokes)
    press(1, 50, 50, 2000);
    capture.moveStroke({ pointerId: 1, pointerType: 'pen', clientX: 150, clientY: 50, timeStamp: 2020, pressure: 0.5 }, RECT);
    const reuse = guard.onPointerDown({ pointerId: 1, pointerType: 'pen', timeStamp: 2050 }, 2050);
    expect(reuse).toEqual({ action: 'start', pointerId: 1, pointerType: 'pen', prior: 'commit', priorPointerId: 1 });
    const prevSame = capture.endStroke(null, { rect: RECT, force: true, appendFinalPoint: false })!;
    expect(prevSame.stroke).toHaveLength(2);
    capture.beginStroke({ pointerId: 1, pointerType: 'pen', clientX: 200, clientY: 200, timeStamp: 2050, pressure: 0.5 }, RECT, 2);
    const endSame = guard.onPointerEnd({ pointerId: 1, pointerType: 'pen', timeStamp: 2070 }, 'up', 2070);
    expect(endSame.action).toBe('commit');
    expect(capture.endStroke({ pointerId: 1, pointerType: 'pen', clientX: 240, clientY: 200, timeStamp: 2070 }, { rect: RECT, appendFinalPoint: true })!.stroke).toHaveLength(2);
  });

  it('discards accidental palm touch before Apple Pencil lands and suppresses palm touches for 450ms after Pencil activity', () => {
    const guard = new StylusPointerGuard(PALM_REJECT_WINDOW_MS);
    const capture = new StrokeCaptureSession();

    // Palm-before-Pencil: hand touches glass 50ms before Apple Pencil tip lands
    const palmDown = guard.onPointerDown({ pointerId: 20, pointerType: 'touch', timeStamp: 5000 }, 5000);
    expect(palmDown).toEqual({ action: 'start', pointerId: 20, pointerType: 'touch', prior: 'none', priorPointerId: null });
    capture.beginStroke({ pointerId: 20, pointerType: 'touch', clientX: 300, clientY: 310, timeStamp: 5000 }, RECT, 2);

    const penTakeover = guard.onPointerDown({ pointerId: 21, pointerType: 'pen', timeStamp: 5050 }, 5050);
    expect(penTakeover).toEqual({ action: 'start', pointerId: 21, pointerType: 'pen', prior: 'discard', priorPointerId: 20 });
    expect(capture.discardActiveStroke()).toBe(true);
    capture.beginStroke({ pointerId: 21, pointerType: 'pen', clientX: 80, clientY: 80, timeStamp: 5050, pressure: 0.5 }, RECT, 2);
    // OS cancels the palm touch right after pen lands -> ignored
    expect(guard.onPointerEnd({ pointerId: 20, pointerType: 'touch', timeStamp: 5060 }, 'cancel', 5060).action).toBe('ignore');
    // Second palm touch while pen is active -> suppressed
    expect(guard.onPointerDown({ pointerId: 22, pointerType: 'touch', timeStamp: 5080 }, 5080)).toEqual({ action: 'ignore', reason: 'palm_suppressed' });

    const penEnd = guard.onPointerEnd({ pointerId: 21, pointerType: 'pen', timeStamp: 5100 }, 'up', 5100);
    expect(penEnd.action).toBe('commit');
    const penRes = capture.endStroke({ pointerId: 21, pointerType: 'pen', clientX: 160, clientY: 80, timeStamp: 5100 }, { rect: RECT, appendFinalPoint: true })!;
    expect(penRes.snapshot.strokes).toHaveLength(1);
    expect(penRes.snapshot.pointerType).toBe('pen');
    expect(penRes.snapshot.accumulatedDrawMs).toBe(50); // palm touch did not pollute draw duration

    // Palm touches within 450ms of pen end are suppressed
    expect(guard.onPointerDown({ pointerId: 23, pointerType: 'touch', timeStamp: 5300 }, 5300)).toEqual({ action: 'ignore', reason: 'palm_suppressed' });
    expect(guard.onPointerDown({ pointerId: 24, pointerType: 'touch', timeStamp: 5549 }, 5549)).toEqual({ action: 'ignore', reason: 'palm_suppressed' });

    // Pen hover refreshes suppression window without starting a stroke
    expect(guard.onPointerMove({ pointerId: 25, pointerType: 'pen', timeStamp: 5540 }, 5540)).toBe(false);
    expect(guard.onPointerDown({ pointerId: 26, pointerType: 'touch', timeStamp: 5900 }, 5900)).toEqual({ action: 'ignore', reason: 'palm_suppressed' });

    // Once Pencil has been away >= 450ms, finger writing resumes normally
    const fingerDown = guard.onPointerDown({ pointerId: 27, pointerType: 'touch', timeStamp: 5990 }, 5990);
    expect(fingerDown).toEqual({ action: 'start', pointerId: 27, pointerType: 'touch', prior: 'none', priorPointerId: null });
    // OS pointercancel on touch discards palm/gesture smudge; pointercancel on pen preserves captured stroke
    expect(guard.onPointerEnd({ pointerId: 27, pointerType: 'touch', timeStamp: 6010 }, 'cancel', 6010)).toEqual({ action: 'discard', pointerId: 27, pointerType: 'touch' });

    guard.onPointerDown({ pointerId: 28, pointerType: 'pen', timeStamp: 6100 }, 6100);
    expect(guard.onPointerEnd({ pointerId: 28, pointerType: 'pen', timeStamp: 6140 }, 'cancel', 6140)).toEqual({ action: 'commit', pointerId: 28, pointerType: 'pen', appendFinalPoint: false });
    expect(guard.isActive).toBe(false);
  });

  it('captures fast 1-point dots, final pointerup flick coordinates, and sanitizes Safari coalesced events & setPointerCapture errors', () => {
    const capture = new StrokeCaptureSession();

    // 1. Fast 1-point dot (丶) with zero movement is preserved
    capture.beginStroke({ pointerId: 1, pointerType: 'pen', clientX: 180, clientY: 180, timeStamp: 100, pressure: 0.45 }, RECT, 2);
    const dot = capture.endStroke({ pointerId: 1, pointerType: 'pen', clientX: 180, clientY: 180, timeStamp: 112, pressure: 0 }, { rect: RECT, appendFinalPoint: true })!;
    expect(dot.stroke).toEqual([[500, 500]]);

    // 2. Ultra-fast flick: pointerdown -> pointerup with ZERO pointermove events in between
    capture.beginStroke({ pointerId: 2, pointerType: 'pen', clientX: 100, clientY: 100, timeStamp: 200, pressure: 0.62, tiltX: 14, tiltY: -8 }, RECT, 2);
    const flick = capture.endStroke({ pointerId: 2, pointerType: 'pen', clientX: 114, clientY: 120, timeStamp: 209, pressure: 0, tiltX: 0, tiltY: 0 }, { rect: RECT, appendFinalPoint: true })!;
    expect(flick.stroke).toHaveLength(2);
    expect(flick.stroke[1][0]).toBeGreaterThan(flick.stroke[0][0]);
    expect(flick.stroke[1][1]).toBeGreaterThan(flick.stroke[0][1]);
    // Pressure & tilt inherited cleanly instead of spiking to Safari's pointerup 0
    expect(flick.snapshot.strokes[1].pressure).toEqual([620, 620]);
    expect(flick.snapshot.strokes[1].tiltX).toEqual([14, 14]);

    // 3. Coalesced event sanitization: drops bogus (0,0) & NaN, appends lagging parent tail, handles throws
    const sanitized = extractCoalescedPointerEvents({
      clientX: 200, clientY: 200,
      getCoalescedEvents: () => [
        { clientX: 0, clientY: 0 },
        { clientX: Number.NaN, clientY: 150 },
        { clientX: 180, clientY: 180 },
      ],
    });
    expect(sanitized.map((p) => [p.clientX, p.clientY])).toEqual([[180, 180], [200, 200]]);
    expect(extractCoalescedPointerEvents({
      clientX: 120, clientY: 140,
      getCoalescedEvents: () => { throw new Error('Safari coalesced failure'); },
    }).map((p) => [p.clientX, p.clientY])).toEqual([[120, 140]]);

    // 4. Throwing setPointerCapture never aborts stroke capture
    const throwingEl = {
      setPointerCapture() { throw new DOMException('InvalidStateError'); },
    } as unknown as Element;
    expect(trySetPointerCapture(throwingEl, 42)).toBe(false);

    // 5. attachDrawingSurfaceGuards attaches non-passive touch & gesture blockers and cleans up
    const listeners = new Map<string, { fn: EventListener; passive?: boolean }>();
    const fakeTarget = {
      addEventListener(type: string, fn: EventListener, opts?: AddEventListenerOptions) { listeners.set(type, { fn, passive: opts?.passive }); },
      removeEventListener(type: string) { listeners.delete(type); },
    } as unknown as EventTarget;
    const detach = attachDrawingSurfaceGuards(fakeTarget);
    expect([...listeners.keys()].sort()).toEqual(['gesturechange', 'gesturestart', 'touchmove', 'touchstart']);
    for (const { fn, passive } of listeners.values()) {
      expect(passive).toBe(false);
      let prevented = false;
      fn({ cancelable: true, preventDefault() { prevented = true; } } as Event);
      expect(prevented).toBe(true);
    }
    detach();
    expect(listeners.size).toBe(0);
  });

  it('wires stylus guards, non-passive touch blockers, CSS Scribble shields & zero-warning Svelte compilation across all 3 pads', () => {
    for (const rel of [
      'src/lib/components/SessionDrawPad.svelte',
      'src/lib/components/QuickDrawGlyphModal.svelte',
      'src/lib/components/PhraseDrawPad.svelte',
    ]) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      expect(compile(src, { filename: path.basename(rel), generate: 'client' }).warnings, `warnings in ${rel}`).toEqual([]);
      expect(src).toContain('StylusPointerGuard');
      expect(src).toContain('attachDrawingSurfaceGuards');
      expect(src).toContain('trySetPointerCapture');
      expect(src).toContain('onlostpointercapture');
      expect(src).toContain("addEventListener('pointerup'");
      expect(src).toContain("addEventListener('pointercancel'");
      expect(src).toContain("addEventListener('blur'");
    }

    const indexCss = fs.readFileSync(path.join(ROOT, 'src/lib/styles/index.css'), 'utf8');
    expect(indexCss).toMatch(/\.canvas-ink-svg\s*\{[^}]*pointer-events:\s*none/);
    const phrasesCss = fs.readFileSync(path.join(ROOT, 'src/lib/styles/phrases.css'), 'utf8');
    expect(phrasesCss).toMatch(/\.phrase-paper-frame\s*\{[^}]*touch-action:\s*none/);
    expect(phrasesCss).toMatch(/\.phrase-paper-frame\s*\{[^}]*-webkit-touch-callout:\s*none/);
    expect(phrasesCss).toMatch(/\.phrase-paper-canvas\s*\{[^}]*-webkit-user-select:\s*none/);
    const quickCss = fs.readFileSync(path.join(ROOT, 'src/lib/styles/quickDraw.css'), 'utf8');
    expect(quickCss).toMatch(/\.quick-draw-canvas\s*\{[^}]*-webkit-touch-callout:\s*none/);
  });
});
