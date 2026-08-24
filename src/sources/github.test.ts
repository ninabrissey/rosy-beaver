import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('github.search', () => {
  const fetchMock = vi.fn();
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.stubEnv('GITHUB_TOKEN', 'ghp_test');
    vi.stubEnv('GITHUB_REPOS', 'ninabrissey/rosy-beaver');
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    fetchMock.mockReset();
    vi.resetModules();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.unstubAllEnvs();
  });

  it('returns [] when GITHUB_REPOS is empty', async () => {
    vi.stubEnv('GITHUB_REPOS', '');
    vi.resetModules();
    const { search } = await import('#sources/github.js');
    const result = await search([]);
    expect(result).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fetches repo meta, tree, and content for markdown files', async () => {
    const readmeContent = '# Rosy Beaver\n\nAn autonomous robot.';
    fetchMock
      // repo meta
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ default_branch: 'main' }),
        text: async () => '',
      })
      // git tree
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          tree: [
            { path: 'README.md', type: 'blob', size: 500 },
            { path: 'src/index.ts', type: 'blob', size: 100 }, // not markdown, skipped
            { path: 'ARCHITECTURE.md', type: 'blob', size: 800 },
          ],
        }),
        text: async () => '',
      })
      // README content
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          content: Buffer.from(readmeContent, 'utf8').toString('base64'),
          encoding: 'base64',
          html_url: 'https://github.com/ninabrissey/rosy-beaver/blob/main/README.md',
        }),
        text: async () => '',
      })
      // ARCHITECTURE content
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          content: Buffer.from('# Arch', 'utf8').toString('base64'),
          encoding: 'base64',
          html_url: 'https://github.com/ninabrissey/rosy-beaver/blob/main/ARCHITECTURE.md',
        }),
        text: async () => '',
      });

    const { search } = await import('#sources/github.js');
    const result = await search(['rosy']);

    expect(result).toHaveLength(2);
    // README should sort before ARCHITECTURE (priority 0 vs 1)
    expect(result[0]?.title).toBe('ninabrissey/rosy-beaver:README.md');
    expect(result[0]?.rawContent).toContain('An autonomous robot.');
    expect(result[1]?.title).toBe('ninabrissey/rosy-beaver:ARCHITECTURE.md');
  });

  it('skips files larger than MAX_BYTES', async () => {
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ default_branch: 'main' }),
        text: async () => '',
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          tree: [{ path: 'HUGE.md', type: 'blob', size: 300_000 }],
        }),
        text: async () => '',
      });

    const { search } = await import('#sources/github.js');
    const result = await search([]);
    expect(result).toEqual([]);
    // Only 2 fetches — no content fetch since file was filtered out
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('skips repo when repo meta lookup fails', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 404,
      json: async () => ({}),
      text: async () => 'not found',
    });

    const { search } = await import('#sources/github.js');
    const result = await search([]);
    expect(result).toEqual([]);
  });
});
