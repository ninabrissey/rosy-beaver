import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Mock the shared generateText helper. Tests verify expandKeywords' own
 * logic (merging, capping, dedup, failure handling) without invoking the
 * real LLM. Mock lives at module scope so vi.mock's factory can reach it.
 */
const generateTextMock = vi.fn();

vi.mock('#pipeline/llm.js', () => ({
  generateText: (system: string, user: string, opts: unknown) =>
    generateTextMock(system, user, opts),
}));

describe('expandKeywords', () => {
  beforeEach(() => {
    generateTextMock.mockReset();
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('merges base + LLM-expanded keywords, splitting multi-word phrases into tokens', async () => {
    // LLMs often return multi-word phrases despite instructions. The parser
    // splits on whitespace so each token can be substring-matched by the
    // ranker; a phrase like "login flow" as a single token would never match
    // text containing just "login" or just "flow" independently.
    generateTextMock.mockResolvedValueOnce({
      markdown: 'authentication\nSSO\nlogin flow\nsession',
      usage: { input_tokens: 0, output_tokens: 0 },
      model: 'mock',
    });

    const { expandKeywords } = await import('#pipeline/expand-keywords.js');
    const result = await expandKeywords('how does auth work', ['auth', 'system']);

    // Base kept as-is (they bypass the parse's stopword/split logic).
    expect(result).toContain('auth');
    expect(result).toContain('system');
    // Single-word expansions kept.
    expect(result).toContain('authentication');
    expect(result).toContain('sso');
    expect(result).toContain('session');
    // Multi-word "login flow" split into individual tokens; phrase form not preserved.
    expect(result).toContain('login');
    expect(result).toContain('flow');
    expect(result).not.toContain('login flow');
    // Base keywords first, expanded after
    expect(result[0]).toBe('auth');
    expect(result[1]).toBe('system');
  });

  it('returns base keywords unchanged when the LLM call throws', async () => {
    generateTextMock.mockRejectedValueOnce(new Error('network error'));

    const { expandKeywords } = await import('#pipeline/expand-keywords.js');
    const result = await expandKeywords('x', ['base1', 'base2']);
    expect(result).toEqual(['base1', 'base2']);
  });

  it('returns base keywords unchanged when the LLM returns an empty response', async () => {
    generateTextMock.mockResolvedValueOnce({
      markdown: '',
      usage: { input_tokens: 0, output_tokens: 0 },
      model: 'mock',
    });

    const { expandKeywords } = await import('#pipeline/expand-keywords.js');
    const result = await expandKeywords('x', ['base1', 'base2']);
    expect(result).toEqual(['base1', 'base2']);
  });

  it('caps combined list at MAX_TOTAL_KEYWORDS (15) with base keywords prioritized', async () => {
    // 20 expansion terms; base has 8. Combined would be 28; cap should give 15 with all 8 base first.
    const expansion = Array.from({ length: 20 }, (_, i) => `expanded${i}`).join('\n');
    generateTextMock.mockResolvedValueOnce({
      markdown: expansion,
      usage: { input_tokens: 0, output_tokens: 0 },
      model: 'mock',
    });

    const base = ['b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7', 'b8'];
    const { expandKeywords } = await import('#pipeline/expand-keywords.js');
    const result = await expandKeywords('x', base);

    expect(result).toHaveLength(15);
    // All 8 base keywords retained
    for (const b of base) expect(result).toContain(b);
    // First 7 expansion terms retained (15 - 8 = 7 slots)
    expect(result).toContain('expanded0');
    expect(result).toContain('expanded6');
    expect(result).not.toContain('expanded7');
  });

  it('dedupes case-insensitively when expansion overlaps with base', async () => {
    generateTextMock.mockResolvedValueOnce({
      markdown: 'Auth\nAUTH\nauth\nlogin',
      usage: { input_tokens: 0, output_tokens: 0 },
      model: 'mock',
    });

    const { expandKeywords } = await import('#pipeline/expand-keywords.js');
    const result = await expandKeywords('x', ['auth']);

    expect(result).toEqual(['auth', 'login']);
  });

  it('strips list-marker prefixes the LLM sometimes emits despite instructions', async () => {
    // Common failure: LLM ignores "no numbering" instruction
    generateTextMock.mockResolvedValueOnce({
      markdown: '1. authentication\n2. login\n- session\n* SSO',
      usage: { input_tokens: 0, output_tokens: 0 },
      model: 'mock',
    });

    const { expandKeywords } = await import('#pipeline/expand-keywords.js');
    const result = await expandKeywords('x', []);

    expect(result).toContain('authentication');
    expect(result).toContain('login');
    expect(result).toContain('session');
    expect(result).toContain('sso');
    // No dangling list markers in the output
    for (const k of result) expect(k).not.toMatch(/^[-*\d.]/);
  });
});
