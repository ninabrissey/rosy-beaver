import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Mocks are declared at module scope so `vi.mock` factories can reach them.
 * Reset in beforeEach so each test starts clean.
 */
const listChildrenMock = vi.fn();
const getContentMock = vi.fn();

/** Fake Graph client — tracks calls, routes by URL suffix. */
const fakeClient = {
  api: (url: string) => ({
    top: () => fakeClient.api(url),
    select: () => fakeClient.api(url),
    responseType: () => fakeClient.api(url),
    get: async () => {
      if (url.endsWith('/drive/root/children')) return listChildrenMock();
      if (url.includes('/drive/items/')) return getContentMock(url);
      throw new Error(`unexpected url: ${url}`);
    },
  }),
};

vi.mock('@azure/identity', () => ({
  ClientSecretCredential: class {
    async getToken(): Promise<{ token: string; expiresOnTimestamp: number }> {
      return { token: 'fake-token', expiresOnTimestamp: Date.now() + 3600_000 };
    }
  },
}));

vi.mock('@microsoft/microsoft-graph-client', () => ({
  Client: {
    initWithMiddleware: () => fakeClient,
  },
}));

describe('sharepoint.search', () => {
  beforeEach(() => {
    vi.stubEnv('MICROSOFT_TENANT_ID', 'tenant-guid');
    vi.stubEnv('MICROSOFT_CLIENT_ID', 'client-guid');
    vi.stubEnv('MICROSOFT_CLIENT_SECRET', 'client-secret');
    vi.stubEnv('SHAREPOINT_SITE_ID', 'host.sharepoint.com,site-guid,web-guid');
    listChildrenMock.mockReset();
    getContentMock.mockReset();
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('returns [] when any required env var is missing', async () => {
    vi.stubEnv('MICROSOFT_CLIENT_SECRET', '');
    vi.resetModules();
    const { search } = await import('#sources/sharepoint.js');
    const result = await search(['x']);
    expect(result).toEqual([]);
    expect(listChildrenMock).not.toHaveBeenCalled();
  });

  it('lists site drive items and returns shaped SharePointItems for textual files', async () => {
    listChildrenMock.mockResolvedValueOnce({
      value: [
        {
          id: 'item-1',
          name: 'design.md',
          webUrl: 'https://host.sharepoint.com/sites/foo/design.md',
          file: { mimeType: 'text/markdown' },
        },
      ],
    });
    // getContent uses arraybuffer response for both textual + PDF paths.
    const encoded = new TextEncoder().encode('# Design\n\nDam detection uses shoreline diffing.');
    getContentMock.mockResolvedValueOnce(encoded.buffer);

    const { search } = await import('#sources/sharepoint.js');
    const result = await search(['dam']);

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      source: 'sharepoint',
      id: 'item-1',
      title: 'design.md',
      mimeType: 'text/markdown',
      url: 'https://host.sharepoint.com/sites/foo/design.md',
    });
    expect(result[0]?.description).toContain('shoreline diffing');
    expect(result[0]?.rawContent).toContain('# Design');
  });

  it('filters out folders and unreadable extensions', async () => {
    listChildrenMock.mockResolvedValueOnce({
      value: [
        { id: 'f1', name: 'subfolder', folder: {} }, // folders excluded
        { id: 'f2', name: 'image.png', file: { mimeType: 'image/png' } }, // no matching suffix
        { id: 'f3', name: 'readme.md', file: { mimeType: 'text/markdown' } },
      ],
    });
    getContentMock.mockResolvedValueOnce(new TextEncoder().encode('hello').buffer);

    const { search } = await import('#sources/sharepoint.js');
    const result = await search(['x']);

    expect(result).toHaveLength(1);
    expect(result[0]?.title).toBe('readme.md');
    // Only one content fetch — folders and .png were skipped before fetching.
    expect(getContentMock).toHaveBeenCalledTimes(1);
  });

  it('returns [] if the site list call fails (source fails silently, run continues)', async () => {
    listChildrenMock.mockRejectedValueOnce(new Error('403 Forbidden'));

    const { search } = await import('#sources/sharepoint.js');
    const result = await search(['x']);
    expect(result).toEqual([]);
  });

  it('continues past a per-item fetch failure', async () => {
    listChildrenMock.mockResolvedValueOnce({
      value: [
        { id: 'a', name: 'good.md', file: { mimeType: 'text/markdown' } },
        { id: 'b', name: 'broken.md', file: { mimeType: 'text/markdown' } },
      ],
    });
    getContentMock
      .mockResolvedValueOnce(new TextEncoder().encode('good content').buffer)
      .mockRejectedValueOnce(new Error('500 Server Error'));

    const { search } = await import('#sources/sharepoint.js');
    const result = await search(['x']);

    // Both items returned; the broken one just has empty content.
    expect(result).toHaveLength(2);
    expect(result[0]?.rawContent).toContain('good content');
    expect(result[1]?.rawContent).toBe('');
  });
});
