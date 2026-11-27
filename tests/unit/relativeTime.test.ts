import { describe, expect, it } from 'vitest';

import { relativeTime } from '../../src/shared/relativeTime';

const NOW = Date.UTC(2023, 10, 14, 12, 0, 0);
const ago = (seconds: number): string => relativeTime(NOW / 1000 - seconds, NOW);

describe('relativeTime', () => {
  it('says dates the way people do, in British English', () => {
    expect(ago(5)).toBe('5 seconds ago');
    expect(ago(60 * 5)).toBe('5 minutes ago');
    expect(ago(3600 * 2)).toBe('2 hours ago');
    expect(ago(86_400)).toBe('yesterday');
    expect(ago(86_400 * 3)).toBe('3 days ago');
    expect(ago(86_400 * 14)).toBe('2 weeks ago');
    expect(ago(86_400 * 60)).toBe('2 months ago');
    expect(ago(86_400 * 800)).toBe('2 years ago');
  });

  it('reads a moment in the future as "in ..."', () => {
    expect(ago(-3600)).toBe('in 1 hour');
  });
});
