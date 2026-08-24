# Status — as of 2026-08-24

**Project pinned.** Active work is pausing so we can investigate what's possible with the client's GitHub Copilot setup before continuing to invest in this pipeline. This doc captures where we left things so the next session (or the next contributor) can pick up cleanly.

For audience-facing framing (tech lead / PM), see `notes/retrieval-status-briefing.md`.
For codebase orientation, see `CLAUDE.md`.

---

## What works today

- **Multi-source retrieval** across ADO, GitHub, Confluence, SharePoint, and (optionally) Google Drive. Each source is read-only, wrapped in `safeCall` so a single source failing doesn't fail the run.
- **PDF chunking** — long PDFs get split by their embedded outline (TOC), each section becomes a retrievable unit with section-title + page-range citations. Sub-page splitting handles multi-section pages via title matching. Char-based fallback for PDFs without outlines.
- **LLM keyword expansion** — opt-in via `--expand-keywords`. Adds related terms to the base keyword list before source fan-out. Graceful failure (returns base keywords with a warning). Multi-word phrases split into tokens for substring matching.
- **Spec generation** — Claude call using either the SDK path (if `ANTHROPIC_API_KEY` set) or the CLI subprocess (`claude -p`, using Claude Code auth). Templates: `docs/SPEC-EPIC.md` for Epic type, `docs/SPEC-ISSUE.md` for everything else.
- **Output** — always writes `out/<slug>.md`; also creates an ADO work item with the spec attached (unless `--dry-run`).
- **Verification** — 49 tests passing (unit + mocked-integration), typecheck clean, doctor script (`npm run doctor`) validates each source's auth.

Full architecture diagram: `notes/retrieval-status-briefing.md` → "How it flows".

---

## Paused work

### Teams source (tasks #7–#11)

Mid-integration when we pinned. State:

- Entra app registration exists (`Sites.Selected` granted for SharePoint; RSC permissions declared in `teams-app/manifest.template.json` for Teams)
- Teams app package uploaded to tenant catalog; **install-in-team step incomplete**
- Code side (`src/sources/teams.ts`) not started

**To resume:**
1. Complete the Graph API install (POST to `/teams/{team-id}/installedApps`) per `notes/teams-app/README.md` step 5–6
2. Get team GUID(s) via Graph Explorer, add to `.env` as `TEAMS_TEAM_IDS`
3. Start task #8 (extract shared Microsoft Graph auth helper) — small refactor that both `sharepoint.ts` and future `teams.ts` will share
4. Build `src/sources/teams.ts` following the SharePoint pattern (task #9–#11)

**Estimated effort to resume:** ~4 hours of coding once the Teams install completes.

---

## Deferred (captured, not blocking)

- **Task #25: Char cap review** — Confluence + GitHub have hardcoded `.slice(0, 4000)` magic numbers; ADO has no explicit cap. Should extract to a shared constant. Chunker handles PDF long-docs but not Confluence long-docs (see also: Path 1 in briefing — extend chunker to non-PDF sources via HTML/Markdown headers).
- **Embeddings (Path 2 in briefing)** — the "right answer" for semantic-depth ranking. Deferred until we know if the Copilot pivot changes the game.
- **Agent loop over generation (Path 1.5 in briefing)** — multi-persona critique or author/reviewer/editor iteration. Meaningful quality improvement over single-shot generation. Includes a Knowledge Engineer / Algorithm Design PhD persona for path-planning specs.
- **Config file** — captured in `notes/config-sketch.md`. Runtime-selectable per-source enable flags + tuning. Not urgent for POC but the natural next abstraction when we have >1 client engagement.
- **Structural header extraction for Confluence/GitHub** — same TOC-chunking pattern as PDFs but for HTML/Markdown headers. ~1 hour of work. See Path 1 in briefing.

---

## Immediate next direction — GitHub Copilot pivot

While permissions and security-champion conversations are in progress, we're switching focus to explore what's possible with the client's GitHub Copilot setup.

**Not a discard of current work.** The connectors, chunker, expansion, and template scaffolding all carry forward regardless of the direction. What might change is the surface layer (CLI vs Copilot Extension) and the retrieval layer (ours vs Copilot Enterprise's native indexed knowledge bases).

**Investigation framework:** `notes/copilot-investigation.md` — questions to answer, decisions to make, spikes to run.

---

## How to pick this back up

1. **Verify environment:** `npm install`, `npm run doctor`. All sources except Teams should be green.
2. **Read the briefing:** `notes/retrieval-status-briefing.md` — quick refresh on where the retrieval story is.
3. **Read the Copilot investigation:** `notes/copilot-investigation.md` — decides which direction we're actually going.
4. **Check for stale info:** the notes files are the source of truth for design decisions; the code is authoritative for actual behavior. If they disagree, code wins and the notes need updating.
5. **Task list:** all tasks recorded in TaskCreate. #25 (char cap review) and #7–#11 (Teams) are the only pending items from the pinned session.

---

## Key files reference

| File | Purpose |
|---|---|
| `CLAUDE.md` | Codebase orientation, conventions, gotchas — read first for any coding task |
| `SETUP.md` | Per-teammate setup walkthrough (credentials, first run) |
| `docs/ADO-RULES.md` | ADO API quirks — source of truth for ADO behavior |
| `docs/SPEC-EPIC.md` + `SPEC-ISSUE.md` | LLM template scaffolds |
| `notes/retrieval-status-briefing.md` | Audience-facing status doc for leads |
| `notes/microsoft-setup.md` | Entra + SharePoint + RSC walkthrough (personal + enterprise flavors) |
| `notes/teams-app/README.md` | Teams RSC app build/install walkthrough |
| `notes/test-fixtures/dam-manual.md` + `dam-manual.pdf` | Purpose-built test fixture used during retrieval-quality testing (dam operations knowledge base with known signal + noise sections) |
| `notes/config-sketch.md` | Design sketch for the future config file |
| `notes/draft-review-loop-sketch.md` | Design sketch for the agent loop |
| `notes/copilot-investigation.md` | (new) — questions/decisions for the Copilot pivot |
