/**
 * Confluence Cloud source client.
 *
 * Two endpoints in play:
 * - Search: CQL via v1 `/wiki/rest/api/search` (v2 has no CQL replacement).
 * - Page fetch: v2 `/wiki/api/v2/pages/{id}?body-format=storage` (per C3 in
 *   `docs/ADO-RULES.md`).
 *
 * Auth is Basic base64(email:token) using an Atlassian API token.
 */

import { z } from 'zod';
import { createEnvLoader } from '#lib/env.js';
import { fetchWithTimeout } from '#lib/fetch.js';
import { error, info, warn } from '#lib/logger.js';
import type { ConfluenceItem } from '#lib/types.js';

const SOURCE_NAME = 'confluence';
const REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_SEARCH_LIMIT = 5;
const KEYWORD_LIMIT = 6;

const env = createEnvLoader(
  z.object({
    CONFLUENCE_BASE_URL: z.string().optional(),
    CONFLUENCE_EMAIL: z.string().optional(),
    CONFLUENCE_TOKEN: z.string().optional(),
    CONFLUENCE_SPACE: z.string().optional(),
  }),
  SOURCE_NAME,
);

type ConfluenceConfig = {
  readonly base: string;
  readonly email: string;
  readonly token: string;
  readonly space: string | undefined;
};

const getConfig = (): ConfluenceConfig | undefined => {
  const e = env();
  if (!e.CONFLUENCE_BASE_URL || !e.CONFLUENCE_EMAIL || !e.CONFLUENCE_TOKEN) {
    return undefined;
  }
  return {
    base: e.CONFLUENCE_BASE_URL.replace(/\/$/, ''),
    email: e.CONFLUENCE_EMAIL,
    token: e.CONFLUENCE_TOKEN,
    space: e.CONFLUENCE_SPACE,
  };
};

const authHeader = (email: string, token: string): string =>
  `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}`;

const SearchResultSchema = z.object({
  results: z
    .array(
      z.object({
        title: z.string().optional(),
        url: z.string().optional(),
        content: z
          .object({
            id: z.string().optional(),
            title: z.string().optional(),
          })
          .optional(),
      }),
    )
    .optional(),
});

const PageV2Schema = z.object({
  body: z
    .object({
      storage: z
        .object({
          value: z.string().optional(),
        })
        .optional(),
    })
    .optional(),
});

const getPageBody = async (id: string, cfg: ConfluenceConfig): Promise<string> => {
  const url = `${cfg.base}/wiki/api/v2/pages/${id}?body-format=storage`;
  const response = await fetchWithTimeout(
    url,
    {
      headers: {
        Authorization: authHeader(cfg.email, cfg.token),
        Accept: 'application/json',
      },
    },
    REQUEST_TIMEOUT_MS,
  );
  if (!response.ok) return '';
  const parsed = PageV2Schema.parse(await response.json());
  return parsed.body?.storage?.value ?? '';
};

/**
 * Keyword search across a Confluence space (or the whole site if
 * `CONFLUENCE_SPACE` is unset).
 *
 * @param keywords - list of keyword tokens extracted from the user's prompt
 * @param opts.limit - max pages to return (default 5)
 * @returns array of shaped `ConfluenceItem`s; empty if Confluence env is not
 *   configured (skipped with a warn log)
 */
export async function search(
  keywords: readonly string[],
  opts: { readonly limit?: number } = {},
): Promise<readonly ConfluenceItem[]> {
  const cfg = getConfig();
  if (!cfg) {
    warn(SOURCE_NAME, 'CONFLUENCE_* env not set, skipping');
    return [];
  }

  const limit = opts.limit ?? DEFAULT_SEARCH_LIMIT;
  const terms = keywords
    .filter(Boolean)
    .slice(0, KEYWORD_LIMIT)
    .map((k) => `text ~ "${k.replace(/"/g, '')}"`)
    .join(' OR ');
  if (!terms) return [];

  const cql = cfg.space
    ? `(${terms}) AND space = "${cfg.space}" AND type = "page"`
    : `(${terms}) AND type = "page"`;

  const url = `${cfg.base}/wiki/rest/api/search?cql=${encodeURIComponent(cql)}&limit=${limit}`;
  const response = await fetchWithTimeout(
    url,
    {
      headers: {
        Authorization: authHeader(cfg.email, cfg.token),
        Accept: 'application/json',
      },
    },
    REQUEST_TIMEOUT_MS,
  );
  if (!response.ok) {
    error(SOURCE_NAME, `search failed (${response.status}): ${await response.text()}`);
    return [];
  }

  const parsed = SearchResultSchema.parse(await response.json());
  const hits = parsed.results ?? [];
  const out: ConfluenceItem[] = [];

  for (const hit of hits) {
    const id = hit.content?.id;
    if (!id) continue;
    const rawBody = await getPageBody(id, cfg);
    out.push({
      source: 'confluence',
      id,
      title: hit.title ?? hit.content?.title ?? '(untitled)',
      // Storage format is XHTML-ish; strip tags for prose. Mermaid inside
      // Confluence code macros survives because we strip tags, not text.
      description: rawBody.replace(/<[^>]+>/g, ' ').slice(0, 4000),
      rawContent: rawBody,
      url: `${cfg.base}/wiki${hit.url ?? ''}`,
    });
  }

  info(SOURCE_NAME, `${out.length} result(s)`);
  return out;
}
