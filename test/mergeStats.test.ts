import { describe, expect, it } from 'vitest';
import { mergeStatsSnapshot } from '$lib/state/statsMerge';
import type { SiteStats } from '$lib/types';

function makeStats(overrides: Partial<SiteStats> = {}): SiteStats {
  return {
    totalDrawings: 50000,
    totalContributors: 4200,
    uniqueDrawn: 3100,
    coreDrawn: 2400,
    extDrawn: 700,
    onlineNow: 1019,
    regionContributors: { cn: 1000, jp: 900, kr: 500, tw: 900, hk: 400, other: 500 },
    regionDrawings: { cn: 12000, jp: 11000, kr: 6000, tw: 10000, hk: 5000, other: 6000 },
    updatedAt: '2026-12-25T10:20:00.000Z',
    ...overrides,
  };
}

describe('mergeStatsSnapshot', () => {
  it('ignores stale onlineNow when incoming totalDrawings is lower', () => {
    const prev = makeStats({ totalDrawings: 50250, onlineNow: 1019, updatedAt: '2026-12-25T10:20:00.000Z' });
    const stale = makeStats({
      totalDrawings: 49800,
      totalContributors: 4100,
      uniqueDrawn: 3050,
      coreDrawn: 2380,
      extDrawn: 670,
      onlineNow: 337,
      regionContributors: { cn: 950, jp: 880, kr: 490, tw: 880, hk: 390, other: 490 },
      updatedAt: '2026-12-25T10:21:00.000Z',
    });

    const merged = mergeStatsSnapshot(prev, stale);
    expect(merged.onlineNow).toBe(1019);
    expect(merged.totalDrawings).toBe(50250);
    expect(merged.totalContributors).toBe(4200);
    expect(merged.uniqueDrawn).toBe(3100);
    expect(merged.coreDrawn).toBe(2400);
    expect(merged.extDrawn).toBe(700);
    expect(merged.regionContributors?.cn).toBe(1000);
    expect(merged.updatedAt).toBe('2026-12-25T10:20:00.000Z');
  });

  it('ignores stale onlineNow and older updatedAt when incoming updatedAt is strictly older', () => {
    const prev = makeStats({ totalDrawings: 50250, onlineNow: 1019, updatedAt: '2026-12-25T10:20:00.000Z' });
    const stale = makeStats({
      totalDrawings: 50250,
      onlineNow: 337,
      updatedAt: '2026-12-25T10:12:00.000Z',
    });

    const merged = mergeStatsSnapshot(prev, stale);
    expect(merged.onlineNow).toBe(1019);
    expect(merged.updatedAt).toBe('2026-12-25T10:20:00.000Z');
  });

  it('updates onlineNow downward when incoming snapshot is genuinely newer (traffic ebb)', () => {
    const prev = makeStats({ totalDrawings: 50250, onlineNow: 1019, updatedAt: '2026-12-25T10:20:00.000Z' });
    const fresher = makeStats({
      totalDrawings: 50310,
      onlineNow: 840,
      updatedAt: '2026-12-25T10:25:00.000Z',
    });

    const merged = mergeStatsSnapshot(prev, fresher);
    expect(merged.onlineNow).toBe(840);
    expect(merged.totalDrawings).toBe(50310);
    expect(merged.updatedAt).toBe('2026-12-25T10:25:00.000Z');
  });

  it('updates onlineNow downward when totalDrawings is unchanged and updatedAt is >= prev.updatedAt', () => {
    const prev = makeStats({ totalDrawings: 50250, onlineNow: 1019, updatedAt: '2026-12-25T10:20:00.000Z' });
    const fresher = makeStats({
      totalDrawings: 50250,
      onlineNow: 840,
      updatedAt: '2026-12-25T10:22:00.000Z',
    });

    const merged = mergeStatsSnapshot(prev, fresher);
    expect(merged.onlineNow).toBe(840);
    expect(merged.updatedAt).toBe('2026-12-25T10:22:00.000Z');
  });

  it('preserves previous onlineNow when incoming onlineNow is missing or 0 (e.g. POST /api/drawings)', () => {
    const prev = makeStats({ totalDrawings: 50250, onlineNow: 1019, updatedAt: '2026-12-25T10:20:00.000Z' });

    const afterPostMissing = mergeStatsSnapshot(prev, {
      totalDrawings: 50251,
      totalContributors: 4200,
      uniqueDrawn: 3100,
      updatedAt: '2026-12-25T10:20:10.000Z',
    });
    expect(afterPostMissing.onlineNow).toBe(1019);
    expect(afterPostMissing.totalDrawings).toBe(50251);

    const afterZero = mergeStatsSnapshot(afterPostMissing, {
      totalDrawings: 50252,
      onlineNow: 0,
      updatedAt: '2026-12-25T10:20:20.000Z',
    });
    expect(afterZero.onlineNow).toBe(1019);
    expect(afterZero.totalDrawings).toBe(50252);
  });

  it('does not lower onlineNow when incoming snapshot lacks updatedAt after a timestamped snapshot', () => {
    const prev = makeStats({ totalDrawings: 50250, onlineNow: 1019, updatedAt: '2026-12-25T10:20:00.000Z' });
    const untimestamped = makeStats({
      totalDrawings: 50255,
      onlineNow: 337,
      updatedAt: null,
    });

    const merged = mergeStatsSnapshot(prev, untimestamped);
    expect(merged.onlineNow).toBe(1019);
    expect(merged.totalDrawings).toBe(50255);
    expect(merged.updatedAt).toBe('2026-12-25T10:20:00.000Z');
  });
});
