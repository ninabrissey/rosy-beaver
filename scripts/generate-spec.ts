#!/usr/bin/env -S npx tsx
/**
 * rosy-beaver: multi-source spec generator (POC).
 *
 * Usage:
 *   npm run spec -- "<free-text prompt>" [flags]
 *
 * Flags:
 *   --dry-run              collect + LLM, write ./out/<slug>.md, skip ADO
 *   --type <TypeName>      work item type to create (default: Issue)
 *   --source <name>        limit collection to one source (ado|github|confluence|drive|sharepoint).
 *                          Repeatable. Useful for smoke-testing auth per source.
 *   --collect-only         run collection only, print the bundle, skip LLM + ADO
 *   --expand-keywords      call the LLM to expand the base keyword list with related
 *                          synonyms/terms before querying sources. Adds one small LLM
 *                          call (~100 tokens each way) and modest latency. Degrades
 *                          to base keywords if the expansion call fails.
 *   --via-cli              force LLM through `claude -p` subprocess, ignoring any
 *                          ANTHROPIC_API_KEY in the environment.
 */

import fs from 'node:fs';
import path from 'node:path';
import { collect } from '#pipeline/collect.js';
import * as llm from '#pipeline/llm.js';
import * as adoWriter from '#output/ado-writer.js';
import { header } from '#lib/logger.js';
import type { SourceName } from '#lib/types.js';

const HEARTBEAT_INTERVAL_MS = 3_000;

type ParsedArgs = {
  readonly prompt: string;
  readonly dryRun: boolean;
  readonly type: string;
  readonly sources: readonly SourceName[];
  readonly collectOnly: boolean;
  readonly viaCli: boolean;
  readonly expandKeywords: boolean;
};

const parseArgs = (argv: readonly string[]): ParsedArgs => {
  let dryRun = false;
  let collectOnly = false;
  let viaCli = false;
  let expand = false;
  let type = 'Issue';
  const sources: SourceName[] = [];
  const positional: string[] = [];
  const validSources: readonly SourceName[] = [
    'ado',
    'github',
    'confluence',
    'drive',
    'sharepoint',
  ];
  const rest = argv.slice(2);

  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--dry-run') dryRun = true;
    else if (a === '--collect-only') collectOnly = true;
    else if (a === '--via-cli') viaCli = true;
    else if (a === '--expand-keywords') expand = true;
    else if (a === '--type') {
      const next = rest[++i];
      if (next !== undefined) type = next;
    } else if (a === '--source') {
      const next = rest[++i];
      if (next !== undefined && (validSources as readonly string[]).includes(next)) {
        sources.push(next as SourceName);
      }
    } else if (a !== undefined) {
      positional.push(a);
    }
  }

  return {
    prompt: positional.join(' ').trim(),
    dryRun,
    type,
    sources,
    collectOnly,
    viaCli,
    expandKeywords: expand,
  };
};

const slugify = (s: string): string => {
  const slug = s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60);
  return slug || 'spec';
};

const firstHeading = (md: string): string | undefined => {
  const m = /^#\s+(.+)$/m.exec(md);
  return m?.[1]?.trim();
};

/**
 * Warn if the shell env is silently overriding values from `.env`. Node's
 * `--env-file` does not overwrite existing env vars, so a shell export of
 * `FOO=` (empty) will beat `FOO=real-value` in `.env`. This has bitten every
 * source setup at least once; the warning saves the next hour.
 */
const checkEnvOverrides = (): void => {
  const envPath = path.join(process.cwd(), '.env');
  if (!fs.existsSync(envPath)) return;

  const overridden: string[] = [];
  for (const raw of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1];
    const rawVal = m[2] ?? '';
    if (key === undefined) continue;
    const envFileVal = rawVal.replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');
    if (process.env[key] !== envFileVal) overridden.push(key);
  }

  if (overridden.length > 0) {
    console.warn('\nWARNING: shell env overrides .env for these vars:');
    for (const k of overridden) console.warn(`  - ${k}`);
    console.warn(
      `Fix: 'unset ${overridden.join(' ')}' in your shell, or 'set -a; source .env; set +a'.\n`,
    );
  }
};

type UsageLogRow = {
  readonly prompt: string;
  readonly model: string;
  readonly inTok: number;
  readonly outTok: number;
  readonly cacheCreate: number;
  readonly cacheRead: number;
  readonly total: number;
  readonly specPath: string;
};

/**
 * Append a row to `out/usage.md`. Creates the file with a header on first run.
 */
const appendUsageLog = (outDir: string, row: UsageLogRow): void => {
  const logPath = path.join(outDir, 'usage.md');
  const tableHeader =
    '# Token usage log\n\n' +
    'One row per `generate-spec.ts` run. Newest at the bottom.\n\n' +
    '| Timestamp (UTC) | Prompt | Model | Input | Output | Total | Cache write | Cache read | Spec |\n' +
    '|---|---|---|---:|---:|---:|---:|---:|---|\n';

  if (!fs.existsSync(logPath)) fs.writeFileSync(logPath, tableHeader);

  const promptCell = row.prompt.replace(/\|/g, '\\|').slice(0, 120);
  const specName = path.basename(row.specPath);
  const line =
    `| ${new Date().toISOString()} ` +
    `| ${promptCell} ` +
    `| ${row.model} ` +
    `| ${row.inTok.toLocaleString()} ` +
    `| ${row.outTok.toLocaleString()} ` +
    `| ${row.total.toLocaleString()} ` +
    `| ${row.cacheCreate.toLocaleString()} ` +
    `| ${row.cacheRead.toLocaleString()} ` +
    `| [${specName}](./${specName}) |\n`;

  fs.appendFileSync(logPath, line);
  console.log(`Usage logged to: ${logPath}`);
};

async function main(): Promise<void> {
  const args = parseArgs(process.argv);
  if (!args.prompt) {
    console.error(
      'Usage: generate-spec.ts "<prompt>" [--dry-run] [--type Feature] [--source X] [--collect-only] [--via-cli]',
    );
    process.exit(1);
  }

  checkEnvOverrides();

  header(`Prompt: ${args.prompt}\n`);
  header('Collecting context from sources...');
  const { bundle, items, keywords, sourcesUsed } = await collect(args.prompt, {
    sourcesOnly: args.sources.length > 0 ? args.sources : undefined,
    expandKeywords: args.expandKeywords,
    viaCli: args.viaCli,
  });
  header(`\nCollected ${items.length} item(s) across [${sourcesUsed}].`);

  if (args.collectOnly) {
    header('\n----- CONTEXT BUNDLE -----\n');
    console.log(bundle || '(empty)');
    return;
  }

  const templateFile = llm.templateFilenameForType(args.type);
  header(`\nTemplate: ${templateFile} (for --type ${args.type})`);

  process.stdout.write('\nCalling Claude');
  // Heartbeat so a slow LLM call doesn't feel hung. Every 3s, print a dot.
  const heartbeat = setInterval(() => process.stdout.write('.'), HEARTBEAT_INTERVAL_MS);
  let result;
  try {
    result = await llm.generate(args.prompt, bundle, {
      viaCli: args.viaCli,
      workItemType: args.type,
    });
  } finally {
    clearInterval(heartbeat);
    process.stdout.write(' done\n');
  }

  const inTok = result.usage.input_tokens ?? 0;
  const outTok = result.usage.output_tokens ?? 0;
  const cacheCreate = result.usage.cache_creation_input_tokens ?? 0;
  const cacheRead = result.usage.cache_read_input_tokens ?? 0;
  const total = inTok + outTok;

  header('\n----- Token usage -----');
  header(`  Model:         ${result.model}`);
  header(`  Input tokens:  ${inTok.toLocaleString()}`);
  header(`  Output tokens: ${outTok.toLocaleString()}`);
  header(`  Total:         ${total.toLocaleString()}`);
  if (cacheCreate > 0 || cacheRead > 0) {
    header(`  Cache write:   ${cacheCreate.toLocaleString()}`);
    header(`  Cache read:    ${cacheRead.toLocaleString()}`);
  }

  const slug = slugify(firstHeading(result.markdown) ?? args.prompt);
  const outDir = path.join(process.cwd(), 'out');
  fs.mkdirSync(outDir, { recursive: true });
  const localPath = path.join(outDir, `${slug}.md`);
  fs.writeFileSync(localPath, result.markdown);
  header(`\nLocal copy: ${localPath}`);

  appendUsageLog(outDir, {
    prompt: args.prompt,
    model: result.model,
    inTok,
    outTok,
    cacheCreate,
    cacheRead,
    total,
    specPath: localPath,
  });

  if (args.dryRun) {
    header('[--dry-run] skipping ADO write.');
    return;
  }

  header('\nCreating draft in ADO...');
  const title = firstHeading(result.markdown) ?? `Draft: ${args.prompt}`.slice(0, 200);
  const created = await adoWriter.createDraft({
    title,
    markdown: result.markdown,
    type: args.type,
  });
  header(`\nDone. Work item [${created.id}] created:\n  ${created.url}`);
  header(`Keywords used: ${keywords.join(', ')}`);
}

main().catch((err) => {
  console.error('\nFatal error:', (err as Error).message);
  process.exit(1);
});
