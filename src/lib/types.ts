/**
 * Shared type definitions used across sources, pipeline, and output layers.
 *
 * The core shape is `SourceItem` — a discriminated union over the four source
 * systems. Consumers narrow by the `source` tag to get source-specific fields
 * without runtime type checks.
 */

/** Which upstream system a `SourceItem` came from. */
export type SourceName = 'ado' | 'github' | 'confluence' | 'drive' | 'sharepoint';

/** A diagram extracted from source material (Mermaid or Draw.io XML). */
export type Diagram = {
  readonly kind: 'mermaid' | 'drawio';
  readonly body: string;
};

/** A single entry in a document's outline / TOC, flattened. */
export type OutlineEntry = {
  readonly title: string;
  readonly pageNumber: number;
  readonly level: number;
};

/** Fields every `SourceItem` shares regardless of source. */
type BaseItem = {
  readonly title: string;
  readonly description: string;
  readonly url: string;
  readonly rawContent?: string;
  readonly diagrams?: readonly Diagram[];
  /** Section this item covers, when derived from a TOC-aware chunk. */
  readonly sectionTitle?: string;
  /** 1-based first page this item covers (chunks or whole PDFs). */
  readonly pageStart?: number;
  /** 1-based last page this item covers (inclusive). */
  readonly pageEnd?: number;
  /**
   * Transient — source clients attach the parsed outline so the chunker can
   * do TOC-aware splitting. Chunks produced downstream drop this field.
   */
  readonly outline?: readonly OutlineEntry[];
  /**
   * Transient — per-page text for PDFs, attached by source clients for the
   * chunker. Chunks drop this field to avoid ballooning memory downstream.
   */
  readonly pageTexts?: readonly string[];
};

/** An Azure DevOps work item, shaped for pipeline consumption. */
export type AdoItem = BaseItem & {
  readonly source: 'ado';
  readonly id: number;
  readonly type: string;
  readonly state: string;
};

/** A GitHub file (README, ARCHITECTURE, etc.) fetched via the Contents API. */
export type GithubItem = BaseItem & {
  readonly source: 'github';
  readonly kind: 'doc';
};

/** A Confluence page fetched via the v2 pages endpoint. */
export type ConfluenceItem = BaseItem & {
  readonly source: 'confluence';
  readonly id: string;
};

/** A Google Drive file (Google Doc export, uploaded markdown, or drawio XML). */
export type DriveItem = BaseItem & {
  readonly source: 'drive';
  readonly id: string;
  readonly mimeType: string;
};

/** A SharePoint document library file fetched via Microsoft Graph. */
export type SharePointItem = BaseItem & {
  readonly source: 'sharepoint';
  readonly id: string;
  readonly mimeType: string;
};

/**
 * Discriminated union of every source's item shape.
 *
 * Consumers narrow via the `source` tag:
 * ```
 * if (item.source === 'ado') item.state; // typed as string
 * if (item.source === 'drive') item.mimeType; // typed as string
 * ```
 */
export type SourceItem = AdoItem | GithubItem | ConfluenceItem | DriveItem | SharePointItem;

/** Result of collecting context across all configured sources. */
export type CollectResult = {
  readonly keywords: readonly string[];
  readonly items: readonly SourceItem[];
  readonly bundle: string;
  readonly sourcesUsed: string;
};

/** Token usage reported by the LLM call. Zeroed when the CLI backend is used. */
export type LlmUsage = {
  readonly input_tokens: number;
  readonly output_tokens: number;
  readonly cache_creation_input_tokens?: number;
  readonly cache_read_input_tokens?: number;
};

/** Result of a single LLM call. */
export type LlmResult = {
  readonly markdown: string;
  readonly usage: LlmUsage;
  readonly model: string;
};

/** Result of writing a draft spec to ADO (work item + attached spec.md). */
export type AdoDraftResult = {
  readonly id: number;
  readonly url: string;
};
