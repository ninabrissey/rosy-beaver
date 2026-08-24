import { describe, expect, it } from 'vitest';
import { chunk } from '#pipeline/chunker.js';
import type { DriveItem, SourceItem } from '#lib/types.js';

const shortDoc: DriveItem = {
  source: 'drive',
  id: 'short',
  title: 'Short Doc',
  mimeType: 'text/markdown',
  url: 'https://example.com/short',
  description: 'small content',
  rawContent: 'small content',
};

/** Build a long char-only doc for fallback testing. */
const longCharDoc = (chars: number): DriveItem => {
  const content = 'x'.repeat(chars);
  return {
    source: 'drive',
    id: 'long-chars',
    title: 'Long Manual (no outline)',
    mimeType: 'text/markdown',
    url: 'https://example.com/long-chars',
    description: content.slice(0, 4000),
    rawContent: content,
  };
};

/** Build a doc with a fake outline + per-page text. */
const outlinedPdf = (): DriveItem => ({
  source: 'drive',
  id: 'pdf-with-outline',
  title: 'Manual',
  mimeType: 'application/pdf',
  url: 'https://example.com/manual.pdf',
  description: 'ignored — chunker uses rawContent + pageTexts',
  rawContent: 'x'.repeat(20_000), // force chunking (> threshold)
  outline: [
    { title: 'Introduction', pageNumber: 1, level: 0 },
    { title: 'Steering Actuator Recovery', pageNumber: 3, level: 0 },
    { title: 'Diagnostics', pageNumber: 6, level: 0 },
  ],
  pageTexts: [
    'Page 1 content — welcome',
    'Page 2 content — preamble',
    'Page 3 content — actuator recovery procedure',
    'Page 4 content — recovery steps continued',
    'Page 5 content — recovery diagrams',
    'Page 6 content — diagnostics overview',
    'Page 7 content — diagnostic codes',
  ],
});

describe('chunker.chunk', () => {
  it('passes short docs through unchanged', () => {
    const result = chunk([shortDoc]);
    expect(result).toHaveLength(1);
    expect(result[0]).toEqual(shortDoc);
  });

  it('char-based splits a long doc with no outline into multiple chunks', () => {
    const doc = longCharDoc(10_000);
    const result = chunk([doc]);
    expect(result.length).toBeGreaterThan(1);
    for (const c of result) {
      expect(c.source).toBe('drive');
      expect(c.url).toBe('https://example.com/long-chars');
      expect(c.title).toMatch(/part \d+\/\d+$/);
      // Char-based chunks carry no page metadata.
      expect(c.pageStart).toBeUndefined();
      expect(c.pageEnd).toBeUndefined();
      expect(c.sectionTitle).toBeUndefined();
    }
  });

  it('outline-based splits use TOC entries as chunk boundaries with page ranges', () => {
    const doc = outlinedPdf();
    const result = chunk([doc]);
    expect(result).toHaveLength(3);

    // First entry: Introduction covers pages 1-2 (up to next entry's page 3)
    expect(result[0]?.sectionTitle).toBe('Introduction');
    expect(result[0]?.pageStart).toBe(1);
    expect(result[0]?.pageEnd).toBe(2);
    expect(result[0]?.title).toContain('§ Introduction');
    expect(result[0]?.rawContent).toContain('Page 1');
    expect(result[0]?.rawContent).toContain('Page 2');
    expect(result[0]?.rawContent).not.toContain('Page 3');

    // Second entry: Steering Actuator Recovery covers pages 3-5
    expect(result[1]?.sectionTitle).toBe('Steering Actuator Recovery');
    expect(result[1]?.pageStart).toBe(3);
    expect(result[1]?.pageEnd).toBe(5);
    expect(result[1]?.rawContent).toContain('actuator recovery');
    expect(result[1]?.rawContent).toContain('recovery diagrams');

    // Third (last) entry: Diagnostics covers pages 6-7 (to end of doc)
    expect(result[2]?.sectionTitle).toBe('Diagnostics');
    expect(result[2]?.pageStart).toBe(6);
    expect(result[2]?.pageEnd).toBe(7);
  });

  it('outline chunks strip transient outline + pageTexts fields', () => {
    const doc = outlinedPdf();
    const result = chunk([doc]);
    for (const c of result) {
      expect(c.outline).toBeUndefined();
      expect(c.pageTexts).toBeUndefined();
    }
  });

  it('mixes chunked and unchunked items in one pass', () => {
    const items: SourceItem[] = [shortDoc, longCharDoc(10_000)];
    const result = chunk(items);
    // Short doc contributes 1, long doc contributes many.
    expect(result.length).toBeGreaterThan(2);
    expect(result[0]).toEqual(shortDoc);
  });

  it('outline-based splits handle multiple sections on the same page via title matching', () => {
    const doc: DriveItem = {
      source: 'drive',
      id: 'multi-per-page',
      title: 'Dense Manual',
      mimeType: 'application/pdf',
      url: 'https://example.com/dense.pdf',
      description: 'ignored',
      rawContent: 'x'.repeat(20_000),
      outline: [
        { title: 'Landscaping', pageNumber: 6, level: 0 },
        { title: 'Employee Time-Off', pageNumber: 6, level: 0 },
        { title: 'Cafeteria', pageNumber: 6, level: 0 },
      ],
      pageTexts: [
        '',
        '',
        '',
        '',
        '',
        'Landscaping ornamental plantings and mowing schedules for facility grounds. Employee Time-Off PTO accrues based on tenure and monthly rate. Cafeteria breakfast served from six AM Monday through Friday.',
      ],
    };
    const result = chunk([doc]);
    expect(result).toHaveLength(3);

    expect(result[0]?.sectionTitle).toBe('Landscaping');
    expect(result[0]?.rawContent).toContain('ornamental plantings');
    expect(result[0]?.rawContent).not.toContain('PTO accrues');
    expect(result[0]?.rawContent).not.toContain('breakfast served');
    expect(result[0]?.pageStart).toBe(6);
    expect(result[0]?.pageEnd).toBe(6);

    expect(result[1]?.sectionTitle).toBe('Employee Time-Off');
    expect(result[1]?.rawContent).toContain('PTO accrues');
    expect(result[1]?.rawContent).not.toContain('ornamental plantings');
    expect(result[1]?.rawContent).not.toContain('breakfast served');

    expect(result[2]?.sectionTitle).toBe('Cafeteria');
    expect(result[2]?.rawContent).toContain('breakfast served');
    expect(result[2]?.rawContent).not.toContain('PTO accrues');
  });

  it('outline-based splits handle a section that spans pages, ending mid-next-page at the next title', () => {
    const doc: DriveItem = {
      source: 'drive',
      id: 'spans-pages',
      title: 'Spanning Manual',
      mimeType: 'application/pdf',
      url: 'https://example.com/spans.pdf',
      description: 'ignored',
      rawContent: 'x'.repeat(20_000),
      outline: [
        { title: 'Long Section', pageNumber: 3, level: 0 },
        { title: 'Short Section', pageNumber: 5, level: 0 },
      ],
      pageTexts: [
        '',
        '',
        'Long Section content begins here on page three.',
        'Continues onto page four with more detail.',
        'Wraps up on page five. Short Section is a brief follow-on note.',
      ],
    };
    const result = chunk([doc]);
    expect(result).toHaveLength(2);

    // Long Section takes tail of page 3 + all of page 4 + head of page 5 before "Short Section"
    expect(result[0]?.sectionTitle).toBe('Long Section');
    expect(result[0]?.rawContent).toContain('page three');
    expect(result[0]?.rawContent).toContain('page four');
    expect(result[0]?.rawContent).toContain('Wraps up on page five');
    expect(result[0]?.rawContent).not.toContain('brief follow-on');
    expect(result[0]?.pageStart).toBe(3);
    // Section logically ends on page 4 (one before next section's page 5);
    // the sliver of page 5 in the chunk is included for completeness but
    // pageEnd cites the last logical page.
    expect(result[0]?.pageEnd).toBe(4);

    expect(result[1]?.sectionTitle).toBe('Short Section');
    expect(result[1]?.rawContent).toContain('brief follow-on');
  });

  it('falls back to char-chunking when outline exists but is empty after page-range filtering', () => {
    // Outline points at pages outside the doc — every entry gets skipped.
    const doc: DriveItem = {
      source: 'drive',
      id: 'bad-outline',
      title: 'Bad Outline',
      mimeType: 'application/pdf',
      url: 'https://example.com/bad',
      description: 'ignored',
      rawContent: 'x'.repeat(10_000),
      outline: [{ title: 'Ghost', pageNumber: 999, level: 0 }],
      pageTexts: ['Page 1 content'],
    };
    const result = chunk([doc]);
    expect(result.length).toBeGreaterThan(1);
    // Fell back to char-based; no section title
    for (const c of result) {
      expect(c.sectionTitle).toBeUndefined();
    }
  });
});
