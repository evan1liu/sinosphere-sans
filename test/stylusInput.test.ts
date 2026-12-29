import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from 'svelte/compiler';
import { describe, expect, it } from 'vitest';
import { readIndexCss } from './helpers/readCss';
import {
  MAX_CAPTURE_STROKE_POINTS,
  StrokeCaptureSession,
  buildClientDrawingMeta,
  clientToBoxPoint,
} from '$lib/utils/strokeCapture';
import { validateAndNormalizeStrokes } from '$lib/domain/strokeGeometry';
import { decodeStrokesPayload, encodeStrokesBlob } from '$lib/domain/strokeCodec';
import { decodeDrawingMeta, encodeDrawingMeta, sanitizeDrawingMeta } from '$lib/domain/drawingMetaCodec';
import {
  decodePhraseMetaBlob,
  decodePhraseStrokesBlob,
  encodePhraseMetaBlob,
  encodePhraseStrokesBlob,
  normalizePhraseStrokes,
} from '$lib/domain/phraseCodec';
import { sanitizePhraseStrokes } from '$lib/server/phraseAtlas';
import {
  PALM_REJECT_WINDOW_MS,
  StylusPointerGuard,
  attachDrawingSurfaceGuards,
  extractCoalescedPointerEvents,
  isPenPhysicallyInContact,
  resolveStylusPointerType,
  trySetPointerCapture,
} from '$lib/utils/stylusGuard';
import type { Point, Stroke } from '$lib/types';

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

    const indexCss = readIndexCss(ROOT);
    expect(indexCss).toMatch(/\.canvas-ink-svg\s*\{[^}]*pointer-events:\s*none/);
    const phrasesCss = fs.readFileSync(path.join(ROOT, 'src/lib/styles/phrases.css'), 'utf8');
    expect(phrasesCss).toMatch(/\.phrase-paper-frame\s*\{[^}]*touch-action:\s*none/);
    expect(phrasesCss).toMatch(/\.phrase-paper-frame\s*\{[^}]*-webkit-touch-callout:\s*none/);
    expect(phrasesCss).toMatch(/\.phrase-paper-canvas\s*\{[^}]*-webkit-user-select:\s*none/);
    const quickCss = fs.readFileSync(path.join(ROOT, 'src/lib/styles/quickDraw.css'), 'utf8');
    expect(quickCss).toMatch(/\.quick-draw-canvas\s*\{[^}]*-webkit-touch-callout:\s*none/);
  });

  it('captures continuous 1-stroke 1,200-pt cursive characters & 5,000-pt extreme strokes without ever freezing mid-stroke (#3113)', () => {
    expect(MAX_CAPTURE_STROKE_POINTS).toBe(4096);

    // Helper generating a continuous serpentine cursive trajectory inside RECT (every step >= 7.5 CSS px >= 20 box units)
    const sampleCursiveClientPt = (i: number): [number, number] => {
      const rowSteps = 40;
      const row = Math.floor(i / rowSteps);
      const col = i % rowSteps;
      const u = row % 2 === 0 ? col / (rowSteps - 1) : 1 - col / (rowSteps - 1);
      const x = 32 + u * 296;
      const y = 32 + (row % 30) * 10;
      return [x, y];
    };

    // 1. 1-stroke 1,200-point continuous cursive character (一筆書 / 草書)
    const cap1200 = new StrokeCaptureSession();
    const [sx0, sy0] = sampleCursiveClientPt(0);
    cap1200.beginStroke({ pointerId: 1, pointerType: 'pen', clientX: sx0, clientY: sy0, timeStamp: 1000, pressure: 0.4, tiltX: 12, tiltY: -18 }, RECT, 2);
    for (let i = 1; i < 1200; i++) {
      const [cx, cy] = sampleCursiveClientPt(i);
      cap1200.moveStroke({
        pointerId: 1, pointerType: 'pen', clientX: cx, clientY: cy, timeStamp: 1000 + i * 5,
        pressure: 0.35 + (i % 40) * 0.01, tiltX: 12 + (i % 7) - 3, tiltY: -18 + (i % 5) - 2,
      }, RECT);
    }
    const [ex0, ey0] = sampleCursiveClientPt(1199);
    const res1200 = cap1200.endStroke({ pointerId: 1, pointerType: 'pen', clientX: ex0, clientY: ey0, timeStamp: 1000 + 1199 * 5 }, { rect: RECT, appendFinalPoint: true })!;
    expect(res1200.stroke).toHaveLength(1200);
    expect(res1200.stroke[0]).toEqual(clientToBoxPoint(sx0, sy0, RECT));
    expect(res1200.stroke[1199]).toEqual(clientToBoxPoint(ex0, ey0, RECT));

    const val1200 = validateAndNormalizeStrokes([res1200.stroke]);
    expect(val1200.ok).toBe(true);
    if (val1200.ok) {
      expect(val1200.normalized[0]).toHaveLength(1200);
      expect(decodeStrokesPayload(encodeStrokesBlob(val1200.normalized))).toEqual(val1200.normalized);
    }

    const clientMeta1200 = buildClientDrawingMeta(res1200.snapshot, { surface: 'session', uiLang: 'zh-TW', strokes: [res1200.stroke] });
    expect(clientMeta1200.strokesTiming?.[0].dt).toHaveLength(1200);
    expect(clientMeta1200.strokesTiming?.[0].p).toHaveLength(1200);
    const k1Meta1200 = sanitizeDrawingMeta(clientMeta1200, [res1200.stroke], { cfCountry: 'TW' });
    expect(decodeDrawingMeta(encodeDrawingMeta(k1Meta1200))).toEqual(k1Meta1200);

    // 2. Extreme 1-stroke 5,000-point continuous cursive stroke -> smooth 2x in-place decimation, pen NEVER freezes
    const cap5000 = new StrokeCaptureSession();
    const [sx5, sy5] = sampleCursiveClientPt(0);
    cap5000.beginStroke({ pointerId: 2, pointerType: 'pen', clientX: sx5, clientY: sy5, timeStamp: 2000, pressure: 0.45, tiltX: 15, tiltY: -10 }, RECT, 2);
    for (let i = 1; i < 5000; i++) {
      const [cx, cy] = sampleCursiveClientPt(i);
      cap5000.moveStroke({
        pointerId: 2, pointerType: 'pen', clientX: cx, clientY: cy, timeStamp: 2000 + i * 4,
        pressure: 0.3 + ((i * 7) % 60) * 0.01, tiltX: 10 + (i % 11), tiltY: -20 + (i % 9),
      }, RECT);
    }
    const finalTipX = 350, finalTipY = 350;
    const res5000 = cap5000.endStroke(
      { pointerId: 2, pointerType: 'pen', clientX: finalTipX, clientY: finalTipY, timeStamp: 2000 + 5000 * 4, pressure: 0.55, tiltX: 18, tiltY: -12 },
      { rect: RECT, appendFinalPoint: true }
    )!;
    const n5 = res5000.stroke.length;
    expect(n5).toBeGreaterThan(2000);
    expect(n5).toBeLessThanOrEqual(MAX_CAPTURE_STROKE_POINTS);
    expect(res5000.stroke[0]).toEqual(clientToBoxPoint(sx5, sy5, RECT));
    expect(res5000.stroke[n5 - 1]).toEqual(clientToBoxPoint(finalTipX, finalTipY, RECT));

    const timing5 = res5000.snapshot.strokes[0];
    expect(timing5.dt).toHaveLength(n5);
    expect(timing5.pressure).toHaveLength(n5);
    expect(timing5.tiltX).toHaveLength(n5);
    expect(timing5.tiltY).toHaveLength(n5);
    expect(timing5.dt[0]).toBe(0);
    expect(timing5.dt.reduce((sum, d) => sum + d, 0)).toBe(5000 * 4);

    const val5000 = validateAndNormalizeStrokes([res5000.stroke]);
    expect(val5000.ok).toBe(true);
    if (val5000.ok) {
      expect(decodeStrokesPayload(encodeStrokesBlob(val5000.normalized))).toEqual(val5000.normalized);
    }
    const clientMeta5000 = buildClientDrawingMeta(res5000.snapshot, { surface: 'quick_draw', uiLang: 'ja', strokes: [res5000.stroke] });
    const k1Meta5000 = sanitizeDrawingMeta(clientMeta5000, [res5000.stroke], { cfCountry: 'JP' });
    expect(decodeDrawingMeta(encodeDrawingMeta(k1Meta5000))).toEqual(k1Meta5000);

    // 3. Exact boundary: hitting 4,096 points during moveStroke still appends a distant pointerup final tip
    const capBoundary = new StrokeCaptureSession();
    capBoundary.beginStroke({ pointerId: 3, pointerType: 'pen', clientX: 20, clientY: 20, timeStamp: 100, pressure: 0.5 }, RECT, 2);
    for (let i = 1; i < MAX_CAPTURE_STROKE_POINTS; i++) {
      capBoundary.moveStroke({ pointerId: 3, pointerType: 'pen', clientX: i % 2 === 0 ? 20 : 60, clientY: 20 + (i % 300), timeStamp: 100 + i * 3, pressure: 0.5 }, RECT);
    }
    expect(capBoundary.activeStroke?.length).toBe(MAX_CAPTURE_STROKE_POINTS);
    const boundaryEnd = capBoundary.endStroke({ pointerId: 3, pointerType: 'pen', clientX: 340, clientY: 340, timeStamp: 100 + MAX_CAPTURE_STROKE_POINTS * 3, pressure: 0.6 }, { rect: RECT, appendFinalPoint: true })!;
    expect(boundaryEnd.stroke.length).toBeLessThanOrEqual(MAX_CAPTURE_STROKE_POINTS);
    expect(boundaryEnd.stroke[boundaryEnd.stroke.length - 1]).toEqual(clientToBoxPoint(340, 340, RECT));
    expect(boundaryEnd.snapshot.strokes[0].dt.length).toBe(boundaryEnd.stroke.length);

    // 4. Multi-character continuous cursive phrase: 1,200-pt lossless + 5,000-pt smooth decimation through sanitizePhraseStrokes + S2/K2 codecs
    const makePhrasePts = (count: number): Point[] =>
      Array.from({ length: count }, (_, i): Point => [
        Math.round((20 + (i / Math.max(1, count - 1)) * 720) * 10) / 10,
        Math.round((165 + Math.sin(i * 0.15) * 90) * 10) / 10,
      ]);

    const phrase1200 = sanitizePhraseStrokes([{
      pts: makePhrasePts(1200),
      dt: Array.from({ length: 1200 }, (_, i) => (i === 0 ? 0 : 6)),
      p: Array.from({ length: 1200 }, (_, i) => 400 + (i % 300)),
      tx: Array.from({ length: 1200 }, () => 14),
      ty: Array.from({ length: 1200 }, () => -12),
      gapMs: 0,
      pointerType: 'pen',
    }])!;
    expect(phrase1200).toHaveLength(1);
    expect(phrase1200[0].pts).toHaveLength(1200);
    const normPhrase1200 = normalizePhraseStrokes(phrase1200.map((s) => s.pts), 760, 330);
    expect(decodePhraseStrokesBlob(encodePhraseStrokesBlob(normPhrase1200.strokes))).toEqual(normPhrase1200.strokes);
    const k2Phrase1200 = {
      dir: 'h' as const, pointerType: 'pen' as const, canvasW: 760, canvasH: 330, rawBbox: normPhrase1200.rawBbox,
      strokeGapsMs: [0], dt: [phrase1200[0].dt!], pressure: [phrase1200[0].p!], tiltX: [phrase1200[0].tx!], tiltY: [phrase1200[0].ty!],
      undoCount: 0, clearCount: 0, durationMs: 7194, osFamily: 'ipados', uiLang: 'zh-TW', cfCountry: 'TW',
    };
    expect(decodePhraseMetaBlob(encodePhraseMetaBlob(k2Phrase1200))).toEqual(k2Phrase1200);

    const pts5000 = makePhrasePts(5000);
    const phrase5000 = sanitizePhraseStrokes([{
      pts: pts5000,
      dt: Array.from({ length: 5000 }, (_, i) => (i === 0 ? 0 : 5)),
      p: Array.from({ length: 5000 }, (_, i) => 350 + (i % 400)),
      tx: Array.from({ length: 5000 }, (_, i) => (i % 20) - 10),
      ty: Array.from({ length: 5000 }, (_, i) => 15 - (i % 15)),
      gapMs: 0,
      pointerType: 'pen',
    }])!;
    expect(phrase5000).toHaveLength(1);
    expect(phrase5000[0].pts.length).toBeLessThanOrEqual(4096);
    expect(phrase5000[0].pts[0]).toEqual(pts5000[0]);
    expect(phrase5000[0].pts[phrase5000[0].pts.length - 1]).toEqual(pts5000[4999]);
    expect(phrase5000[0].dt).toHaveLength(phrase5000[0].pts.length);
    expect(phrase5000[0].dt!.reduce((sum, d) => sum + d, 0)).toBe(4999 * 5);
    expect(phrase5000[0].p).toHaveLength(phrase5000[0].pts.length);
    const normPhrase5000 = normalizePhraseStrokes(phrase5000.map((s) => s.pts), 760, 330);
    expect(decodePhraseStrokesBlob(encodePhraseStrokesBlob(normPhrase5000.strokes))).toEqual(normPhrase5000.strokes);
    const k2Phrase5000 = {
      dir: 'h' as const, pointerType: 'pen' as const, canvasW: 760, canvasH: 330, rawBbox: normPhrase5000.rawBbox,
      strokeGapsMs: [0], dt: [phrase5000[0].dt!], pressure: [phrase5000[0].p!], tiltX: [phrase5000[0].tx!], tiltY: [phrase5000[0].ty!],
      undoCount: 0, clearCount: 0, durationMs: 4999 * 5, osFamily: 'ipados', uiLang: 'zh-TW', cfCountry: 'TW',
    };
    expect(decodePhraseMetaBlob(encodePhraseMetaBlob(k2Phrase5000))).toEqual(k2Phrase5000);

    // DoS ceiling still rejects >32,768 total phrase points
    expect(sanitizePhraseStrokes([{ pts: makePhrasePts(32_769) }])).toBeNull();
  });

  it('recovers tilted Apple Pencil first strokes across all failure modes (#3771)', () => {
    // 1. Tilt-aware stylus classification: tilted stylus misreported as `touch` is NEVER palm-suppressed
    const guard = new StylusPointerGuard(PALM_REJECT_WINDOW_MS);
    expect(resolveStylusPointerType({ pointerType: 'touch', tiltX: 28, tiltY: 0 })).toBe('pen');
    expect(resolveStylusPointerType({ pointerType: 'touch', tiltX: 0, tiltY: -22 })).toBe('pen');
    expect(resolveStylusPointerType({ pointerType: 'touch', altitudeAngle: 0.72 })).toBe('pen');
    expect(resolveStylusPointerType({ pointerType: 'touch', tiltX: 0, tiltY: 0, altitudeAngle: Math.PI / 2 })).toBe('touch');
    expect(resolveStylusPointerType({ pointerType: 'touch', tiltX: 0, tiltY: 0, altitudeAngle: 0 })).toBe('touch');

    // Pen hovers via pointerenter -> opens 450ms palm-reject window
    guard.recordPenActivity({ pointerType: 'pen', timeStamp: 1000 }, 1000);
    // Real flat palm touch (tiltX=0, tiltY=0) within 450ms is still strictly suppressed
    expect(guard.onPointerDown({ pointerId: 30, pointerType: 'touch', tiltX: 0, tiltY: 0, timeStamp: 1120 }, 1120)).toEqual({
      action: 'ignore',
      reason: 'palm_suppressed',
    });
    // Tilted stylus misreported as `touch` within 450ms starts cleanly as `pen`
    const tiltedDown = guard.onPointerDown(
      { pointerId: 31, pointerType: 'touch', tiltX: 34, tiltY: -16, pressure: 0.001, timeStamp: 1150 },
      1150
    );
    expect(tiltedDown).toEqual({ action: 'start', pointerId: 31, pointerType: 'pen', prior: 'none', priorPointerId: null });
    expect(guard.onPointerEnd({ pointerId: 31, pointerType: 'touch', tiltX: 34, tiltY: -16, timeStamp: 1200 }, 'up', 1200)).toEqual({
      action: 'commit',
      pointerId: 31,
      pointerType: 'pen',
      appendFinalPoint: true,
    });

    // 2. Hover pen pointermove (buttons=0, pressure=0) NEVER starts a stroke
    const hoverGuard = new StylusPointerGuard(PALM_REJECT_WINDOW_MS);
    expect(isPenPhysicallyInContact({ pointerType: 'pen', buttons: 0, pressure: 0 })).toBe(false);
    expect(isPenPhysicallyInContact({ pointerType: 'pen', buttons: 1, pressure: 0 })).toBe(true);
    expect(isPenPhysicallyInContact({ pointerType: 'pen', buttons: 0, pressure: 0.001 })).toBe(true);
    expect(
      hoverGuard.onPointerMoveDecision(
        { pointerId: 40, pointerType: 'pen', buttons: 0, pressure: 0, tiltX: 35, tiltY: -12, timeStamp: 2000 },
        2000
      )
    ).toEqual({ action: 'ignore' });
    expect(hoverGuard.isActive).toBe(false);
    expect(hoverGuard.lastPenMs).toBe(2000); // hover still keeps palm-reject window warm

    // 3. Missed pointerdown -> active pen pointermove with buttons=1 or pressure>0 recovers full stroke from first coalesced point
    const recCapture = new StrokeCaptureSession();
    const recMove = {
      pointerId: 41,
      pointerType: 'pen',
      buttons: 1,
      pressure: 0.28,
      tiltX: 38,
      tiltY: -14,
      clientX: 180,
      clientY: 180,
      timeStamp: 2058,
      getCoalescedEvents: () => [
        { clientX: 60, clientY: 60, timeStamp: 2050, pressure: 0.001, tiltX: 38, tiltY: -14 },
        { clientX: 120, clientY: 120, timeStamp: 2054, pressure: 0.18, tiltX: 38, tiltY: -14 },
        { clientX: 180, clientY: 180, timeStamp: 2058, pressure: 0.28, tiltX: 38, tiltY: -14 },
      ],
    };
    const recDecision = hoverGuard.onPointerMoveDecision(recMove, 2058);
    expect(recDecision).toEqual({
      action: 'recover_start',
      pointerId: 41,
      pointerType: 'pen',
      prior: 'none',
      priorPointerId: null,
    });
    const startedPts = recCapture.beginStroke(recMove, RECT, 2)!;
    expect(startedPts).toEqual([
      clientToBoxPoint(60, 60, RECT),
      clientToBoxPoint(120, 120, RECT),
      clientToBoxPoint(180, 180, RECT),
    ]);
    // Pressure-only recovery (buttons=0, pressure>0) also recovers when idle
    const pOnlyGuard = new StylusPointerGuard(PALM_REJECT_WINDOW_MS);
    expect(
      pOnlyGuard.onPointerMoveDecision(
        { pointerId: 42, pointerType: 'pen', buttons: 0, pressure: 0.05, tiltX: 30, timeStamp: 2500 },
        2500
      )
    ).toEqual({ action: 'recover_start', pointerId: 42, pointerType: 'pen', prior: 'none', priorPointerId: null });

    // 4. Spurious lostpointercapture while pen still has buttons=1 or pressure>0 does NOT kill the active stroke
    expect(
      hoverGuard.onPointerEnd({ pointerId: 41, pointerType: 'pen', buttons: 1, pressure: 0.3, timeStamp: 2062 }, 'lostcapture', 2062)
    ).toEqual({ action: 'ignore' });
    expect(
      hoverGuard.onPointerEnd({ pointerId: 41, pointerType: 'pen', buttons: 0, pressure: 0.002, timeStamp: 2064 }, 'lostcapture', 2064)
    ).toEqual({ action: 'ignore' });
    expect(hoverGuard.isActive).toBe(true);
    // Subsequent move continues tracking seamlessly
    expect(
      hoverGuard.onPointerMoveDecision({ pointerId: 41, pointerType: 'pen', buttons: 1, pressure: 0.35, timeStamp: 2070 }, 2070)
    ).toEqual({ action: 'move', pointerId: 41, pointerType: 'pen' });
    recCapture.moveStroke({ pointerId: 41, pointerType: 'pen', clientX: 240, clientY: 180, timeStamp: 2070, pressure: 0.35, tiltX: 38, tiltY: -14 }, RECT);
    // Real pointerup ends & commits the full 4-point stroke
    expect(
      hoverGuard.onPointerEnd({ pointerId: 41, pointerType: 'pen', buttons: 0, pressure: 0, timeStamp: 2090 }, 'up', 2090)
    ).toEqual({ action: 'commit', pointerId: 41, pointerType: 'pen', appendFinalPoint: true });
    const recEnded = recCapture.endStroke(
      { pointerId: 41, pointerType: 'pen', clientX: 240, clientY: 180, timeStamp: 2090, pressure: 0 },
      { rect: RECT, appendFinalPoint: true }
    )!;
    expect(recEnded.stroke).toHaveLength(4);
    expect(recEnded.stroke[0]).toEqual(clientToBoxPoint(60, 60, RECT));
    expect(recEnded.stroke[3]).toEqual(clientToBoxPoint(240, 180, RECT));
    // Normal lostpointercapture when pen is NOT physically down (buttons=0, pressure=0 or absent) still commits
    hoverGuard.onPointerDown({ pointerId: 43, pointerType: 'pen', buttons: 1, pressure: 0.4, timeStamp: 2200 }, 2200);
    expect(hoverGuard.onPointerEnd({ pointerId: 43, pointerType: 'pen', timeStamp: 2230 }, 'lostcapture', 2230)).toEqual({
      action: 'commit',
      pointerId: 43,
      pointerType: 'pen',
      appendFinalPoint: false,
    });

    // 5. Low/zero-pressure tilted first contact still captures full visible stroke (never discarded)
    const lowPCap = new StrokeCaptureSession();
    const zeroStart = lowPCap.beginStroke(
      { pointerId: 50, pointerType: 'touch', clientX: 90, clientY: 90, timeStamp: 3000, pressure: 0, tiltX: 42, tiltY: -15 },
      RECT,
      2
    )!;
    expect(zeroStart).toEqual([clientToBoxPoint(90, 90, RECT)]);
    lowPCap.moveStroke(
      { pointerId: 50, pointerType: 'touch', clientX: 210, clientY: 90, timeStamp: 3020, pressure: 0.001, tiltX: 42, tiltY: -15 },
      RECT
    );
    const lowPEnd = lowPCap.endStroke(
      { pointerId: 50, pointerType: 'touch', clientX: 210, clientY: 90, timeStamp: 3040, pressure: 0, tiltX: 42, tiltY: -15 },
      { rect: RECT, appendFinalPoint: true }
    )!;
    expect(lowPEnd.stroke).toHaveLength(2);
    expect(lowPEnd.snapshot.pointerType).toBe('pen');

    // 6. All 4 drawing pads compile cleanly with zero warnings, wire recover_start, and isolate PersonalFontPad CSS & zh-HK QuickDraw region
    for (const rel of [
      'src/lib/components/PersonalFontPad.svelte',
      'src/lib/components/SessionDrawPad.svelte',
      'src/lib/components/PhraseDrawPad.svelte',
      'src/lib/components/QuickDrawGlyphModal.svelte',
    ]) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      expect(compile(src, { filename: path.basename(rel), generate: 'client' }).warnings, `warnings in ${rel}`).toEqual([]);
      expect(src).toContain('onPointerMoveDecision');
      expect(src).toContain("'recover_start'");
      expect(src).toContain('StylusPointerGuard');
      expect(src).toContain('attachDrawingSurfaceGuards');
      expect(src).toContain('onlostpointercapture');
    }
    const pfSrc = fs.readFileSync(path.join(ROOT, 'src/lib/components/PersonalFontPad.svelte'), 'utf8');
    expect(pfSrc).toContain('-webkit-touch-callout: none;');
    expect(pfSrc).toContain('-webkit-user-select: none;');
    expect(pfSrc).toContain('-webkit-tap-highlight-color: transparent;');
    expect(pfSrc).toContain('if (e.target === padEl) onPointerDown(e)');
    const qdSrc = fs.readFileSync(path.join(ROOT, 'src/lib/components/QuickDrawGlyphModal.svelte'), 'utf8');
    expect(qdSrc).toContain("'zh-HK': 'hk'");
  });
});
