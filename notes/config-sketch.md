# Runtime config — design sketch

Status: **sketch, not started**. Written 2026-08-19.

## Why

Current pattern: sources auto-enable based on presence of their env vars. `drive.ts` checks `GOOGLE_APPLICATION_CREDENTIALS`; missing → skip. Same for every source. Zero config file, zero maintenance.

Fine for a POC with one operator. Breaks down when:

- The same codebase runs for multiple clients with different source subsets.
- We want a "demo mode" (SharePoint-only) vs "full pipeline" without editing `.env`.
- Per-source options need to vary (Drive folder ID for team A vs team B, search limits, char budgets).
- Teammates want to save their preferred setup rather than re-editing `.env` per run.

## The 12-factor split

- **Env vars = secrets.** Tokens, client secrets, PATs. Rotate independently, never in git.
- **Config file = behavior.** Which sources run, what limits, what site/folder to point at, what to prioritize.

Env can still hold references (`SHAREPOINT_SITE_ID` is arguably a reference, not a secret) — but the *decision* of "should we hit SharePoint at all" moves to config.

## Shape (proposed)

```jsonc
// config/default.json
{
  "sources": {
    "ado":        { "enabled": true },
    "github":     { "enabled": true, "repos": ["owner/repo1", "owner/repo2"] },
    "confluence": { "enabled": true, "space": "ENG" },
    "drive":      { "enabled": false },
    "sharepoint": { "enabled": true, "siteId": "tenant.sharepoint.com,guid,guid", "limit": 25 }
  },
  "pipeline": {
    "charBudget": 120000,
    "maxKeywords": 8
  },
  "llm": {
    "model": "claude-sonnet-4-5-20250929",
    "viaCli": false
  }
}
```

- `enabled: false` → source is skipped even if env vars are set. Explicit off-switch.
- Per-source options (`repos`, `space`, `siteId`, `limit`) move out of env and into config.
- Env keeps only the secret-y bits (tokens, secrets, tenant/client IDs).

## Selection

CLI flag:

```
npm run spec -- "..." --config config/client-a.json
```

Default: `config/default.json`. Env var override: `ROSY_CONFIG=config/client-a.json`.

Ship a few named presets:

- `config/default.json` — everything on, matches current implicit behavior.
- `config/sharepoint-only.json` — for demos.
- `config/no-drive.json` — matches Nina's current setup post-SharePoint.
- `config/client-<name>.json` — one per real engagement. `.gitignore` these if they contain client-specific paths.

## Loading + validation

- Load JSON at `main()` entry.
- Validate with Zod schema (`src/lib/config.ts` — new file).
- Pass validated config through the pipeline as a typed object; sources read their slice from the passed config, not from `process.env` (env still read for secrets).

## Migration from current pattern

Backwards-compatible in one pass:

1. Add config loader + schema.
2. Default config file matches current implicit behavior (all sources enabled).
3. Each source's `search()` accepts an optional config slice; falls back to env when config is absent. Small change per source.
4. When ready to fully cut over, delete the env-only paths from each source.

Or breaking-change all at once — smaller diff but requires everyone to write a config on the same day. For a small team, batch it.

## Not this

- **Not a giant framework.** JSON + Zod validation + one CLI flag. ~150 LOC total.
- **Not a DSL.** No expressions, no conditionals in config. Static values only.
- **Not a database.** File-based, git-tracked (except client-specific files).
- **Not per-user preferences.** Named preset files that anyone on the team can use.

## Rough build order (when we come back to this)

1. `src/lib/config.ts` — Zod schema for the config shape, loader function.
2. `config/default.json` — matches current behavior.
3. Wire `main()` to accept `--config` flag, load + validate.
4. Thread config into `collect.ts` — replace the per-source `wants()` check with `config.sources.<name>.enabled`.
5. Each source's `search()` accepts optional config slice, falls back to env.
6. Ship a couple of preset configs (`sharepoint-only.json`, etc.).
7. Update `SETUP.md` and `CLAUDE.md` to mention config selection.

Estimated ~200 LOC across the loader, schema, and per-source wiring. Half a day.

## Open decisions

1. **JSON or YAML?** JSON = zero deps, uglier for humans. YAML = one dep (`yaml`), better multiline strings. Recommend JSON for a POC.
2. **How to handle secrets referenced in config?** e.g., `{ "sharepoint": { "credentialsFrom": "MICROSOFT_*" } }` — probably over-engineered; secrets stay in env with fixed names.
3. **Merge behavior across configs?** e.g., `--config a.json --config b.json` merges? Recommend no — one config file, no merging, less to reason about.
4. **When to build?** Not for the POC. Build when the 2nd real engagement forces the issue.
