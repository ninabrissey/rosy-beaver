# Draft-review loop — design sketch

Status: **sketch, not decided**. Written 2026-08-17.

## Why

Today `generate-spec.ts` is single-shot: prompt → collect → LLM → write to ADO. If the draft isn't quite right, you edit it by hand in ADO or re-run from scratch.

A draft-review loop lets the user iterate on the draft in-CLI before it hits ADO: see the draft, request tweaks in natural language, view a diff, accept or quit. Complementary to (and a natural stepping stone toward) the planner/executor/reviewer agent architecture that's on the roadmap.

## Related ideas (not this sketch)

The wider brainstorm covered four options; this doc only sketches option 3.

1. **Clarifying-questions pass** — LLM asks 2–3 questions before generation.
2. **Agent architecture** — planner → executor → reviewer.
3. **Draft-review loop** — this doc.
4. **Structured brief input** — `--prompt-file brief.md` with typed sections.

Options 1, 3, and 4 compose cleanly with 2 when we get there.

## CLI UX (target shape)

```
$ npm run spec -- "rate-limit the /export endpoint" --review

Prompt: rate-limit the /export endpoint
Collecting context from sources...
Collected 14 item(s) across [ado, github, confluence, drive].
Calling Claude... done  (12,300 tok)

Local copy: out/rate-limit-the-export-endpoint.v1.md

----- DRAFT (v1) -----
# Rate-limit /export endpoint
## Problem
...
## Proposed design
...

What next? [a]ccept · [r]evise · [d]iff · [q]uit  > r

Revision request (empty line to send, `.` to cancel):
> tighten the non-functional section, and add a section
> on migration from the existing per-user throttle.
>
Calling Claude... done  (3,100 tok)

----- DRAFT (v2) -----  (revised: tightened NFRs + added Migration section)
...

What next? [a]ccept · [r]evise · [d]iff · [q]uit  > d
--- v1 → v2 ---
+ ## Migration
+ Existing per-user throttle in `middleware/throttle.ts`...
- ## Non-functional requirements
- (verbose original)
+ ## Non-functional requirements
+ (tightened)

What next? > a
Creating draft in ADO...
Done. Work item [4821] created.
```

UX choices:
- Single-key prompt (`a/r/d/q`); revision text is multi-line, terminated by blank line.
- Diff view so the user isn't re-reading the whole spec every iteration.
- Version-tagged local files: `out/<slug>.v1.md`, `.v2.md`, … Final accepted version also written as `out/<slug>.md`.
- Loop is **opt-in** via `--review`, so unattended/scripted runs keep working.

## Code shape

One new module + a few small helpers + one entry-point change. Nothing else touches.

### New: `src/pipeline/review-loop.ts`

```ts
export type ReviewDecision =
  | { readonly kind: 'accept'; readonly final: LlmResult }
  | { readonly kind: 'quit' };

export type ReviewLoopOptions = {
  readonly maxIterations?: number;   // default 5
  readonly onIteration?: (n: number, result: LlmResult) => void;
};

/**
 * Interactive draft → revise loop. Returns the accepted draft, or 'quit'.
 * The initial draft is passed in; the loop only calls the LLM on revision.
 */
export async function runReviewLoop(
  initial: LlmResult,
  prompt: string,
  contextBundle: string,
  opts?: ReviewLoopOptions,
): Promise<ReviewDecision> { /* ... */ }
```

### New: `llm.revise()` in `src/pipeline/llm.ts`

```ts
export async function revise(
  currentDraft: string,
  feedback: string,
  originalPrompt: string,
  contextBundle: string,
  opts?: GenerateOptions,
): Promise<LlmResult>
```

Reuses backend selection (SDK vs CLI), retry, timeouts. Different system prompt (see below).

### Change: `scripts/generate-spec.ts`

- Add `--review` and `--max-revisions <n>` flags.
- After the first `llm.generate(...)`, if `args.review`: call `runReviewLoop(...)`.
- ADO write only happens on `accept`, not on `quit`.

### Small helpers

- `src/lib/prompt.ts` — thin wrapper over `node:readline/promises` for single-key + multi-line inputs. Isolate so a nicer TUI (e.g. `@inquirer/prompts`) can slot in later.
- `src/lib/diff.ts` — line-level diff. Options: dep-free custom impl, `diff` npm package, or shell out to `diff -u`.

## Revision prompt strategy

Two shapes considered:

### Option A — full re-draft with feedback (recommended)

```
System: You are revising an existing spec based on user feedback.
        Preserve everything except what the feedback targets.
        Return the complete revised markdown.

User: # Original ask
      <prompt>

      # Context bundle
      <bundle>

      # Current draft
      <currentDraft>

      # Revision request
      <feedback>
```

- **Pros:** simple, output is always a complete spec, no post-processing.
- **Cons:** high output-token cost per revision.

### Option B — patch-style

Ask for a unified diff or section-scoped replacements; apply locally.

- **Pros:** cheap revisions.
- **Cons:** brittle — malformed diffs, section drift, more code paths.

**Pick A for the POC.** Token cost is real but reliability wins. `out/usage.md` already tracks per-call cost so overspend will be visible.

## State carried between iterations

- **Kept in memory**: `bundle`, `keywords`, `sourcesUsed`, iteration counter, all draft versions.
- **Not re-fetched**: sources hit once at the top. Revisions only re-call the LLM.
- **Written to disk each iteration**: `out/<slug>.v<n>.md` — easy `diff` externally, paper trail if the process crashes.
- **Usage log**: one row per LLM call (initial + each revision) → `out/usage.md` shows session cost.

## Interaction with existing flags

| Flag | Behavior with `--review` |
|---|---|
| `--dry-run` | Loop runs; on accept, skips ADO write (same as today's dry-run). |
| `--collect-only` | Loop is skipped entirely (no LLM ran). |
| `--via-cli` | Passed through to both `generate` and `revise`. |
| `--source` | No interaction. |
| `--type` | Used only on final ADO write. |

## Open decisions

1. **Opt-in (`--review`) or opt-out (`--no-review`)?** Leaning opt-in for POC — keeps scripted runs unattended.
2. **Max iterations cap?** Default 5, error at 6. Prevents runaway spend.
3. **Section-scoped revision as sugar?** `[r]evise` first asks "which section?", then feeds only that section back. Cleaner UX, more code. Skip for v1.
4. **"Regenerate from scratch" option?** Uppercase `[R]edo` for unrescuable drafts. Cheap to add.
5. **Persist review sessions across crashes?** Probably no for POC — versioned files on disk are enough.
6. **Diff implementation:** dep-free vs `diff` package vs shell out. Leaning shell out (`diff -u`) — zero deps, POSIX-standard, output is already familiar.

## Rough build order (when we come back to this)

1. `src/lib/prompt.ts` (readline wrapper) + a couple unit tests with piped stdin.
2. `llm.revise()` — same backend plumbing as `generate()`, new system prompt.
3. `runReviewLoop()` — pure orchestration, easy to test with a stub LLM.
4. Wire `--review` into `generate-spec.ts`.
5. Diff view (`src/lib/diff.ts` or shell out).
6. Versioned file writes + usage log integration.
7. Manual end-to-end pass; then decide on section-scoped revision.

Estimated LOC: ~300 new, ~30 changed in `generate-spec.ts`. Half a day if the shape holds.
