import { describe, expect, it } from 'vitest';
import { extractKeywords } from '#pipeline/collect.js';

describe('extractKeywords', () => {
  it('returns [] for empty input', () => {
    expect(extractKeywords('')).toEqual([]);
  });

  it('lowercases and dedupes', () => {
    expect(extractKeywords('Alpha alpha ALPHA beta')).toEqual(['alpha', 'beta']);
  });

  it('drops stopwords and short tokens', () => {
    // "the" and "for" are stopwords; "of" is under length 3; "spec" is a stopword
    expect(extractKeywords('spec for the costmap layer of nav2')).toEqual([
      'costmap',
      'layer',
      'nav2',
    ]);
  });

  it('caps at 8 keywords', () => {
    const words = 'alpha beta gamma delta epsilon zeta eta theta iota kappa';
    expect(extractKeywords(words)).toHaveLength(8);
  });

  it('splits on non-alphanumeric boundaries', () => {
    expect(extractKeywords('foo.bar/baz-qux')).toEqual(['foo', 'bar', 'baz-qux']);
  });
});
