import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { formatCount } from '$lib/utils/formatNumber';

describe('formatCount (4-digit myriad comma grouping)', () => {
  it('groups digits every 4 places', () => {
    expect(formatCount(0)).toBe('0');
    expect(formatCount(7)).toBe('7');
    expect(formatCount(999)).toBe('999');
    expect(formatCount(1000)).toBe('1000');
    expect(formatCount(1234)).toBe('1234');
    expect(formatCount(9999)).toBe('9999');
    expect(formatCount(10000)).toBe('1,0000');
    expect(formatCount(12345)).toBe('1,2345');
    expect(formatCount(118912)).toBe('11,8912');
    expect(formatCount(914093)).toBe('91,4093');
    expect(formatCount(12345678)).toBe('1234,5678');
    expect(formatCount(123456789)).toBe('1,2345,6789');
  });

  it('handles negatives, decimals, and nullish values safely', () => {
    expect(formatCount(-12345)).toBe('-1,2345');
    expect(formatCount(914093.8)).toBe('91,4093');
    expect(formatCount(null)).toBe('0');
    expect(formatCount(undefined)).toBe('0');
    expect(formatCount('50944')).toBe('5,0944');
  });
});

describe('Contributors RunCard phrase cleanup', () => {
  it('omits erroneous country flag and stroke count from phrase tiles', () => {
    const src = fs.readFileSync('src/lib/components/RunCard.svelte', 'utf-8');
    expect(src).not.toContain('run-phrase-flag');
    expect(src).not.toContain('run-phrase-strokes');
    expect(src).toContain('appState.openCharModal');
  });
});
