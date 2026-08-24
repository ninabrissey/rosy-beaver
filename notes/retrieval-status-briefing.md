# Rosy Beaver retrieval — status + next investment options

_Briefing doc for tech lead + PM. Written 2026-08-21._

## Where the POC is today

- Multi-source retrieval works across ADO, GitHub, Confluence, SharePoint, and (optionally) Google Drive. Teams integration is paused mid-work.
- Long PDFs (like a client operations manual) get chunked by their table of contents — each section becomes a retrievable unit with section-title + page-range citations in the LLM output.
- Optional LLM-based **keyword expansion** helps bridge vocabulary gaps between the prompt and the docs (e.g. query says "earthquake," manual says "seismic activity").
- Runs against enterprise Claude Code via CLI subprocess. No personal API keys.

## How it flows

```mermaid
flowchart TD
    CLI["CLI prompt<br/>npm run spec"]

    KW["extractKeywords<br/>(dumb split + stopwords)"]
    EXP["expandKeywords<br/>opt-in via --expand-keywords<br/>LLM adds related terms"]

    subgraph FAN[Parallel source fan-out — each wrapped in safeCall so one failure doesn't fail the run]
      direction TB
      ADO["ADO REST<br/>WIQL query"]
      GH["GitHub REST<br/>Contents + Git Trees"]
      CONF["Confluence REST<br/>CQL query"]
      SP["SharePoint via Microsoft Graph<br/>app-only auth, Sites.Selected<br/>parses PDFs via pdfjs-dist<br/>(text + per-page + outline)"]
      DR["Google Drive (optional)<br/>parses PDFs via pdfjs-dist"]
    end

    DEDUP["Dedup by URL<br/>(whole items, before chunking)"]
    CHUNK["Chunker<br/>TOC-aware if outline available;<br/>char-based fallback"]
    RANK["Rank by keyword-hit count<br/>base + expanded keywords,<br/>scored against title + description"]
    TRIM["Trim to char budget<br/>~120k chars ≈ 30k tokens"]

    TMPL["Load template<br/>SPEC-EPIC.md or SPEC-ISSUE.md<br/>based on --type"]
    LLM["Claude call<br/>SDK if ANTHROPIC_API_KEY set;<br/>else claude -p subprocess"]

    LOCAL["out/&lt;slug&gt;.md<br/>always written"]
    ADO_OUT["ADO work item<br/>+ spec.md attached<br/>skipped in --dry-run"]

    CLI --> KW --> EXP --> FAN
    ADO --> DEDUP
    GH --> DEDUP
    CONF --> DEDUP
    SP --> DEDUP
    DR --> DEDUP
    DEDUP --> CHUNK --> RANK --> TRIM
    TRIM --> TMPL --> LLM
    LLM --> LOCAL
    LLM --> ADO_OUT

    classDef optional stroke-dasharray: 5 5
    class EXP,DR,ADO_OUT optional
```

_Dashed borders = optional / opt-in (Drive, `--expand-keywords`, ADO write when `--dry-run`)._

## Retrieval quality — real data from testing

We built a test fixture (a synthetic dam-operations manual) with clearly-labeled signal sections and noise sections so we can measure retrieval quality, not just eyeball it.

### Baseline (dumb keyword search) — works when vocabulary overlaps

**Prompt:** _"how do we monitor structural stability"_

- **Structural Monitoring Instrumentation** ranked #1 ✅
- All noise sections (Cafeteria, Vendor Invoicing, PTO, etc.) at the bottom ✅
- Dumb keyword is enough here because the query words appear verbatim in the target section.

### Baseline fails when vocabulary doesn't overlap

**Prompt:** _"what happens after an earthquake at the facility"_

- **Structural Monitoring** ranked position **#8** — buried below noise
- Reason: query says "earthquake," manual says "seismic activity" — no keyword match at all
- Cafeteria, Landscaping, and Emergency Contact List sections ranked above it (all match on "facility")

### With LLM keyword expansion — helps but has a ceiling

Same earthquake prompt, expansion enabled:
- Structural Monitoring **jumped from #8 to #2** ✅ (expansion added `seismic`, `structural`, `integrity`, etc.)
- BUT **Landscaping Vendor Emergency ranked #1** — because it happens to contain "facility," "emergency," "damage," "structural" (as passing mentions, in a disclaimer pointing away from itself)

The Landscaping outcome is **the honest ceiling of keyword-based retrieval.** Expansion improves recall (more relevant docs surface), but it can't distinguish _sections that centrally discuss a topic_ from _sections that just mention the terms_. That's the argument for embeddings.

## Three real paths forward

### Path 1 — Keep improving keyword+expansion (small extensions)

| Change | Impact |
|---|---|
| Extract HTML/Markdown headers from Confluence + GitHub docs (same TOC-chunking pattern as PDFs) | Long non-PDF docs get section-level retrieval; consistent with what PDFs already have. |
| Title-weighted ranking (section titles score higher than body mentions) | Would improve the "Landscaping ranked #1" case specifically. |
| LLM re-rank pass (send top-20 keyword candidates to Claude, ask for actual-relevance ranking) | Solves the semantic-depth gap for specific queries. Adds one LLM call per run. |

**No new dependencies. No new infrastructure.**

### Path 1.5 — Agent loop over the generation step

Instead of a single Claude call producing the final spec, run an iterative loop where multiple LLM passes refine the draft. Two variants worth naming:

**Variant A — Multi-persona critique loop**

Each persona reads the draft, critiques from their lens, suggests revisions. Iterate until convergence (or after N rounds).

- **Dev** — technical feasibility, integration concerns, code implications
- **Product** — business value, user impact, priority framing
- **QA** — testability, acceptance criteria, edge cases
- **BA** — stakeholder mapping, requirements clarity, dependencies
- **Knowledge Engineer / Algorithm Design (PhD-level)** — for work involving path planning, semantic structures, optimized computational models, or advanced AI systems. Reviews algorithmic correctness, data structure choices, computational complexity, and whether the approach bridges raw data and human-like reasoning appropriately. **Recommended when specs touch our path planning algorithms or similar research-adjacent territory.**

**Variant B — Author / Reviewer / Editor loop**

Simpler and more linear:

- **Author** — writes the draft (what we have today)
- **Reviewer** — reads the draft, flags problems, gaps, and unclear sections
- **Editor** — takes the draft + review, rewrites for clarity and completeness
- Loop until reviewer has no substantive flags

**Value:** meaningful quality improvement over single-shot generation. Turns the tool into more of an agent than a script.
**Cost:** 3–5x LLM calls per run (variant-dependent). Real complexity to build (state management, convergence criteria, avoiding infinite loops). No new infrastructure beyond what's already there.

This slots between Path 1 (retrieval tweaks) and Path 2 (embeddings) in complexity — retrieval stays as-is, generation gets more sophisticated. Personas are configurable per spec type, so a straightforward feature spec might use dev/product/QA; a path-planning algorithm spec might invoke the Knowledge Engineer persona.

### Path 2 — Embeddings (proper RAG)

Semantic similarity scoring instead of keyword counting. The "right answer" for the shallow-match problem.

**Value:** best quality. Semantic-depth discrimination. Scales to large corporations, not just our specific team.

**Cost of NOT doing this:** for a small POC corpus, keyword+expansion is fine. For a client engagement with real handbooks and real developer questions, keyword hits vocabulary walls. Embeddings become effectively required.

### Path 3 — Copilot Extension pivot

If the client uses **Copilot Enterprise** with connected knowledge bases (indexed Confluence / SharePoint / etc.), we might not need to build any of the retrieval pipeline ourselves — we'd be a Copilot Extension wrapping the spec-generation flow, and Copilot handles retrieval.

**Value:** could be a massive shortcut. Also possible it doesn't work at all (Copilot Enterprise's native knowledge bases are strong on GitHub but weaker on Confluence). Worth investigating before committing to more retrieval work at the client.