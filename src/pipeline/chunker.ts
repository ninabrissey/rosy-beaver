/**
 * Long-document chunker.
 *
 * Short items pass through unchanged. Long items are split into multiple
 * chunk-items so the ranking step can score each section on its own merit
 * (rather than the whole doc getting one score based on its first 4,000
 * characters).
 *
 * Two chunking strategies, picked per-item:
 *
 * 1. **TOC-aware** — when the item has an `outline` and `pageTexts`
 *    (currently only PDFs with embedded bookmarks). Each outline entry
 *    becomes one chunk spanning [entry.pageNumber, next.pageNumber - 1].
 *    Each chunk carries `sectionTitle`, `pageStart`, and `pageEnd` so the
 *    renderer can produce rich citations like
 *    `[source: manual.pdf, § "Recovery Procedure", pp. 45–47]`.
 *
 * 2. **Character-based fallback** — for long docs without an outline.
 *    Fixed-size chunks with a small overlap so semantics don't get
 *    fragmented at boundaries. No page metadata attached.
 *
 * Runs in `collect.ts` AFTER dedup but BEFORE rank+trim. Dedup runs on
 * whole items — chunking after dedup avoids the "same URL 12 times" bug.
 * See CLAUDE.md gotchas.
 */

import type { OutlineEntry, SourceItem } from '#lib/types.js';

/** Docs at or below this size are not chunked — passed through as-is. */
const CHUNK_THRESHOLD = 8_000;

/** Target size for each char-based chunk. */
const CHAR_CHUNK_SIZE = 2_000;

/** Overlap between adjacent char-based chunks so sentences aren't split cleanly. */
const CHAR_CHUNK_OVERLAP = 200;

/**
 * Cap on chunks produced from a single char-based long doc. Prevents a
 * runaway multi-hundred-page unstructured doc from drowning out other
 * sources. TOC-based chunking has no cap — sections are semantically
 * meaningful, and the token-budget trim downstream drops irrelevant ones.
 */
const MAX_CHAR_CHUNKS_PER_ITEM = 40;

/** Description cap on chunk items — matches the source-layer cap. */
const CHUNK_DESCRIPTION_CAP = 4_000;

/**
 * Split long documents into chunk-items so ranking can score sections
 * individually. Short docs pass through unchanged.
 *
 * @param items - source items post-dedup
 * @returns items array where any long doc has been replaced with N chunk-items
 */
export const chunk = (items: readonly SourceItem[]): readonly SourceItem[] =>
  items.flatMap(chunkItem);

const chunkItem = (item: SourceItem): readonly SourceItem[] => {
  const content = item.rawContent ?? item.description ?? '';
  if (content.length <= CHUNK_THRESHOLD) return [stripTransient(item)];

  if (item.outline && item.outline.length > 0 && item.pageTexts && item.pageTexts.length > 0) {
    return chunkByOutline(item);
  }
  return chunkByChars(item, content);
};

/**
 * Strip transient outline / pageTexts fields from an item. Downstream code
 * (ranker, renderer) doesn't need them, and dragging them through the
 * pipeline wastes memory on long PDFs.
 */
const stripTransient = (item: SourceItem): SourceItem => {
  if (item.outline === undefined && item.pageTexts === undefined) return item;
  const { outline: _o, pageTexts: _p, ...rest } = item;
  return rest as SourceItem;
};

/**
 * Chunk a doc by its outline entries. For each entry, the chunk contains
 * text starting at the entry's own title within its start page and ending
 * just before the NEXT entry's title (which may be on the same page or a
 * later page). This handles the common real-world case where a page
 * contains multiple sections — page-level chunking would collapse them
 * together; title-boundary chunking splits them correctly.
 *
 * Fallback when the section title can't be found in the page text (rare —
 * scanned PDFs, unusual font encoding): use the whole page starting at
 * the entry's page number. Emits at least some content per outline entry
 * so no section is silently dropped.
 */
const chunkByOutline = (item: SourceItem): readonly SourceItem[] => {
  const outline = item.outline!;
  const pageTexts = item.pageTexts!;
  const totalPages = pageTexts.length;

  const chunks: SourceItem[] = [];
  for (let i = 0; i < outline.length; i++) {
    const entry = outline[i]!;
    if (entry.pageNumber < 1 || entry.pageNumber > totalPages) continue;

    const { text, pageStart, pageEnd } = extractSectionText(
      pageTexts,
      entry,
      outline[i + 1],
      totalPages,
    );
    if (text.trim().length === 0) continue;

    chunks.push(
      stripTransient({
        ...item,
        title: `${item.title} — § ${entry.title}`,
        description: text.slice(0, CHUNK_DESCRIPTION_CAP),
        rawContent: text,
        sectionTitle: entry.title,
        pageStart,
        pageEnd,
      }),
    );
  }

  // If the outline produced nothing usable (very unusual — malformed PDF),
  // fall back to char-based chunking rather than losing the doc entirely.
  if (chunks.length === 0) return chunkByChars(item, item.rawContent ?? '');
  return chunks;
};

/**
 * Extract the text portion belonging to a specific outline entry. Uses the
 * entry's title as the start delimiter within its start page, and the next
 * entry's title as the end delimiter. Handles same-page and cross-page
 * boundaries. Falls back to whole-page content when title text can't be
 * matched (never returns empty for a valid outline entry).
 */
const extractSectionText = (
  pageTexts: readonly string[],
  entry: OutlineEntry,
  next: OutlineEntry | undefined,
  totalPages: number,
): { readonly text: string; readonly pageStart: number; readonly pageEnd: number } => {
  const startPage = entry.pageNumber;
  const startPageText = pageTexts[startPage - 1] ?? '';
  const titleIdx = findTitleIndex(startPageText, entry.title);
  const startPos = titleIdx >= 0 ? titleIdx : 0;

  if (!next) {
    // Last section: from title through end of doc.
    const firstPart = startPageText.slice(startPos);
    const rest = pageTexts.slice(startPage).join('\n\n');
    return {
      text: [firstPart, rest].filter(Boolean).join('\n\n'),
      pageStart: startPage,
      pageEnd: totalPages,
    };
  }

  if (next.pageNumber === startPage) {
    // Same page: end at next entry's title on this page.
    const nextTitleIdx = findTitleIndex(startPageText, next.title, startPos + 1);
    const endPos = nextTitleIdx >= 0 ? nextTitleIdx : startPageText.length;
    return {
      text: startPageText.slice(startPos, endPos),
      pageStart: startPage,
      pageEnd: startPage,
    };
  }

  // Next entry is on a later page: take tail of start page + intermediate
  // pages + head of next entry's page (up to next title).
  const firstPart = startPageText.slice(startPos);
  const middlePages = pageTexts.slice(startPage, next.pageNumber - 1);
  const nextPageText = pageTexts[next.pageNumber - 1] ?? '';
  const nextTitleIdx = findTitleIndex(nextPageText, next.title);
  const lastPart = nextTitleIdx >= 0 ? nextPageText.slice(0, nextTitleIdx) : '';

  return {
    text: [firstPart, ...middlePages, lastPart].filter(Boolean).join('\n\n'),
    pageStart: startPage,
    // Cite as ending on the last page containing meaningful section content.
    // The sliver-of-next-page in the chunk is included for completeness but
    // the section's logical end is one page earlier.
    pageEnd: next.pageNumber - 1 >= startPage ? next.pageNumber - 1 : startPage,
  };
};

/**
 * Locate the section title inside page text. Case-insensitive with a
 * whitespace-tolerant fallback so titles that got fragmented by PDF text
 * extraction (extra spaces, line breaks between words) still match.
 * Returns -1 if not found.
 */
const findTitleIndex = (pageText: string, title: string, fromIndex = 0): number => {
  const normalized = title.toLowerCase().trim();
  if (normalized.length === 0) return -1;

  const idx = pageText.toLowerCase().indexOf(normalized, fromIndex);
  if (idx >= 0) return idx;

  // Whitespace-tolerant fallback: allow any run of whitespace between words.
  const words = normalized.split(/\s+/).filter(Boolean);
  if (words.length === 0) return -1;
  const pattern = words.map(escapeRegex).join('\\s+');
  const re = new RegExp(pattern, 'i');
  const match = pageText.slice(fromIndex).match(re);
  if (!match || match.index === undefined) return -1;
  return fromIndex + match.index;
};

const escapeRegex = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Split content into fixed-size overlapping chunks. Each chunk gets a
 * `part N/M` suffix on the title so provenance is preserved in the bundle.
 * No page metadata attached — char-based chunks have no reliable mapping
 * to pages.
 */
const chunkByChars = (item: SourceItem, content: string): readonly SourceItem[] => {
  const step = CHAR_CHUNK_SIZE - CHAR_CHUNK_OVERLAP;
  const totalParts = Math.min(Math.ceil(content.length / step), MAX_CHAR_CHUNKS_PER_ITEM);

  const chunks: SourceItem[] = [];
  let start = 0;
  let partNum = 1;
  while (start < content.length && chunks.length < MAX_CHAR_CHUNKS_PER_ITEM) {
    const end = Math.min(start + CHAR_CHUNK_SIZE, content.length);
    const chunkText = content.slice(start, end);
    chunks.push(
      stripTransient({
        ...item,
        title: `${item.title} — part ${partNum}/${totalParts}`,
        description: chunkText.slice(0, CHUNK_DESCRIPTION_CAP),
        rawContent: chunkText,
      }),
    );
    start += step;
    partNum++;
  }
  return chunks;
};
