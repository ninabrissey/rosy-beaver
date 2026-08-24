import { describe, expect, it } from 'vitest';
import {
  extractAll,
  extractMermaid,
  looksLikeDrawio,
  summarizeDrawio,
} from '#pipeline/diagrams.js';

describe('extractMermaid', () => {
  it('returns [] for empty input', () => {
    expect(extractMermaid('')).toEqual([]);
  });

  it('extracts a single fenced mermaid block', () => {
    const text = 'prose\n```mermaid\ngraph TD\nA-->B\n```\nmore prose';
    expect(extractMermaid(text)).toEqual(['graph TD\nA-->B']);
  });

  it('extracts multiple mermaid blocks in document order', () => {
    const text = '```mermaid\nA\n```\ntext\n```mermaid\nB\n```';
    expect(extractMermaid(text)).toEqual(['A', 'B']);
  });

  it('is case-insensitive on the fence label', () => {
    const text = '```Mermaid\nA-->B\n```';
    expect(extractMermaid(text)).toEqual(['A-->B']);
  });

  it('ignores non-mermaid fenced blocks', () => {
    const text = '```js\nconst x = 1;\n```';
    expect(extractMermaid(text)).toEqual([]);
  });
});

describe('looksLikeDrawio', () => {
  it('detects <mxfile>', () => {
    expect(looksLikeDrawio('<mxfile version="1.0"></mxfile>')).toBe(true);
  });

  it('detects <mxGraphModel>', () => {
    expect(looksLikeDrawio('<mxGraphModel><root/></mxGraphModel>')).toBe(true);
  });

  it('returns false for plain text', () => {
    expect(looksLikeDrawio('not xml at all')).toBe(false);
  });

  it('returns false for empty input', () => {
    expect(looksLikeDrawio('')).toBe(false);
  });
});

describe('summarizeDrawio', () => {
  it('extracts nodes and edges from drawio XML', () => {
    const xml = `
      <mxfile>
        <mxCell id="1" value="Client"/>
        <mxCell id="2" value="Server"/>
        <mxCell id="3" source="1" target="2" value="request"/>
      </mxfile>
    `;
    const summary = summarizeDrawio(xml);
    expect(summary).toContain('node 1: Client');
    expect(summary).toContain('node 2: Server');
    expect(summary).toContain('edge 1 -> 2 [request]');
  });

  it('returns empty string for empty XML', () => {
    expect(summarizeDrawio('')).toBe('');
  });
});

describe('extractAll', () => {
  it('returns both mermaid and drawio diagrams when both are present', () => {
    const text = '```mermaid\nA-->B\n```';
    const rawXml = '<mxfile><mxCell id="1" value="X"/></mxfile>';
    const result = extractAll({ text, rawXml, mimeType: 'application/vnd.jgraph.mxfile' });
    expect(result.some((d) => d.kind === 'mermaid')).toBe(true);
    expect(result.some((d) => d.kind === 'drawio')).toBe(true);
  });

  it('skips drawio when neither the mime nor content matches', () => {
    const result = extractAll({ text: 'just prose', rawXml: '', mimeType: 'text/plain' });
    expect(result.filter((d) => d.kind === 'drawio')).toEqual([]);
  });
});
