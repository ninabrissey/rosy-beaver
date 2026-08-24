/**
 * LLM-based keyword expansion.
 *
 * Takes the user's prompt plus the dumb-extracted base keywords and asks
 * Claude for a small list of related search terms (synonyms, alternative
 * terminology, closely-related concepts). Combined with the base list and
 * fed to sources — helps keyword-based retrieval catch content that uses
 * different vocabulary than the prompt (e.g. "authentication" query
 * matching a "credential validation subsystem" doc).
 *
 * Intentionally cheap and additive:
 *
 * - Always keep the base keywords. Expansion adds to them; never replaces.
 * - Graceful failure: any exception (timeout, API error, malformed output)
 *   returns the base keywords unchanged. Pipeline never fails because
 *   expansion failed.
 * - Capped total: `MAX_TOTAL_KEYWORDS` (15) — prevents expensive downstream
 *   source queries (e.g. Confluence CQL with 30 OR clauses).
 *
 * Reuses `generateText` from `pipeline/llm.ts` so backend selection and
 * retry policy stay in one place.
 */

import { generateText } from '#pipeline/llm.js';
import { warn } from '#lib/logger.js';

const MAX_TOTAL_KEYWORDS = 15;

const SYSTEM_PROMPT = [
  'You expand user prompts into search keywords for a keyword-based',
  'document retriever. Given a spec-generation prompt, list 5 to 10',
  'related search keywords and phrases (synonyms, alternative terminology,',
  'closely-related concepts) that might appear in relevant design docs.',
  'One keyword or short phrase per line. No numbering, no preamble,',
  'no explanation, no punctuation other than what belongs in the terms.',
].join('\n');

/**
 * Expand base keywords with LLM-generated related terms.
 *
 * @param prompt - user's raw prompt (same as passed to `collect`)
 * @param baseKeywords - keywords already extracted by the dumb splitter
 * @param opts.viaCli - force LLM through `claude -p` subprocess
 * @returns combined list of base + expanded keywords, deduped, capped at
 *   MAX_TOTAL_KEYWORDS. Returns baseKeywords unchanged on any failure.
 */
export async function expandKeywords(
  prompt: string,
  baseKeywords: readonly string[],
  opts: { readonly viaCli?: boolean } = {},
): Promise<readonly string[]> {
  try {
    const result = await generateText(SYSTEM_PROMPT, prompt, { viaCli: opts.viaCli });
    const expanded = parseKeywordLines(result.markdown);
    return mergeCapped(baseKeywords, expanded);
  } catch (err) {
    warn('expand-keywords', `expansion failed, using base keywords only: ${(err as Error).message}`);
    return baseKeywords;
  }
}

/**
 * Words dropped from expanded keywords — generic terms that add noise to
 * substring ranking. Mirrors (subset of) the stopword list in
 * `pipeline/collect.ts:21-57`; kept inline to avoid a cross-file
 * coupling for a small list.
 */
const EXPANSION_STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'that',
  'this',
  'from',
  'into',
  'about',
  'response',
  'procedure',
  'procedures',
  'process',
  'plan',
  'planning',
  'system',
  'management',
  'assessment',
  'related',
  'general',
  'overview',
]);

const MIN_EXPANDED_WORD_LEN = 3;

/**
 * Parse the LLM response into a list of keyword tokens. The LLM often
 * returns multi-word phrases despite the "single word" instruction — split
 * on whitespace so each token can be matched individually by the ranker
 * (which does substring match; a phrase like "seismic event procedures"
 * would never match text containing just "seismic activity"). Drops
 * generic filler words and short tokens.
 */
const parseKeywordLines = (raw: string): readonly string[] => {
  const out: string[] = [];
  for (const line of raw.split('\n')) {
    const cleaned = line
      .replace(/^[\s\d.\-*•)]+/, '')
      .replace(/[.,;:]+$/, '')
      .trim()
      .toLowerCase();
    if (cleaned.length === 0 || cleaned.length > 100) continue;
    for (const word of cleaned.split(/[\s/,;]+/)) {
      if (word.length < MIN_EXPANDED_WORD_LEN) continue;
      if (EXPANSION_STOPWORDS.has(word)) continue;
      out.push(word);
    }
  }
  return out;
};

/**
 * Combine base + expanded, keeping base first (highest priority), dropping
 * duplicates, capping total length. Case-insensitive dedup — treats
 * "Login" and "login" as the same term.
 */
const mergeCapped = (
  base: readonly string[],
  expanded: readonly string[],
): readonly string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const kw of [...base, ...expanded]) {
    const norm = kw.trim().toLowerCase();
    if (norm.length === 0 || seen.has(norm)) continue;
    seen.add(norm);
    out.push(norm);
    if (out.length >= MAX_TOTAL_KEYWORDS) break;
  }
  return out;
};
