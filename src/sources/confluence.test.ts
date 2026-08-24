import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('confluence.search', () => {
  const fetchMock = vi.fn();
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.stubEnv('CONFLUENCE_BASE_URL', 'https://test.atlassian.net');
    vi.stubEnv('CONFLUENCE_EMAIL', 'test@example.com');
    vi.stubEnv('CONFLUENCE_TOKEN', 'test-token');
    vi.stubEnv('CONFLUENCE_SPACE', 'ENG');
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    fetchMock.mockReset();
    vi.resetModules();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.unstubAllEnvs();
  });

  it('returns [] when config is missing', async () => {
    vi.stubEnv('CONFLUENCE_TOKEN', '');
    vi.resetModules();
    const { search } = await import('#sources/confluence.js');
    const result = await search(['x']);
    expect(result).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('runs a CQL query then fetches each page body via v2', async () => {
    fetchMock
      // CQL search response
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          results: [
            {
              title: 'Design Notes',
              url: '/spaces/ENG/pages/12345/Design+Notes',
              content: { id: '12345', title: 'Design Notes' },
            },
          ],
        }),
        text: async () => '',
      })
      // v2 page fetch response
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          body: { storage: { value: '<p>Some prose about dam detection.</p>' } },
        }),
        text: async () => '',
      });

    const { search } = await import('#sources/confluence.js');
    const result = await search(['dam']);

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      source: 'confluence',
      id: '12345',
      title: 'Design Notes',
    });
    // HTML tags stripped from description
    expect(result[0]?.description).toContain('Some prose about dam detection.');
    expect(result[0]?.description).not.toContain('<p>');
    // rawContent preserves original storage format
    expect(result[0]?.rawContent).toContain('<p>');
  });

  it('composes CQL with space filter when CONFLUENCE_SPACE is set', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ results: [] }),
      text: async () => '',
    });

    const { search } = await import('#sources/confluence.js');
    await search(['dam']);

    const url = fetchMock.mock.calls[0]?.[0] as string;
    const decodedCql = decodeURIComponent(url.split('cql=')[1]?.split('&')[0] ?? '');
    expect(decodedCql).toContain('space = "ENG"');
    expect(decodedCql).toContain('type = "page"');
  });

  it('returns [] if the search API fails', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: async () => ({}),
      text: async () => 'server error',
    });

    const { search } = await import('#sources/confluence.js');
    const result = await search(['x']);
    expect(result).toEqual([]);
  });
});
