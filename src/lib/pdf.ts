/**
 * PDF parsing helper — extracts full text, per-page text, and outline
 * (bookmarks/TOC) with resolved page numbers.
 *
 * Uses `pdfjs-dist` (Mozilla's PDF.js) directly because pdf-parse doesn't
 * expose an outline-destination-to-page-number resolver. pdfjs-dist is
 * already a transitive dep of pdf-parse; we declare it explicitly so it
 * doesn't disappear on a pdf-parse update.
 *
 * Consumed by `src/sources/drive.ts` and `src/sources/sharepoint.ts` for
 * PDF content; the resulting outline + per-page text is passed to the
 * chunker for TOC-aware splitting.
 */

import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { PDFDocumentProxy } from 'pdfjs-dist';

/** A single entry in a PDF's outline (bookmark tree), flattened. */
export type PdfOutlineEntry = {
  /** Section title from the PDF's bookmark. */
  readonly title: string;
  /** 1-based page number the bookmark points at. */
  readonly pageNumber: number;
  /** Depth in the bookmark hierarchy — 0 for top-level, 1 for children, etc. */
  readonly level: number;
};

/** Result of parsing a PDF: full text, per-page text, and (if present) outline. */
export type PdfContent = {
  /** Full text of the document, all pages concatenated with `\n\n` separators. */
  readonly text: string;
  /** Per-page text — `pages[0]` is page 1, `pages[1]` is page 2, etc. */
  readonly pages: readonly string[];
  /**
   * Bookmark/TOC entries with resolved page numbers, in document order.
   * Empty array if the PDF has no outline.
   */
  readonly outline: readonly PdfOutlineEntry[];
};

/**
 * Parse a PDF buffer into text + per-page text + resolved outline.
 *
 * @param buf - raw PDF bytes
 * @returns text, pages, and outline (empty outline if the PDF has none)
 * @throws if the PDF is malformed or password-protected
 */
export async function parsePdf(buf: Buffer): Promise<PdfContent> {
  const data = new Uint8Array(buf);
  const loadingTask = getDocument({ data });
  const pdf = await loadingTask.promise;

  try {
    const pages: string[] = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const textContent = await page.getTextContent();
      const text = textContent.items
        .map((item) => ('str' in item ? item.str : ''))
        .join(' ');
      pages.push(text);
    }
    const fullText = pages.join('\n\n');

    const outline = await extractOutline(pdf);
    return { text: fullText, pages, outline };
  } finally {
    // v6 exposes destroy on the loading task; cleanup on the doc proxy is
    // a lighter partial-cleanup and not what we want here.
    await loadingTask.destroy();
  }
}

/**
 * Flatten the outline tree and resolve every entry's destination to a
 * 1-based page number. Entries whose destinations can't be resolved are
 * silently skipped (rare, but happens with malformed PDFs).
 */
const extractOutline = async (pdf: PDFDocumentProxy): Promise<PdfOutlineEntry[]> => {
  const raw = await pdf.getOutline();
  if (!raw || raw.length === 0) return [];

  const result: PdfOutlineEntry[] = [];
  const walk = async (nodes: readonly OutlineNodeLike[], level: number): Promise<void> => {
    for (const node of nodes) {
      const pageNumber = await resolveDestToPage(pdf, node.dest);
      if (pageNumber !== null) {
        result.push({
          title: (node.title ?? '').trim() || '(untitled)',
          pageNumber,
          level,
        });
      }
      if (node.items && node.items.length > 0) {
        await walk(node.items, level + 1);
      }
    }
  };
  await walk(raw, 0);
  return result;
};

/**
 * A destination can be a named string (must be looked up on the doc), an
 * explicit array `[pageRef, ...]`, or null. This resolves any of those to
 * a 1-based page number, or returns null if resolution fails.
 */
const resolveDestToPage = async (
  pdf: PDFDocumentProxy,
  dest: string | readonly unknown[] | null | undefined,
): Promise<number | null> => {
  if (dest === null || dest === undefined) return null;

  const explicit: readonly unknown[] | null =
    typeof dest === 'string'
      ? ((await pdf.getDestination(dest)) as readonly unknown[] | null)
      : dest;
  if (!explicit || !Array.isArray(explicit) || explicit.length === 0) return null;

  const pageRef = explicit[0];
  if (!pageRef) return null;

  try {
    // getPageIndex returns 0-based; caller wants 1-based
    const idx = await pdf.getPageIndex(pageRef as never);
    return idx + 1;
  } catch {
    return null;
  }
};

/** Minimal shape of a pdfjs OutlineNode — the SDK types it as `any[]`. */
type OutlineNodeLike = {
  readonly title?: string;
  readonly dest?: string | readonly unknown[] | null;
  readonly items?: readonly OutlineNodeLike[];
};
