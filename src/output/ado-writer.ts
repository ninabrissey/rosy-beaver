/**
 * ADO output writer.
 *
 * Creates a draft work item and attaches the generated spec as `spec.md`.
 * Split from the ADO source client because the pipeline direction is:
 * sources are read-only inputs, writers are the output stage.
 *
 * Also exposes `createWorkItem` for the seed script to reuse.
 *
 * See `docs/ADO-RULES.md` for the API gotchas this file works around.
 */

import { z } from 'zod';
import { createEnvLoader } from '#lib/env.js';
import { fetchWithTimeout } from '#lib/fetch.js';
import type { AdoDraftResult } from '#lib/types.js';

const API_VERSION = '7.1';
const SOURCE_NAME = 'ado-writer';
const REQUEST_TIMEOUT_MS = 30_000;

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

/**
 * R7: `System.Description` renders HTML. Convert plain text to minimal HTML
 * so paragraphs and line breaks survive.
 */
const toHtml = (text: string): string => {
  if (!text) return '';
  const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return escaped
    .split(/\n{2,}/)
    .map((p) => `<p>${p.replace(/\n/g, '<br/>')}</p>`)
    .join('');
};

const CreatedWorkItemSchema = z.object({
  id: z.number(),
  url: z.string(),
});

const AttachmentSchema = z.object({
  url: z.string(),
});

/** Options for `createWorkItem`. */
export type CreateWorkItemOptions = {
  readonly title: string;
  readonly description?: string;
  readonly type?: string;
  readonly tags?: readonly string[];
  /** API URL of the parent work item; used to establish Hierarchy-Reverse (R12). */
  readonly parentApiUrl?: string;
};

/** Result of a `createWorkItem` call. */
export type CreatedWorkItem = {
  readonly id: number;
  readonly apiUrl: string;
  readonly url: string;
};

/**
 * Create a work item of the given type. Reused by the seed script.
 *
 * @param opts - title, description, type, tags, optional parent link
 * @returns the created work item's numeric ID plus its API URL (for parent
 *   linking) and display URL
 * @throws if ADO rejects the create
 */
export async function createWorkItem(opts: CreateWorkItemOptions): Promise<CreatedWorkItem> {
  const { ADO_ORG, ADO_PROJECT, ADO_PAT } = env();
  const type = opts.type ?? 'Issue';

  // R3: type goes in URL with a $ prefix; URL-encode names with spaces.
  // R4: content-type is application/json-patch+json.
  const url = `https://dev.azure.com/${ADO_ORG}/${ADO_PROJECT}/_apis/wit/workitems/$${encodeURIComponent(type)}?api-version=${API_VERSION}`;

  const patch: Array<Record<string, unknown>> = [
    // R6: title max 255 chars.
    { op: 'add', path: '/fields/System.Title', value: opts.title.slice(0, 255) },
  ];
  if (opts.description) {
    patch.push({ op: 'add', path: '/fields/System.Description', value: toHtml(opts.description) });
  }
  if (opts.tags && opts.tags.length > 0) {
    // R8: tags are one semicolon-separated string, not an array.
    patch.push({ op: 'add', path: '/fields/System.Tags', value: opts.tags.join('; ') });
  }
  if (opts.parentApiUrl) {
    // R12: Hierarchy-Reverse = child -> parent. R13: needs parent's API URL.
    patch.push({
      op: 'add',
      path: '/relations/-',
      value: { rel: 'System.LinkTypes.Hierarchy-Reverse', url: opts.parentApiUrl },
    });
  }

  const response = await fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers: {
        Authorization: authHeader(ADO_PAT),
        'Content-Type': 'application/json-patch+json',
      },
      body: JSON.stringify(patch),
    },
    REQUEST_TIMEOUT_MS,
  );
  if (!response.ok) {
    throw new Error(
      `[${SOURCE_NAME}] createWorkItem (${type}) failed (${response.status}): ${await response.text()}`,
    );
  }
  const created = CreatedWorkItemSchema.parse(await response.json());
  return {
    id: created.id,
    apiUrl: created.url,
    url: `https://dev.azure.com/${ADO_ORG}/${ADO_PROJECT}/_workitems/edit/${created.id}`,
  };
}

/** Options for `createDraft`. */
export type CreateDraftOptions = {
  readonly title: string;
  readonly markdown: string;
  readonly type?: string;
};

/**
 * Create a draft-spec work item and attach the spec markdown as `spec.md`.
 *
 * Three-call sequence:
 * 1. POST work item (in a Proposed-category state per R9)
 * 2. POST attachment (`spec.md`)
 * 3. PATCH work item to add the `AttachedFile` relation
 *
 * @param opts - title, markdown body, optional work-item type (default Issue)
 * @returns the new work item's ID and display URL
 * @throws if any of the three ADO calls fails
 */
export async function createDraft(opts: CreateDraftOptions): Promise<AdoDraftResult> {
  const { ADO_ORG, ADO_PROJECT, ADO_PAT } = env();
  const type = opts.type ?? 'Issue';

  // Phase 1: create the work item with a placeholder description.
  const created = await createWorkItem({
    title: opts.title,
    description: 'Draft spec generated by rosy-beaver. See attached spec.md for full content.',
    type,
    tags: ['rosy-beaver', 'draft-spec'],
  });

  // Phase 2: upload the attachment.
  const uploadUrl = `https://dev.azure.com/${ADO_ORG}/${ADO_PROJECT}/_apis/wit/attachments?fileName=spec.md&api-version=${API_VERSION}`;
  const uploadResponse = await fetchWithTimeout(
    uploadUrl,
    {
      method: 'POST',
      headers: {
        Authorization: authHeader(ADO_PAT),
        'Content-Type': 'application/octet-stream',
      },
      body: opts.markdown,
    },
    REQUEST_TIMEOUT_MS,
  );
  if (!uploadResponse.ok) {
    throw new Error(
      `[${SOURCE_NAME}] attachment upload failed (${uploadResponse.status}): ${await uploadResponse.text()}`,
    );
  }
  const attachment = AttachmentSchema.parse(await uploadResponse.json());

  // Phase 3: link the attachment to the work item.
  const linkUrl = `https://dev.azure.com/${ADO_ORG}/${ADO_PROJECT}/_apis/wit/workitems/${created.id}?api-version=${API_VERSION}`;
  const linkPatch = [
    {
      op: 'add',
      path: '/relations/-',
      value: {
        rel: 'AttachedFile',
        url: attachment.url,
        attributes: { comment: 'Generated spec (markdown)' },
      },
    },
  ];
  const linkResponse = await fetchWithTimeout(
    linkUrl,
    {
      method: 'PATCH',
      headers: {
        Authorization: authHeader(ADO_PAT),
        'Content-Type': 'application/json-patch+json',
      },
      body: JSON.stringify(linkPatch),
    },
    REQUEST_TIMEOUT_MS,
  );
  if (!linkResponse.ok) {
    throw new Error(
      `[${SOURCE_NAME}] attach-link failed (${linkResponse.status}): ${await linkResponse.text()}`,
    );
  }

  return { id: created.id, url: created.url };
}
