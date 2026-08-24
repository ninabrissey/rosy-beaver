# Rosy Beaver

A Node CLI that drafts technical specs by pulling context from multiple disconnected systems — Azure DevOps, GitHub, Confluence, SharePoint, and (optionally) Google Drive — and handing the assembled context to Claude. The output is a work item created in Azure DevOps with a generated `spec.md` attached.

Built as a reference implementation an enterprise team can extend or rewrite with confidence, not a throwaway one-shot.

> **Status (2026-08-24): Pinned.** Active development is paused while we investigate what's possible with the client's GitHub Copilot setup. See **[STATUS.md](./STATUS.md)** for the full state snapshot and how to pick this back up.

## What it does

- **Fans out to five source systems in parallel** (ADO, GitHub, Confluence, SharePoint, Drive) for a single free-text prompt. Each source is read-only.
- **Chunks long PDFs by their table of contents** — each section becomes retrievable independently, with section-title + page-range citations in the LLM output.
- **Optional LLM keyword expansion** (`--expand-keywords`) to bridge vocabulary gaps between prompts and docs (e.g. query says "earthquake," manual says "seismic activity").
- **Extracts related diagrams** (Mermaid + Draw.io) from the collected context.
- **Generates a spec via Claude**, using template variants for `Epic` vs `Issue`.
- **Writes the draft to Azure DevOps** as a work item + attached `spec.md`.
- **Runs read-only against source systems** — the only write is the ADO draft.

## Quick example

```bash
npm run doctor                                                     # verify env is set up
npm run spec -- "rate-limit the /export endpoint"                  # end-to-end run
npm run spec -- "how do we detect anomalies" --expand-keywords     # with LLM query expansion
npm run spec -- "..." --dry-run --collect-only                     # inspect the context bundle only
```

## Learn more

- **[SETUP.md](./SETUP.md)** — zero-to-first-spec walkthrough (~20 min)
- **[CLAUDE.md](./CLAUDE.md)** — architecture, conventions, gotchas, run commands
- **[STATUS.md](./STATUS.md)** — current project state, what's paused, how to resume
- **[docs/](./docs/)** — spec templates (`SPEC-EPIC.md`, `SPEC-ISSUE.md`) + ADO API rules cited by the code
- **[notes/](./notes/)** — design sketches, setup walkthroughs, and the current leads briefing (`retrieval-status-briefing.md`)
