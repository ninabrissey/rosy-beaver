/**
 * SharePoint Online source client (Microsoft Graph).
 *
 * Auth: Entra (Azure AD) app-only via ClientSecretCredential — headless,
 * direct analog to Drive's service account. See `notes/microsoft-setup.md`
 * for the app registration walkthrough (personal + enterprise flavors).
 *
 * Permissioning: app is registered with `Sites.Selected` (not
 * `Sites.Read.All`), so it has zero access by default. Each SharePoint site
 * owner explicitly grants read via a Graph POST — see step 6.5 of the
 * walkthrough. This matches enterprise least-privilege posture.
 *
 * Search strategy: list the site's default document library and let
 * `collect.ts` rank locally by keyword hits. Mirrors `drive.ts` — simpler
 * and more predictable than Graph search for the POC's single-site scope.
 * If we ever need multi-site or large-library search, swap to Graph
 * `/search/query` with `entityTypes: ['driveItem']`.
 *
 * Content extraction (v1): reuse `pdf-parse` by asking Graph to convert
 * non-native files (docx/xlsx/pptx) to PDF via `?format=pdf` on the drive
 * item content endpoint. Textual formats (.md/.txt) fetched directly.
 * TODO: measure token count vs per-type handlers (mammoth for docx, xlsx
 * for excel). PDF-convert wins on code simplicity but may waste tokens on
 * PDF layout artifacts — reassess after real data.
 *
 * Enterprise swap: replace `ClientSecretCredential` with
 * `ClientCertificateCredential` (same @azure/identity package) when the
 * client tenant disallows secrets. See notes/microsoft-setup.md section B.
 *
 * Zod is deliberately not used on Graph responses — the SDK is fully
 * typed. Zod stays on the env schema only.
 */

import { z } from 'zod';
import { ClientSecretCredential } from '@azure/identity';
import { Client, type AuthenticationProvider } from '@microsoft/microsoft-graph-client';
import { parsePdf, type PdfContent } from '#lib/pdf.js';
import { createEnvLoader } from '#lib/env.js';
import { error, info, warn } from '#lib/logger.js';
import type { SharePointItem } from '#lib/types.js';

const SOURCE_NAME = 'sharepoint';
const DEFAULT_SEARCH_LIMIT = 25;
const DESCRIPTION_CHAR_CAP = 4000;
const GRAPH_SCOPE = 'https://graph.microsoft.com/.default';

/**
 * Filenames whose content we fetch as text directly (no PDF conversion).
 * Everything else that's convertible (docx/xlsx/pptx/pdf) goes through
 * `?format=pdf` + pdf-parse.
 */
const TEXTUAL_SUFFIXES = ['.md', '.markdown', '.txt', '.drawio', '.xml', '.json', '.yaml', '.yml'];

/** Extensions Graph can convert to PDF for us. */
const PDF_CONVERTIBLE_SUFFIXES = ['.docx', '.doc', '.xlsx', '.xls', '.pptx', '.ppt', '.pdf'];

/** Minimal shape of a Graph driveItem — SDK returns `any`, we narrow here. */
type DriveItem = {
  readonly id?: string;
  readonly name?: string;
  readonly webUrl?: string;
  readonly file?: { readonly mimeType?: string };
  readonly folder?: unknown;
  readonly size?: number;
};

const env = createEnvLoader(
  z.object({
    MICROSOFT_TENANT_ID: z.string().optional(),
    MICROSOFT_CLIENT_ID: z.string().optional(),
    MICROSOFT_CLIENT_SECRET: z.string().optional(),
    SHAREPOINT_SITE_ID: z.string().optional(),
  }),
  SOURCE_NAME,
);

const suffix = (name: string): string => {
  const idx = name.lastIndexOf('.');
  return idx === -1 ? '' : name.slice(idx).toLowerCase();
};

const isTextual = (name: string): boolean => TEXTUAL_SUFFIXES.includes(suffix(name));
const isPdfConvertible = (name: string): boolean => PDF_CONVERTIBLE_SUFFIXES.includes(suffix(name));
const isReadable = (item: DriveItem): boolean => {
  if (item.folder) return false;
  const n = item.name ?? '';
  return isTextual(n) || isPdfConvertible(n);
};

/**
 * Build a Graph client authenticated as the Entra app (app-only flow).
 *
 * The credential is created per call rather than cached because tokens are
 * cached inside @azure/identity itself — repeated calls reuse the same
 * token until it expires.
 */
const graphClient = (tenantId: string, clientId: string, clientSecret: string): Client => {
  const credential = new ClientSecretCredential(tenantId, clientId, clientSecret);
  const authProvider: AuthenticationProvider = {
    getAccessToken: async () => {
      const token = await credential.getToken(GRAPH_SCOPE);
      if (!token) throw new Error('Failed to acquire Graph access token');
      return token.token;
    },
  };
  return Client.initWithMiddleware({ authProvider });
};

/** Fetched content shape. See drive.ts for rationale — same pattern. */
type FetchedContent = {
  readonly text: string;
  readonly pdf?: PdfContent;
};

const fetchArrayBuffer = async (client: Client, itemPath: string): Promise<ArrayBuffer> =>
  (await client
    .api(itemPath)
    .responseType('arraybuffer' as never)
    .get()) as ArrayBuffer;

const getContent = async (
  client: Client,
  siteId: string,
  item: DriveItem,
): Promise<FetchedContent> => {
  const name = item.name ?? '';
  const base = `/sites/${siteId}/drive/items/${item.id}/content`;
  try {
    if (isTextual(name)) {
      const buf = await fetchArrayBuffer(client, base);
      return { text: Buffer.from(buf).toString('utf-8') };
    }
    if (isPdfConvertible(name)) {
      // Graph converts docx/xlsx/pptx to PDF on the fly; .pdf files skip conversion.
      const pdfPath = suffix(name) === '.pdf' ? base : `${base}?format=pdf`;
      const buf = await fetchArrayBuffer(client, pdfPath);
      const pdf = await parsePdf(Buffer.from(buf));
      return { text: pdf.text, pdf };
    }
    return { text: '' };
  } catch (err) {
    error(SOURCE_NAME, `fetch failed for ${name || '(unnamed)'}: ${(err as Error).message}`);
    return { text: '' };
  }
};

/**
 * Keyword search across the configured SharePoint site's document library.
 *
 * @param _keywords - keyword tokens (unused; ranking happens in `collect.ts`)
 * @param opts.limit - max items to consider (default 25)
 * @returns array of shaped `SharePointItem`s; empty if any required env var
 *   is missing (source skips cleanly rather than failing the run)
 */
export async function search(
  _keywords: readonly string[],
  opts: { readonly limit?: number } = {},
): Promise<readonly SharePointItem[]> {
  const e = env();
  if (
    !e.MICROSOFT_TENANT_ID ||
    !e.MICROSOFT_CLIENT_ID ||
    !e.MICROSOFT_CLIENT_SECRET ||
    !e.SHAREPOINT_SITE_ID
  ) {
    warn(SOURCE_NAME, 'MICROSOFT_* or SHAREPOINT_SITE_ID not set, skipping');
    return [];
  }

  const limit = opts.limit ?? DEFAULT_SEARCH_LIMIT;
  const client = graphClient(e.MICROSOFT_TENANT_ID, e.MICROSOFT_CLIENT_ID, e.MICROSOFT_CLIENT_SECRET);
  const siteId = e.SHAREPOINT_SITE_ID;

  let items: DriveItem[] = [];
  try {
    const res = (await client
      .api(`/sites/${siteId}/drive/root/children`)
      .top(limit)
      .select('id,name,webUrl,file,folder,size')
      .get()) as { readonly value?: readonly DriveItem[] };
    items = [...(res.value ?? [])];
  } catch (err) {
    error(SOURCE_NAME, `list failed: ${(err as Error).message}`);
    return [];
  }

  const readable = items.filter(isReadable);
  const out: SharePointItem[] = [];

  for (const it of readable) {
    const { text, pdf } = await getContent(client, siteId, it);
    out.push({
      source: 'sharepoint',
      id: it.id ?? '',
      title: it.name ?? '(unnamed)',
      mimeType: it.file?.mimeType ?? 'application/octet-stream',
      description: text.slice(0, DESCRIPTION_CHAR_CAP),
      rawContent: text,
      url: it.webUrl ?? '',
      // Transient fields consumed by the chunker; stripped from downstream chunks.
      outline: pdf?.outline,
      pageTexts: pdf?.pages,
    });
  }

  info(SOURCE_NAME, `${out.length} result(s)`);
  return out;
}
