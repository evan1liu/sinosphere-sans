import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildLetterTimeline } from '$lib/utils/letterShare';
import {
  diffPlaybackTokens,
  fullReplayState,
  planIncrementalPlayback,
  timelinePlaybackTokens,
  type LetterPlaybackState,
  type PlaybackToken,
} from '$lib/utils/letterIncremental';

const toks = (spec: string): PlaybackToken[] =>
  spec.split(' ').filter(Boolean).map((s) => {
    const [sig, n] = s.split(':');
    return { sig, stepCount: Number(n) };
  });
const IDLE: LetterPlaybackState = { playing: false, tick: 0, end: 0 };

describe('letter incremental draw-out planning', () => {
  it('append 1 char: animates only the new char from the stable prefix end', () => {
    const prev = toks('你:7 好:6');
    const next = toks('你:7 好:6 嗎:13');
    const d = diffPlaybackTokens(prev, next);
    expect(d).toMatchObject({ prefix: 2, suffix: 0, newA: 13, newB: 26 });
    expect(planIncrementalPlayback(prev, next, IDLE)).toEqual({ playing: true, tick: 14, end: 26 });
  });

  it('append multiple chars (paste / IME commit): animates exactly the appended steps', () => {
    const prev = toks('你:7');
    const next = toks('你:7 好:6 嗎:13');
    expect(planIncrementalPlayback(prev, next, IDLE)).toEqual({ playing: true, tick: 8, end: 26 });
  });

  it('typing faster than the pen merges with the running draw-out instead of restarting', () => {
    const prev = toks('你:7 好:6');
    const next = toks('你:7 好:6 嗎:13');
    // Pen is mid-way through 好 (step 10 active) when 嗎 arrives.
    const running = { playing: true, tick: 10, end: 13 };
    expect(planIncrementalPlayback(prev, next, running)).toEqual({ playing: true, tick: 10, end: 26 });
  });

  it('async lookup resolution (fallback -> glyph strokes) animates only that resolved char', () => {
    const prev = toks('你:7 好:6 fallback|嗎:1');
    const next = toks('你:7 好:6 glyph|嗎:13');
    expect(planIncrementalPlayback(prev, next, IDLE)).toEqual({ playing: true, tick: 14, end: 26 });
  });

  it('delete / backspace: nothing re-animates, letter stays fully drawn', () => {
    const prev = toks('你:7 好:6 嗎:13');
    const next = toks('你:7 好:6');
    expect(planIncrementalPlayback(prev, next, IDLE)).toMatchObject({ playing: false });
    // Deleting the char currently being drawn just stops the draw-out cleanly.
    expect(planIncrementalPlayback(prev, next, { playing: true, tick: 20, end: 26 })).toMatchObject({ playing: false });
  });

  it('edit in the middle: only the replaced char animates; the shifted suffix stays drawn', () => {
    const prev = toks('你:7 好:6 嗎:13');
    const next = toks('你:7 們:10 嗎:13');
    const d = diffPlaybackTokens(prev, next);
    expect(d).toMatchObject({ prefix: 1, suffix: 1, newA: 7, newB: 17 });
    expect(planIncrementalPlayback(prev, next, IDLE)).toEqual({ playing: true, tick: 8, end: 17 });
  });

  it('IME replacement of the char being drawn (n -> 你) restarts only that slot', () => {
    const prev = toks('好:6 n:1');
    const next = toks('好:6 你:7');
    expect(planIncrementalPlayback(prev, next, { playing: true, tick: 7, end: 7 })).toEqual({ playing: true, tick: 7, end: 13 });
  });

  it('explicit preview restart replays the full letter from stroke 1 and survives later growth', () => {
    expect(fullReplayState()).toEqual({ playing: true, tick: 1, end: Number.POSITIVE_INFINITY });
    const prev = toks('你:7 好:6');
    const next = toks('你:7 好:6 嗎:13');
    const plan = planIncrementalPlayback(prev, next, { playing: true, tick: 3, end: Number.POSITIVE_INFINITY });
    expect(plan).toEqual({ playing: true, tick: 3, end: Number.POSITIVE_INFINITY });
  });

  it('works on real letter timelines: appending a latin letter keeps the prefix steady', () => {
    const prevTl = buildLetterTimeline('ab');
    const nextTl = buildLetterTimeline('abc');
    const plan = planIncrementalPlayback(timelinePlaybackTokens(prevTl), timelinePlaybackTokens(nextTl), IDLE);
    expect(plan.playing).toBe(true);
    expect(plan.tick).toBe(prevTl.totalSteps + 1);
    expect(plan.end).toBe(nextTl.totalSteps);
    // Unchanged timeline (e.g. kerning refresh) is a no-op.
    expect(planIncrementalPlayback(timelinePlaybackTokens(nextTl), timelinePlaybackTokens(nextTl), IDLE).playing).toBe(false);
  });
});


describe('letter pending glyph rendering contract', () => {
  it('suppresses pending fallback text in LetterPaper and passes pending sets from both editors', () => {
    const root = process.cwd();
    const paper = fs.readFileSync(path.join(root, 'src/lib/components/LetterPaper.svelte'), 'utf8');
    const letter = fs.readFileSync(path.join(root, 'src/lib/components/LetterView.svelte'), 'utf8');
    const personal = fs.readFileSync(path.join(root, 'src/lib/components/PersonalFontLetterStudio.svelte'), 'utf8');
    expect(paper).toContain('pendingChars?: ReadonlySet<string>');
    expect(paper).toContain('pendingChars?.has(tok.ch)');
    expect(paper).toContain('is-loading-glyph');
    expect(paper).toContain('!isLoadingGlyph && !hideMissingDraw');
    expect(letter).toContain('{pendingChars} onDrawMissing=');
    expect(personal).toContain('{activeDurSec} {pendingChars}');
    expect(personal).toContain('isPanSinosphereChar(ch)');
  });
});
