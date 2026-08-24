/**
 * Diagram extraction helpers.
 *
 * Pulls structural context out of source material so the LLM can reason
 * about existing systems (not just prose). Two formats we care about:
 *
 * - **Mermaid**: appears as ```` ```mermaid ```` fenced blocks in markdown
 *   and Confluence code macros. Cheap regex extract.
 * - **Draw.io / diagrams.net**: XML with `<mxCell>` nodes. Rendered images
 *   are out of scope; we hand the raw topology to the LLM and let it read
 *   the shape directly.
 */

import type { Diagram } from '#lib/types.js';

const MERMAID_FENCE = /```mermaid\s*\n([\s\S]*?)\n```/gi;

/**
 * Extract every Mermaid diagram body from the given text.
 *
 * @param text - free-form text (markdown, Confluence storage format, etc.)
 * @returns array of diagram source strings, in document order
 */
export const extractMermaid = (text: string): readonly string[] => {
  if (!text) return [];
  const out: string[] = [];
  for (const m of text.matchAll(MERMAID_FENCE)) {
    const body = m[1];
    if (body !== undefined) out.push(body.trim());
  }
  return out;
};

/** Cheap check for whether a string is likely Draw.io / diagrams.net XML. */
export const looksLikeDrawio = (xml: string): boolean => {
  if (!xml) return false;
  return /<mxGraphModel|<mxfile/i.test(xml);
};

/**
 * Compress Draw.io XML down to just the shape/edge topology, so the LLM
 * doesn't have to wade through styling attributes it doesn't care about.
 *
 * @param xml - raw drawio XML
 * @returns a compact `node id: label` / `edge src -> tgt [label]` listing
 */
export const summarizeDrawio = (xml: string): string => {
  if (!xml) return '';
  const cells = [...xml.matchAll(/<mxCell\b([^>]*)\/?>/g)]
    .map((m) => m[1])
    .filter((attrs): attrs is string => attrs !== undefined);

  const lines: string[] = [];
  for (const attrs of cells) {
    const id = /id="([^"]+)"/.exec(attrs)?.[1];
    const value = /value="([^"]*)"/.exec(attrs)?.[1];
    const source = /source="([^"]+)"/.exec(attrs)?.[1];
    const target = /target="([^"]+)"/.exec(attrs)?.[1];
    if (source && target) {
      lines.push(`edge ${source} -> ${target}${value ? ` [${value}]` : ''}`);
    } else if (value) {
      lines.push(`node ${id ?? '?'}: ${value}`);
    }
  }
  return lines.join('\n');
};

/**
 * Extract every diagram (Mermaid and Draw.io) from the given text and
 * optional raw XML. Consolidated helper for `collect.ts` to call per item.
 */
export const extractAll = (opts: {
  readonly text?: string;
  readonly rawXml?: string;
  readonly mimeType?: string;
}): readonly Diagram[] => {
  const found: Diagram[] = [];
  const text = opts.text ?? '';
  const rawXml = opts.rawXml ?? '';

  for (const body of extractMermaid(text)) {
    found.push({ kind: 'mermaid', body });
  }

  if (opts.mimeType === 'application/vnd.jgraph.mxfile' || looksLikeDrawio(rawXml || text)) {
    const summary = summarizeDrawio(rawXml || text);
    if (summary) found.push({ kind: 'drawio', body: summary });
  }

  return found;
};
