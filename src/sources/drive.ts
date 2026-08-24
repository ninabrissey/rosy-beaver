/**
 * Google Drive source client.
 *
 * Auth: service account JSON at GOOGLE_APPLICATION_CREDENTIALS. OAuth user
 * flow is out of scope; service account keeps this headless.
 *
 * Two search strategies:
 * 1. `DRIVE_FOLDER_ID` set (preferred): list every file in the folder and
 *    let `collect.ts` rank by keyword hits. Avoids Drive's fullText index,
 *    which is unreliable for uploaded (non-Google-native) files.
 * 2. `DRIVE_FOLDER_ID` unset: fall back to a fullText query across the
 *    service account's visible files.
 *
 * Zod is deliberately not used here — `googleapis` ships full TS types.
 */

import { z } from 'zod';
import { google, type drive_v3 } from 'googleapis';
import { parsePdf, type PdfContent } from '#lib/pdf.js';
import { createEnvLoader } from '#lib/env.js';
import { error, info, warn } from '#lib/logger.js';
import type { DriveItem } from '#lib/types.js';

const SOURCE_NAME = 'drive';
const DEFAULT_SEARCH_LIMIT = 25;
const KEYWORD_LIMIT = 6;
const DESCRIPTION_CHAR_CAP = 4000;

const MIME = {
  DOC: 'application/vnd.google-apps.document',
  DRAWIO: 'application/vnd.jgraph.mxfile',
  PDF: 'application/pdf',
} as const;

/**
 * Filenames whose contents we know are text (or at least readable-as-text)
 * even when Drive labels them as octet-stream or non-standard mimes.
 */
const TEXTUAL_SUFFIXES = ['.md', '.markdown', '.txt', '.drawio', '.xml', '.json', '.yaml', '.yml'];

const env = createEnvLoader(
  z.object({
    GOOGLE_APPLICATION_CREDENTIALS: z.string().optional(),
    DRIVE_FOLDER_ID: z.string().optional(),
  }),
  SOURCE_NAME,
);

const isTextual = (file: drive_v3.Schema$File): boolean => {
  const n = (file.name ?? '').toLowerCase();
  return TEXTUAL_SUFFIXES.some((s) => n.endsWith(s));
};

const isPdf = (file: drive_v3.Schema$File): boolean =>
  file.mimeType === MIME.PDF || (file.name ?? '').toLowerCase().endsWith('.pdf');

const isReadable = (file: drive_v3.Schema$File): boolean =>
  file.mimeType === MIME.DOC || isTextual(file) || isPdf(file);

const driveClient = (): drive_v3.Drive => {
  const auth = new google.auth.GoogleAuth({
    scopes: ['https://www.googleapis.com/auth/drive.readonly'],
  });
  return google.drive({ version: 'v3', auth });
};

/**
 * Fetched content shape. `pdf` is set only when we parsed a PDF and got
 * per-page text + outline back — the chunker uses those for TOC-aware
 * splitting. For non-PDF sources it's undefined and the chunker falls
 * back to character-based chunking.
 */
type FetchedContent = {
  readonly text: string;
  readonly pdf?: PdfContent;
};

const getContent = async (
  drive: drive_v3.Drive,
  file: drive_v3.Schema$File,
): Promise<FetchedContent> => {
  try {
    if (file.mimeType === MIME.DOC) {
      // Google Docs need to be exported to text; can't be fetched with alt=media.
      const res = await drive.files.export(
        { fileId: file.id ?? '', mimeType: 'text/markdown' },
        { responseType: 'text' },
      );
      return { text: typeof res.data === 'string' ? res.data : '' };
    }
    if (isPdf(file)) {
      const res = await drive.files.get(
        { fileId: file.id ?? '', alt: 'media' },
        { responseType: 'arraybuffer' },
      );
      const buf = Buffer.from(res.data as ArrayBuffer);
      const pdf = await parsePdf(buf);
      return { text: pdf.text, pdf };
    }
    const res = await drive.files.get(
      { fileId: file.id ?? '', alt: 'media' },
      { responseType: 'text' },
    );
    return { text: typeof res.data === 'string' ? res.data : '' };
  } catch (err) {
    error(SOURCE_NAME, `fetch failed for ${file.name ?? '(unknown)'}: ${(err as Error).message}`);
    return { text: '' };
  }
};

/**
 * Keyword search across the service account's visible Drive files.
 *
 * @param keywords - keyword tokens (only used in fallback fullText query)
 * @param opts.limit - max files to consider (default 25)
 * @returns array of shaped `DriveItem`s; empty if credentials aren't set
 */
export async function search(
  keywords: readonly string[],
  opts: { readonly limit?: number } = {},
): Promise<readonly DriveItem[]> {
  const e = env();
  if (!e.GOOGLE_APPLICATION_CREDENTIALS) {
    warn(SOURCE_NAME, 'GOOGLE_APPLICATION_CREDENTIALS not set, skipping');
    return [];
  }

  const limit = opts.limit ?? DEFAULT_SEARCH_LIMIT;
  const drive = driveClient();
  const folderId = e.DRIVE_FOLDER_ID;

  let files: drive_v3.Schema$File[] = [];
  try {
    if (folderId) {
      const res = await drive.files.list({
        q: `'${folderId}' in parents and trashed=false`,
        pageSize: limit,
        fields: 'files(id,name,mimeType,webViewLink)',
      });
      files = res.data.files ?? [];
    } else {
      const terms = keywords
        .filter(Boolean)
        .slice(0, KEYWORD_LIMIT)
        .map((k) => `fullText contains '${k.replace(/'/g, "\\'")}'`)
        .join(' or ');
      if (!terms) return [];
      const res = await drive.files.list({
        q: `(${terms}) and trashed=false`,
        pageSize: limit,
        fields: 'files(id,name,mimeType,webViewLink)',
      });
      files = res.data.files ?? [];
    }
  } catch (err) {
    error(SOURCE_NAME, `list failed: ${(err as Error).message}`);
    return [];
  }

  const readable = files.filter(isReadable);
  const out: DriveItem[] = [];

  for (const f of readable) {
    const { text, pdf } = await getContent(drive, f);
    out.push({
      source: 'drive',
      id: f.id ?? '',
      title: f.name ?? '(unnamed)',
      mimeType: f.mimeType ?? 'application/octet-stream',
      description: text.slice(0, DESCRIPTION_CHAR_CAP),
      rawContent: text,
      url: f.webViewLink ?? `https://drive.google.com/open?id=${f.id ?? ''}`,
      // Transient fields consumed by the chunker; stripped from downstream chunks.
      outline: pdf?.outline,
      pageTexts: pdf?.pages,
    });
  }

  info(SOURCE_NAME, `${out.length} result(s)`);
  return out;
}
