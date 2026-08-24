/**
 * Context collector.
 *
 * Fans out searches to all four sources in parallel, dedupes by URL, ranks
 * by keyword-hit count, extracts diagrams, and trims to a character budget
 * that fits comfortably under the LLM context window.
 *
 * Keyword extraction is deliberately dumb — split the prompt on
 * non-alphanumerics, drop stopwords and anything shorter than three chars.
 * A POC doesn't need embeddings; the LLM handles nuance downstream.
 */

import * as ado from '#sources/ado.js';
import * as github from '#sources/github.js';
import * as confluence from '#sources/confluence.js';
import * as drive from '#sources/drive.js';
import * as sharepoint from '#sources/sharepoint.js';
import { chunk } from '#pipeline/chunker.js';
import { extractAll } from '#pipeline/diagrams.js';
import { expandKeywords } from '#pipeline/expand-keywords.js';
import { error, header, info } from '#lib/logger.js';
import type { CollectResult, Diagram, SourceItem, SourceName } from '#lib/types.js';

const STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'that',
  'this',
  'from',
  'into',
  'spec',
  'about',
  'your',
  'have',
  'will',
  'would',
  'should',
  'make',
  'need',
  'want',
  'some',
  'any',
  'our',
  'their',
  'them',
  'they',
  'just',
  'over',
  'under',
  'when',
  'where',
  'what',
  'who',
  'how',
  'why',
  'add',
  'new',
]);

const DEFAULT_CHAR_BUDGET = 120_000;
const MAX_KEYWORDS = 8;
const MIN_KEYWORD_LEN = 3;

/**
 * Turn a free-text prompt into a small list of search keywords.
 *
 * @param prompt - user's raw prompt
 * @returns deduplicated lowercased keyword list, capped at 8 entries
 */
export const extractKeywords = (prompt: string): readonly string[] => {
  const words = prompt
    .toLowerCase()
    .split(/[^a-z0-9-]+/)
    .filter(Boolean);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const w of words) {
    if (w.length < MIN_KEYWORD_LEN) continue;
    if (STOPWORDS.has(w)) continue;
    if (seen.has(w)) continue;
    seen.add(w);
    out.push(w);
    if (out.length >= MAX_KEYWORDS) break;
  }
  return out;
};

const safeCall = async <T extends readonly SourceItem[]>(
  name: string,
  fn: () => Promise<T>,
): Promise<T | readonly []> => {
  try {
    return await fn();
  } catch (err) {
    error(name, `FAILED: ${(err as Error).message}`);
    return [];
  }
};

/**
 * Attach extracted diagrams to a source item. Returns a NEW item under
 * `readonly` types — never mutates the input.
 */
const attachDiagrams = (item: SourceItem): SourceItem => {
  const diagrams: readonly Diagram[] = extractAll({
    text: item.rawContent ?? item.description ?? '',
    rawXml: item.source === 'drive' ? item.rawContent : undefined,
    mimeType: item.source === 'drive' ? item.mimeType : undefined,
  });
  return { ...item, diagrams };
};

/**
 * Format an item's location string for the URL heading. Includes section
 * title and page range when present (TOC-aware chunks from PDFs), degrades
 * gracefully to just the URL for items without that metadata.
 */
const renderLocation = (item: SourceItem): string => {
  const parts: string[] = [item.url];
  if (item.sectionTitle) parts.push(`§ "${item.sectionTitle}"`);
  if (item.pageStart !== undefined && item.pageEnd !== undefined) {
    parts.push(item.pageStart === item.pageEnd ? `p. ${item.pageStart}` : `pp. ${item.pageStart}–${item.pageEnd}`);
  }
  return parts.join(', ');
};

const renderItem = (item: SourceItem): string => {
  const heading = `## [${item.source}] ${item.title || '(untitled)'}\nURL: ${renderLocation(item)}\n`;
  const body = (item.description || '').trim();
  const diagBlocks = (item.diagrams ?? [])
    .map((d) =>
      d.kind === 'mermaid'
        ? `\n\`\`\`mermaid\n${d.body}\n\`\`\``
        : `\n[drawio topology]\n${d.body}`,
    )
    .join('\n');
  return `${heading}\n${body}${diagBlocks}\n`;
};

/**
 * Rank items by keyword-hit count and drop the tail until the total
 * rendered length fits under `charBudget`.
 */
const rankAndTrim = (
  items: readonly SourceItem[],
  keywords: readonly string[],
  charBudget: number,
): readonly SourceItem[] => {
  const scored = items.map((it) => {
    const hay = `${it.title || ''}\n${it.description || ''}`.toLowerCase();
    const score = keywords.reduce((s, k) => s + (hay.includes(k) ? 1 : 0), 0);
    return { it, score };
  });
  scored.sort((a, b) => b.score - a.score);

  const kept: SourceItem[] = [];
  let chars = 0;
  for (const { it } of scored) {
    const rendered = renderItem(it);
    if (chars + rendered.length > charBudget && kept.length > 0) continue;
    kept.push(it);
    chars += rendered.length;
  }
  return kept;
};

/** Options accepted by `collect`. */
export type CollectOptions = {
  readonly charBudget?: number;
  readonly sourcesOnly?: readonly SourceName[];
  /**
   * When true, calls the LLM to expand the base keyword list with related
   * terms before fanning out to sources. Opt-in via CLI flag (default off)
   * to avoid surprising cost/latency. Failure is graceful — falls back to
   * base keywords with a warning. See `pipeline/expand-keywords.ts`.
   */
  readonly expandKeywords?: boolean;
  /** When expandKeywords is true, forces the LLM through `claude -p`. */
  readonly viaCli?: boolean;
};

/**
 * Fan out to every configured source, extract diagrams, and pack a context
 * bundle that fits under the character budget.
 *
 * One source's failure never fails the run — the offending source is logged
 * and skipped.
 *
 * @param prompt - user's raw prompt
 * @param opts.charBudget - hard cap on the bundle's character count
 *   (default 120_000, ~30k tokens, well under any Claude model)
 * @param opts.sourcesOnly - if set, only fetch from these sources
 * @returns the ranked/trimmed items, the rendered bundle, and metadata
 */
export async function collect(prompt: string, opts: CollectOptions = {}): Promise<CollectResult> {
  const baseKeywords = extractKeywords(prompt);
  header(`Keywords: ${baseKeywords.join(', ')}`);

  const keywords = opts.expandKeywords
    ? await expandKeywords(prompt, baseKeywords, { viaCli: opts.viaCli })
    : baseKeywords;

  if (opts.expandKeywords && keywords.length > baseKeywords.length) {
    const added = keywords.filter((k) => !baseKeywords.includes(k));
    header(`Expanded (via LLM): +${added.length} — ${added.join(', ')}`);
  }
  header('');

  const charBudget = opts.charBudget ?? DEFAULT_CHAR_BUDGET;
  const only = opts.sourcesOnly;
  const wants = (n: SourceName): boolean => !only || only.includes(n);

  const [adoR, ghR, confR, driveR, spR] = await Promise.all([
    wants('ado') ? safeCall('ado', () => ado.search(keywords)) : Promise.resolve([]),
    wants('github') ? safeCall('github', () => github.search(keywords)) : Promise.resolve([]),
    wants('confluence')
      ? safeCall('confluence', () => confluence.search(keywords))
      : Promise.resolve([]),
    wants('drive') ? safeCall('drive', () => drive.search(keywords)) : Promise.resolve([]),
    wants('sharepoint')
      ? safeCall('sharepoint', () => sharepoint.search(keywords))
      : Promise.resolve([]),
  ]);

  const all: readonly SourceItem[] = [...adoR, ...ghR, ...confR, ...driveR, ...spR].map(
    attachDiagrams,
  );

  // Dedup by URL (one item might turn up in multiple queries).
  // MUST run before chunk() — chunks share their parent doc's URL, so
  // deduping after chunking would silently drop all but the first chunk.
  const seen = new Set<string>();
  const unique = all.filter((it) => {
    if (!it.url) return true;
    if (seen.has(it.url)) return false;
    seen.add(it.url);
    return true;
  });

  // Split long docs into chunk-items so ranking can score sections
  // individually. Short docs pass through unchanged.
  const chunked = chunk(unique);

  const kept = rankAndTrim(chunked, keywords, charBudget);
  const dropped = unique.length - kept.length;
  if (dropped > 0) {
    info('collect', `trimmed ${dropped} item(s) to fit ${charBudget}-char budget`);
  }

  const bundle = kept.map(renderItem).join('\n---\n');
  const sourcesUsed = [...new Set(kept.map((it) => it.source))].join(', ') || '(none)';

  return { keywords, items: kept, bundle, sourcesUsed };
}
