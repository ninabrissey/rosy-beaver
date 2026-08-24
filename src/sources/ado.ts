/**
 * Azure DevOps source client.
 *
 * Exposes `search(keywords)` for the collector. Write operations (creating
 * work items, attaching specs) live in `src/output/ado-writer.ts` — that
 * split reflects the pipeline direction: sources are read-only inputs,
 * writers are the output stage.
 *
 * See `docs/ADO-RULES.md` for the API gotchas this file works around.
 */

import { z } from 'zod';
import { createEnvLoader } from '#lib/env.js';
import { fetchWithTimeout } from '#lib/fetch.js';
import { info } from '#lib/logger.js';
import type { AdoItem } from '#lib/types.js';

const API_VERSION = '7.1';
const SOURCE_NAME = 'ado';
const REQUEST_TIMEOUT_MS = 30_000;
/** R17: batch fetch caps at 200 IDs per request. */
const BATCH_SIZE = 200;
const DEFAULT_SEARCH_LIMIT = 15;
const KEYWORD_LIMIT = 6;

const env = createEnvLoader(
  z.object({
    ADO_ORG: z.string().min(1),
    ADO_PROJECT: z.string().min(1),
    ADO_PAT: z.string().min(1),
  }),
  SOURCE_NAME,
);

/** R1: Basic auth with empty username, PAT as password. */
const authHeader = (pat: string): string => `Basic ${Buffer.from(`:${pat}`).toString('base64')}`;

const AdoWorkItemSchema = z.object({
  id: z.number(),
  fields: z.object({
    'System.Title': z.string(),
    'System.WorkItemType': z.string(),
    'System.Description': z
      .string()
      .nullish()
      .transform((v) => v ?? undefined),
    'System.State': z.string(),
  }),
});

const WiqlResponseSchema = z.object({
  workItems: z.array(z.object({ id: z.number() })).optional(),
});

const BatchResponseSchema = z.object({
  value: z.array(AdoWorkItemSchema).optional(),
});

/** R16: WIQL returns IDs only. Actual field values come from a follow-up GET. */
const runWiqlQuery = async (query: string): Promise<readonly number[]> => {
  const { ADO_ORG, ADO_PROJECT, ADO_PAT } = env();
  const url = `https://dev.azure.com/${ADO_ORG}/${ADO_PROJECT}/_apis/wit/wiql?api-version=${API_VERSION}`;
  const response = await fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers: {
        Authorization: authHeader(ADO_PAT),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ query }),
    },
    REQUEST_TIMEOUT_MS,
  );
  if (!response.ok) {
    throw new Error(
      `[${SOURCE_NAME}] WIQL query failed (${response.status}): ${await response.text()}`,
    );
  }
  const parsed = WiqlResponseSchema.parse(await response.json());
  return (parsed.workItems ?? []).map((w) => w.id);
};

const fetchByIds = async (
  ids: readonly number[],
): Promise<readonly z.infer<typeof AdoWorkItemSchema>[]> => {
  if (ids.length === 0) return [];
  const { ADO_ORG, ADO_PROJECT, ADO_PAT } = env();
  const out: z.infer<typeof AdoWorkItemSchema>[] = [];
  for (let i = 0; i < ids.length; i += BATCH_SIZE) {
    const batch = ids.slice(i, i + BATCH_SIZE);
    const url = `https://dev.azure.com/${ADO_ORG}/${ADO_PROJECT}/_apis/wit/workitems?ids=${batch.join(',')}&api-version=${API_VERSION}`;
    const response = await fetchWithTimeout(
      url,
      { headers: { Authorization: authHeader(ADO_PAT) } },
      REQUEST_TIMEOUT_MS,
    );
    if (!response.ok) {
      throw new Error(
        `[${SOURCE_NAME}] batch fetch failed (${response.status}): ${await response.text()}`,
      );
    }
    const parsed = BatchResponseSchema.parse(await response.json());
    out.push(...(parsed.value ?? []));
  }
  return out;
};

/**
 * Keyword search across ADO work items.
 *
 * WIQL doesn't have a good "text search everywhere" operator, so we OR
 * together `Contains Words` clauses on Title and Description for each keyword.
 *
 * @param keywords - list of keyword tokens extracted from the user's prompt
 * @param opts.limit - max items to return (default 15)
 * @returns array of shaped `AdoItem`s for the collector
 * @throws if the WIQL query or the batch fetch fails
 */
export async function search(
  keywords: readonly string[],
  opts: { readonly limit?: number } = {},
): Promise<readonly AdoItem[]> {
  const { ADO_ORG, ADO_PROJECT } = env();
  const limit = opts.limit ?? DEFAULT_SEARCH_LIMIT;

  const terms = keywords
    .filter(Boolean)
    // R18: escape single quotes by doubling.
    .map((k) => k.replace(/'/g, "''"))
    .slice(0, KEYWORD_LIMIT);

  if (terms.length === 0) return [];

  const clauses = terms
    .flatMap((t) => [
      `[System.Title] Contains Words '${t}'`,
      `[System.Description] Contains Words '${t}'`,
    ])
    .join(' Or ');

  const query = `
    Select [System.Id]
    From WorkItems
    Where [System.TeamProject] = @project And (${clauses})
    Order By [System.ChangedDate] Desc
  `;

  const allIds = await runWiqlQuery(query);
  const ids = allIds.slice(0, limit);
  const items = await fetchByIds(ids);

  const shaped = items.map((item): AdoItem => ({
    source: 'ado',
    id: item.id,
    type: item.fields['System.WorkItemType'],
    title: item.fields['System.Title'],
    description: (item.fields['System.Description'] ?? '').replace(/<[^>]+>/g, ' '),
    state: item.fields['System.State'],
    url: `https://dev.azure.com/${ADO_ORG}/${ADO_PROJECT}/_workitems/edit/${item.id}`,
  }));

  info(SOURCE_NAME, `${shaped.length} result(s)`);
  return shaped;
}
