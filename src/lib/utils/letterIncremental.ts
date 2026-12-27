import type { LetterTimeline, LetterToken } from './letterShare';

/**
 * Incremental letter draw-out planning (pure, no DOM).
 *
 * The letter timeline is a flat sequence of stroke "steps". While composing, every edit
 * produces a new timeline; instead of restarting playback from step 1 we diff the old and
 * new token sequences and animate ONLY the changed region (appended / inserted / newly
 * resolved characters). Unchanged characters before and after that region stay fully drawn.
 *
 * Playback state semantics (shared with LetterPaper):
 *  - `tick`: steps with index < tick are visible; step `tick - 1` is the one being drawn.
 *  - `end`:  exclusive step bound of the animated range; tokens starting at or after `end`
 *            are shown fully drawn. `Infinity` means "until the end of the letter" (full replay).
 */
export interface PlaybackToken { sig: string; stepCount: number }
export interface LetterPlaybackState { playing: boolean; tick: number; end: number }
export interface PlaybackDiff {
  prefix: number; suffix: number;
  prevA: number; prevB: number; newA: number; newB: number;
  prevTotal: number; nextTotal: number;
}

export function letterTokenSignature(tok: LetterToken): string {
  return `${tok.kind}|${tok.ch}|${tok.stepCount}|${tok.meta?.id ?? ''}`;
}

export function timelinePlaybackTokens(timeline: LetterTimeline): PlaybackToken[] {
  const out: PlaybackToken[] = [];
  for (const row of timeline.lines) for (const tok of row) out.push({ sig: letterTokenSignature(tok), stepCount: tok.stepCount });
  return out;
}

function stepStarts(tokens: PlaybackToken[]): number[] {
  const starts = [0];
  for (const tok of tokens) starts.push(starts[starts.length - 1] + tok.stepCount);
  return starts;
}

/** Longest common prefix first (so appends never re-match), then longest common suffix of the remainder. */
export function diffPlaybackTokens(prev: PlaybackToken[], next: PlaybackToken[]): PlaybackDiff {
  const max = Math.min(prev.length, next.length);
  let prefix = 0;
  while (prefix < max && prev[prefix].sig === next[prefix].sig) prefix++;
  let suffix = 0;
  while (suffix < max - prefix && prev[prev.length - 1 - suffix].sig === next[next.length - 1 - suffix].sig) suffix++;
  const ps = stepStarts(prev);
  const ns = stepStarts(next);
  return {
    prefix, suffix,
    prevA: ps[prefix], prevB: ps[prev.length - suffix],
    newA: ns[prefix], newB: ns[next.length - suffix],
    prevTotal: ps[prev.length], nextTotal: ns[next.length],
  };
}

/** State for an explicit full replay (Preview / Replay / envelope open). */
export function fullReplayState(): LetterPlaybackState {
  return { playing: true, tick: 1, end: Number.POSITIVE_INFINITY };
}

/**
 * Plan the next playback state after the timeline changed from `prev` to `next`.
 * Only the changed region (merged with any still-running draw-out it touches) is animated.
 */
export function planIncrementalPlayback(
  prev: PlaybackToken[],
  next: PlaybackToken[],
  state: LetterPlaybackState
): LetterPlaybackState {
  const d = diffPlaybackTokens(prev, next);
  const delta = d.newB - d.prevB;
  const mapPos = (pos: number) => (pos < d.prevA ? pos : pos < d.prevB ? d.newA : pos + delta);
  const mapEnd = (pos: number) => (pos <= d.prevA ? pos : pos < d.prevB ? d.newB : pos + delta);
  const hasRegion = d.newB > d.newA;
  const idle: LetterPlaybackState = { playing: false, tick: d.nextTotal, end: d.nextTotal };

  let start: number;
  let end: number;
  if (state.playing) {
    const active = mapPos(Math.max(0, state.tick - 1));
    const curEnd = mapEnd(state.end);
    if (!hasRegion || d.newB < active) {
      // Pure deletion, or a change behind the pen (already drawn): keep the running draw-out.
      start = active; end = curEnd;
    } else if (d.newA <= curEnd) {
      // Touches / overlaps the running draw-out (typing faster than the pen): merge.
      start = Math.min(active, d.newA); end = Math.max(curEnd, d.newB);
    } else {
      // Disjoint later edit: the old draw-out snaps complete, animate only the new region.
      start = d.newA; end = d.newB;
    }
  } else if (hasRegion) {
    start = d.newA; end = d.newB;
  } else {
    return idle;
  }
  if (start >= Math.min(end, d.nextTotal)) return idle;
  return { playing: true, tick: start + 1, end };
}
