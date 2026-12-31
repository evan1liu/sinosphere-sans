import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();

describe('Contributors RunCard phrase cleanup & modal click (#3387)', () => {
  it('omits erroneous country flags and stroke counts on phrase tiles in RunCard', () => {
    const src = readFileSync(resolve(root, 'src/lib/components/RunCard.svelte'), 'utf8');
    expect(src).not.toContain('run-phrase-flag');
    expect(src).not.toContain('run-phrase-strokes');
    expect(src).not.toContain('{p.strokes.length}');
    expect(src).not.toContain('p.flags');
  });

  it('removes dead .run-phrase-flag and .run-phrase-strokes CSS rules', () => {
    const css = readFileSync(resolve(root, 'src/lib/styles/history.css'), 'utf8');
    expect(css).not.toContain('.run-phrase-flag');
    expect(css).not.toContain('.run-phrase-strokes');
  });

  it('opens universal floating character modal from RunCard single chars and phrase chars', () => {
    const src = readFileSync(resolve(root, 'src/lib/components/RunCard.svelte'), 'utf8');
    expect(src).toContain('appState.openCharModal(item.char');
    expect(src).toContain('appState.openCharModal(ch)');
    expect(src).toContain('isInspectableChar(ch)');
    expect(src).toContain('formatCount(run.charCount)');
  });

  it('distinguishes grouped QuickDraw single-character bursts from /play rounds', () => {
    const src = readFileSync(resolve(root, 'src/lib/components/RunCard.svelte'), 'utf8');
    expect(src).toContain('{#if !run.sessionId}');
    expect(src).toContain('run-quick-draw-badge');
    expect(src).toContain("t(dict, 'quickDrawGroupLabel')");
  });
});
