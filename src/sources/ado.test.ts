import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('ado.search', () => {
  const fetchMock = vi.fn();
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.stubEnv('ADO_ORG', 'test-org');
    vi.stubEnv('ADO_PROJECT', 'test-proj');
    vi.stubEnv('ADO_PAT', 'test-pat');
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    fetchMock.mockReset();
    // Reset module cache so the memoized env loader picks up stubbed env
    vi.resetModules();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.unstubAllEnvs();
  });

  it('returns [] when keywords are empty', async () => {
    const { search } = await import('#sources/ado.js');
    const result = await search([]);
    expect(result).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('runs a WIQL query then fetches items by id and shapes them', async () => {
    fetchMock
      // WIQL response — returns work item IDs
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ workItems: [{ id: 42 }, { id: 43 }] }),
        text: async () => '',
      })
      // Batch fetch response — returns full items
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          value: [
            {
              id: 42,
              fields: {
                'System.Title': 'First',
                'System.WorkItemType': 'Bug',
                'System.Description': '<p>An issue</p>',
                'System.State': 'New',
              },
            },
            {
              id: 43,
              fields: {
                'System.Title': 'Second',
                'System.WorkItemType': 'Feature',
                'System.Description': null,
                'System.State': 'Active',
              },
            },
          ],
        }),
        text: async () => '',
      });

    const { search } = await import('#sources/ado.js');
    const result = await search(['costmap']);

    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({
      source: 'ado',
      id: 42,
      type: 'Bug',
      title: 'First',
      state: 'New',
    });
    // Description HTML tags stripped
    expect(result[0]?.description).toContain('An issue');
    expect(result[0]?.description).not.toContain('<p>');
    // Null description normalized to empty
    expect(result[1]?.description).toBe('');
    // URL includes org/project
    expect(result[0]?.url).toBe('https://dev.azure.com/test-org/test-proj/_workitems/edit/42');
  });

  it('throws on WIQL failure', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: async () => ({}),
      text: async () => 'server error',
    });

    const { search } = await import('#sources/ado.js');
    await expect(search(['x'])).rejects.toThrow(/WIQL query failed/);
  });

  it('escapes single quotes in keywords (R18)', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ workItems: [] }),
      text: async () => '',
    });

    const { search } = await import('#sources/ado.js');
    await search(["it's"]);

    const wiqlCall = fetchMock.mock.calls[0];
    const body = JSON.parse((wiqlCall?.[1] as { body: string }).body) as { query: string };
    expect(body.query).toContain("it''s");
  });
});
