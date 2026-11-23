import { describe, expect, it } from 'vitest';
import { TABS } from './app.js';

describe('TABS', () => {
  it('matches the bottom tab bar order in the spec', () => {
    expect(TABS.map((t) => t.label)).toEqual(['Today', 'Timeline', 'Blocks', 'Analysis', 'More']);
  });
});
