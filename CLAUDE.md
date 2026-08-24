# Rosy Beaver

Node CLI POC that generates draft technical specs by pulling context from four disconnected systems — Azure DevOps, GitHub, Confluence, Google Drive — and handing it to Claude. Output lands in ADO as a work item with the generated `spec.md` attached.

Built to be **a reference implementation** an enterprise team can extend or rewrite with confidence, not a throwaway one-shot.

## Stack

- **Node 22+** with ESM (`type: "module"`).
- **TypeScript 5+ strict**, no build step in dev — `tsx` runs `.ts` files directly.
- **Zod 4** for runtime validation at raw-fetch source boundaries (not needed for typed SDKs).
- **Vitest** for unit + integration tests.
- **Prettier** for formatting (no ESLint yet).
- Path aliases via Node's `imports` field + tsconfig `paths` (`#lib/*`, `#sources/*`, `#pipeline/*`, `#output/*`).

## Run commands

```bash
npm run spec -- "<free-text prompt>"                 # full pipeline: collect → LLM → create ADO draft
npm run spec -- "<prompt>" --dry-run                 # skip ADO write, keep local out/<slug>.md
npm run spec -- "<prompt>" --collect-only            # just print the context bundle
npm run spec -- "<prompt>" --source github           # limit to one source (repeatable)
npm run spec -- "<prompt>" --via-cli                 # force LLM through `claude -p` subprocess
npm run seed-ado                                      # seed Rosy Beaver Epic + child items into ADO
npm run debug-drive                                   # list every file the service account can see
npm test                                              # run vitest once
npm run test:watch                                    # vitest in watch mode
npm run typecheck                                     # tsc --noEmit
npm run format                                        # prettier --write
```

## Architecture

```mermaid
graph LR
  Prompt[CLI prompt] --> Collect[pipeline/collect.ts]
  Collect --> ADO[sources/ado.ts]
  Collect --> GH[sources/github.ts]
  Collect --> Conf[sources/confluence.ts]
  Collect --> Drive[sources/drive.ts]
  Collect --> SP[sources/sharepoint.ts]
  ADO & GH & Conf & Drive & SP --> Rank[rank + trim + diagram extract]
  Rank --> LLM[pipeline/llm.ts]
  LLM --> Write[output/ado-writer.ts]
  LLM --> Local[out/&lt;slug&gt;.md]
```

Each source is read-only. `collect.ts` fans out via `Promise.all` with per-source `safeCall` wrappers so one dead source doesn't fail the whole run. The LLM step chooses backend at call time (SDK if `ANTHROPIC_API_KEY` present; else `claude -p` subprocess). Drive is optional (skip by leaving `GOOGLE_APPLICATION_CREDENTIALS` unset); SharePoint is the preferred document source for Microsoft-shop clients.

## Key files

- `src/lib/types.ts` — `SourceItem` discriminated union, plus shared types
- `src/lib/env.ts` — `createEnvLoader<T>(schema, sourceName)` factory; each source owns its own env slice
- `src/lib/fetch.ts` — `fetchWithTimeout` + `withRetry` helpers
- `src/lib/logger.ts` — `info/warn/error/header` wrapping `console`
- `src/sources/{ado,github,confluence,drive,sharepoint}.ts` — one client + colocated Zod schemas per source (Zod skipped on the typed SDKs — `googleapis`, `@microsoft/microsoft-graph-client`)
- `src/pipeline/collect.ts` — keyword extraction, parallel fan-out, dedup, chunk, rank, trim
- `src/pipeline/chunker.ts` — long-doc chunker (TOC-aware for PDFs with outlines, char-based fallback otherwise; sub-page title matching splits multi-section pages)
- `src/pipeline/expand-keywords.ts` — optional LLM-based keyword expansion (opt-in via `--expand-keywords`; adds related synonyms/terms to the base keyword list before source fan-out; graceful failure)
- `src/pipeline/diagrams.ts` — Mermaid + Draw.io extraction
- `src/lib/pdf.ts` — PDF parsing helper (text + per-page text + outline with resolved page numbers via `pdfjs-dist`)
- `src/pipeline/llm.ts` — SDK + CLI subprocess paths, `withRetry` on the SDK path
- `src/output/ado-writer.ts` — `createDraft` (work item + attached `spec.md`) + `createWorkItem` (used by seed script)
- `scripts/generate-spec.ts` — CLI entry point
- `scripts/seed-ado.ts` — one-shot Rosy Beaver seed for the demo Epic + children
- `scripts/debug-drive.ts` — Drive auth + share diagnostic

## Conventions

- **`type` for everything**; `interface` only when required (extending vendor types, declaration merging).
- **`function` keyword** ONLY for exported module-level functions and script entry points (`main`). Everything else — internal helpers, callbacks, iterators, event handlers, comparators — uses arrow functions.
- **Explicit return types** on every exported function. Internal helpers may rely on inference.
- **Zod at raw-fetch boundaries** (ADO, GitHub, Confluence). Skip for `googleapis` and `@anthropic-ai/sdk` (SDKs are typed). Pattern: `Schema.parse(await response.json())` — no `unknown` intermediate.
- **`undefined` for absent**, `null` for explicitly cleared. Maps cleanly to ADO JSON Patch (`undefined` → omit op; `null` → `remove` op; value → `add` op).
- **Throw exceptions**, catch at boundaries. Source clients throw; `collect.ts` `safeCall` catches and logs.
- **Discriminated union on `SourceItem`** — narrow by the `source` tag.
- **`readonly`** on function params and returned array/object types.
- **`async` / `await` + `try/catch`** — no `.then` chains, no `Result<T,E>` monads.
- **`Promise.all` with per-source `safeCall` wrappers** — preserves source-name context in error logs (preferred over `Promise.allSettled`).
- **Per-source `envSchema.parse(process.env)`** via `createEnvLoader`, cached after first call. Fails fast per source with a clear error.
- **Timeouts:** source APIs 30s, LLM SDK 300s, LLM CLI subprocess 600s. **Retry only on LLM**, only on `529`/`502`/`503`/network errors, never on timeout.
- **TSDoc on every exported symbol** — one-line summary plus `@param` / `@returns` / `@throws` where non-obvious.
- **`SCREAMING_SNAKE_CASE`** for module-level literal constants (`MAX_BYTES`, `API_VERSION`). `camelCase` for computed values.
- **Inline TSDoc cites ADO rule IDs** (`/** Basic auth per R1 */`); `docs/ADO-RULES.md` remains authoritative.
- **`kebab-case.ts`** filenames.
- **Colocated tests** as `*.test.ts` next to the module.

## Env vars

Full list in `.env.example`. Get credentials:

- **ADO**: PAT with Work Items (Read, Write, & Manage) scope; `ADO_ORG`, `ADO_PROJECT`, `ADO_PAT`
- **GitHub**: fine-grained PAT with `Contents: Read` on the target repo; `GITHUB_TOKEN`, `GITHUB_REPOS`
- **Confluence**: Atlassian API token at id.atlassian.com/manage-profile/security/api-tokens; `CONFLUENCE_BASE_URL`, `CONFLUENCE_EMAIL`, `CONFLUENCE_TOKEN`, `CONFLUENCE_SPACE`
- **SharePoint**: Entra app-only auth via `Sites.Selected` + per-site grant. Shared across teammates (app-only auth, not user-tied). `MICROSOFT_TENANT_ID`, `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`, `SHAREPOINT_SITE_ID`. See `notes/microsoft-setup.md` for the walkthrough.
- **Google Drive (OPTIONAL)**: service account JSON; skip by leaving these unset. `GOOGLE_APPLICATION_CREDENTIALS`, `DRIVE_FOLDER_ID`
- **Anthropic**: API key (optional; falls back to `claude -p` subprocess if unset); `ANTHROPIC_API_KEY`

The `MICROSOFT_*` vars are shared across all Microsoft Graph sources (SharePoint now, future Teams). `SHAREPOINT_SITE_ID` and future `TEAMS_TEAM_IDS` are source-specific.

## Known gotchas

- **Shell env overrides `.env`.** Node's `--env-file` does NOT override vars already exported in your shell. `generate-spec` has a preflight check that warns you which vars are being overridden. Fix: `unset <VAR>` or `set -a; source .env; set +a`.
- **`docs/ADO-RULES.md`** is the source of truth for ADO API quirks (~20 rules discovered the hard way). Code cites rule IDs inline in TSDoc.
- **GitHub issues are NOT queried.** By project convention, all issues live in ADO. `src/sources/github.ts` deliberately does not call `/search/issues`. See memory `feedback_no_github_issues.md`.
- **Confluence storage-format mermaid extraction is broken.** Confluence wraps code blocks in `<ac:structured-macro>`; the tag-stripping in `sources/confluence.ts` fragments any Mermaid inside. Not blocking (Mermaid still works from GitHub + Drive).
- **GitHub Code Search index lags for new/private repos.** That's why `sources/github.ts` uses the Git Trees + Contents APIs instead of `/search/code`.
- **ADO Basic template rejects `Bug`/`Feature`/`User Story`.** Basic supports only Epic/Issue/Task. Use `--child-type` in `seed-ado.ts` for other templates.
- **Drive uploaded `.md` files come through with varying mimes** — `text/markdown`, `text/x-markdown`, or `text/plain` depending on upload path. `sources/drive.ts` filters by filename extension, not mime.
- **SharePoint uses `Sites.Selected`, not `Sites.Read.All`.** App has zero site access by default; each site owner explicitly grants read via a Graph POST. Enterprise IT will require this pattern, so we use it in dev too — same code path, matching enterprise posture. See `notes/microsoft-setup.md` for the grant call.
- **SharePoint file extraction uses PDF-convert.** Word/Excel/PowerPoint fetched with `?format=pdf` and parsed via `src/lib/pdf.ts` (pdfjs-dist). Simple, but PDF layout artifacts may waste tokens. TODO in `sources/sharepoint.ts` header — reassess after real-data token counts.
- **Chunker runs AFTER dedup, BEFORE rank/trim.** Order matters: chunks share their parent doc's URL, so deduping after chunking would silently drop all but the first chunk. See `pipeline/collect.ts` and `pipeline/chunker.ts` header.
- **TOC-aware chunking depends on PDF outline (bookmarks) being present.** Most technical manuals have them; older/scanned PDFs may not. Chunker falls back to char-based chunking with 200-char overlap when no outline is available. Only PDFs (native or Graph-converted from Word/Excel/PowerPoint) can have outlines — Confluence/ADO/Teams/markdown docs always go char-based when they exceed the 8,000-char threshold.
- **Chunk provenance in citations.** When a chunk comes from a TOC-aware split, the URL line in the bundle is `URL: <url>, § "<section>", pp. X–Y`. Char-based chunks and short docs show only the URL. LLM should follow the same format for source citations.
- **Keyword expansion is opt-in and always additive.** `--expand-keywords` calls Claude to add related terms to the base keyword list (e.g. "authentication" → "login, sso, session, credentials"). Base keywords are always retained and take priority. Any failure in the expansion call (timeout, API error, malformed response) falls back to base keywords with a warning — never fails the pipeline. Total keywords capped at 15 to keep source queries cheap. This is NOT a substitute for embeddings — improves keyword match for common vocabulary drift but won't bridge large semantic gaps ("credential validation subsystem" vs "auth").

## Non-goals for this POC

- ESLint (Prettier only)
- Live integration tests (mocked `fetch` only)
- CI/CD
- Coverage thresholds
- Bundling / production build
- Confluence-storage-format spec output (goes to ADO instead)
- ADO Wiki page output (attachment-only)
- MCP servers
- In-tool agent architecture (multi-step planner/executor/reviewer) — future work
- Custom Claude Code subagents (`.claude/agents/*.md`)

## Working style with AI collaborators

- **Push back when the user's direction conflicts with best practices.** Explain concrete tradeoffs. Update your position if their counter-argument is stronger. Never silently agree. See memory `feedback_push_back_on_bad_calls.md`.
- **Reference `docs/ADO-RULES.md`** rather than re-deriving ADO API knowledge from trial and error.
- **Read `docs/SPEC-EPIC.md` / `docs/SPEC-ISSUE.md`** when working on spec generation — one is picked as the LLM system prompt scaffold based on `--type` (`Epic` → SPEC-EPIC.md, everything else → SPEC-ISSUE.md).
- Docs folder is auto-loaded via `.claude/settings.json` → `additionalDirectories: ["docs"]`.
- **Apply least-privilege by default when recommending permissions or scopes.** Before suggesting any `.All` or admin-consent-required scope (Microsoft Graph, ADO, GitHub, Google), always:
  1. State the narrowest scope that actually satisfies the call being made.
  2. Explain what data the scope *actually* grants access to (not what the name implies — Microsoft's `.All` in particular is misleading).
  3. Offer a workaround that skips the Graph call entirely if one exists (e.g., getting a team ID from the Teams client URL instead of calling `/me/joinedTeams`).
  4. If a broad scope is genuinely load-bearing with no narrower alternative, say so explicitly with reasoning — don't just recommend it.
  See memory `feedback_least_privilege_permissions.md`.
- **UI walkthroughs must be paste-and-click precise.** Never say "in Teams" or "in SharePoint" — those have multiple entry points and cost round-trips. Every walkthrough step must:
  1. Name the exact URL (Teams admin center `admin.teams.microsoft.com` vs Teams client `teams.microsoft.com` vs Teams Developer Portal `dev.teams.microsoft.com` vs Graph Explorer `developer.microsoft.com/en-us/graph/graph-explorer`, etc.) — never assume she can guess which one.
  2. Give pre-filled URLs with values already substituted where possible (paste this URL into Graph Explorer's URL bar, verb GET, click Run query).
  3. Name every button, tab, and menu explicitly (gear icon at top-right → Consent to permissions → search X → click Consent) — no vague "look for the settings."
  4. Use numbered lists with the click target at the start of each step. Preemptively describe recovery paths for expected failures (401/403 → consent this scope, retry).
  See memory `feedback_precise_ui_instructions.md`.
- **This POC's own permissions follow least-privilege.** Never recommend broadening them for convenience. Baseline:
  - SharePoint: `Sites.Selected` (not `Sites.Read.All`) + per-site read grant via Graph POST — see `notes/microsoft-setup.md`.
  - Teams: RSC via `teams-app/manifest.template.json` (`ChannelMessage.Read.Group`, `ChannelSettings.Read.Group`) — per-team consent at install time, not tenant-wide.
  - ADO / GitHub / Confluence: per-teammate PATs, not shared service credentials — preserves per-user audit trail.
  - Microsoft app-only auth is the exception (shared across teammates) because app-only auth by definition has no user identity to audit. That tradeoff is documented in SETUP.md step 5.
