import { describe, expect, it } from 'vitest';
import { positionForIndex } from './position';

describe('positionForIndex', () => {
  it('an empty column starts at 0', () => {
    expect(positionForIndex([], 0)).toBe(0);
    expect(positionForIndex([], 5)).toBe(0);
  });

  it('the top goes one before the first card', () => {
    expect(positionForIndex([10, 20], 0)).toBe(9);
  });

  it('the bottom, or any index past it, goes one after the last card', () => {
    expect(positionForIndex([10, 20], 2)).toBe(21);
    expect(positionForIndex([10, 20], 99)).toBe(21);
  });

  it('in between goes halfway', () => {
    expect(positionForIndex([10, 20, 30], 1)).toBe(15);
    expect(positionForIndex([10, 20, 30], 2)).toBe(25);
  });

  it('returns null when two neighbours leave no room, so the caller renumbers', () => {
    const a = 1;
    const b = a + Number.EPSILON;
    expect(positionForIndex([a, b], 1)).toBeNull();
    expect(positionForIndex([5, 5], 1)).toBeNull();
  });
});
