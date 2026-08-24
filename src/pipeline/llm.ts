/**
 * Single-shot spec generation via Claude.
 *
 * Two backends, chosen at call time:
 * - **SDK path** (`@anthropic-ai/sdk`) — real usage numbers, real model name.
 * - **CLI path** (`claude -p` subprocess) — reuses Claude Code's existing
 *   auth (subscription / enterprise SSO). No usage numbers.
 *
 * Selection order:
 * 1. `viaCli` option (explicit override) — forces CLI regardless of env.
 * 2. `ANTHROPIC_API_KEY` present — SDK path.
 * 3. Otherwise — CLI fallback.
 *
 * Retry policy: LLM only, on `529 Overloaded` / `502` / `503` / network
 * errors. Never on timeout. Source APIs get no retry — the human handles it.
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import Anthropic from '@anthropic-ai/sdk';
import { header } from '#lib/logger.js';
import { withRetry } from '#lib/fetch.js';
import type { LlmResult } from '#lib/types.js';

const MODEL = process.env.CLAUDE_MODEL ?? 'claude-sonnet-4-5-20250929';
const MAX_OUTPUT_TOKENS = 8_000;
const LLM_SDK_TIMEOUT_MS = 300_000;
const LLM_CLI_TIMEOUT_MS = 600_000;
const LLM_RETRY_ATTEMPTS = 3;
const LLM_RETRY_BACKOFF_MS = 1_000;
const CLI_MAX_BUFFER_BYTES = 50 * 1024 * 1024;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DOCS_DIR = path.join(__dirname, '..', '..', 'docs');
const TEMPLATE_FALLBACK_FILE = 'SPEC-ISSUE.md';
const TEMPLATE_BY_WORK_ITEM_TYPE: Readonly<Record<string, string>> = {
  epic: 'SPEC-EPIC.md',
  issue: 'SPEC-ISSUE.md',
};

/**
 * Resolve the spec template filename for a given ADO work item type.
 * Case-insensitive. `Epic` uses the epic template; everything else
 * (Issue, Task, Feature, etc.) falls back to the issue template.
 *
 * @param workItemType - ADO work item type (Epic, Issue, Task, etc.)
 * @returns filename relative to `docs/`, e.g. `SPEC-EPIC.md`
 */
export function templateFilenameForType(workItemType?: string): string {
  if (!workItemType) return TEMPLATE_FALLBACK_FILE;
  return TEMPLATE_BY_WORK_ITEM_TYPE[workItemType.toLowerCase()] ?? TEMPLATE_FALLBACK_FILE;
}

const loadTemplate = (filename: string): string =>
  fs.readFileSync(path.join(DOCS_DIR, filename), 'utf8');

const buildSystemPrompt = (template: string): string =>
  [
    'You are a senior engineer writing an internal technical spec.',
    'You will be given (1) a free-text ask, (2) a bundle of context pulled',
    "from your team's project-management, code, documentation, and",
    'collaboration tools (each item is labeled with its source in the',
    'bundle), and (3) any existing diagrams found in that context',
    '(Mermaid and Draw.io XML).',
    '',
    'Produce a markdown spec that follows this template exactly:',
    '',
    '----- TEMPLATE START -----',
    template,
    '----- TEMPLATE END -----',
    '',
    'Rules:',
    '- Cite every non-obvious claim inline as [source: <url>]. When the',
    '  context item includes a section title and/or page range (visible on',
    '  the URL line as `URL: <url>, § "<section>", pp. X-Y`), preserve that',
    '  detail in your citation: [source: <url>, § "<section>", pp. X-Y].',
    '- If context is thin for a section, say so honestly and add an entry',
    "  to 'Risks & Open Questions'. Do not invent facts.",
    '- Include at least one Mermaid diagram if the design has any structural',
    '  or sequential element worth showing. Reference existing diagrams by',
    '  their source URL when you do.',
    '- Keep the tone terse and concrete. No marketing language.',
    '- Return only the filled-in markdown, no preamble.',
  ].join('\n');

const buildUserMessage = (prompt: string, contextBundle: string): string =>
  [
    '# Ask',
    prompt,
    '',
    '# Context bundle',
    contextBundle || '_(no context found — flag this in Open Questions)_',
  ].join('\n');

/** True if an LLM error looks transient enough to warrant a retry. */
const isRetryableLlmError = (err: unknown): boolean => {
  if (err === null || typeof err !== 'object') return false;
  const withStatus = err as { readonly status?: number; readonly code?: string };
  if (withStatus.status === 529 || withStatus.status === 502 || withStatus.status === 503) {
    return true;
  }
  if (withStatus.code === 'ECONNRESET' || withStatus.code === 'ETIMEDOUT') return true;
  return false;
};

const generateViaSdk = async (system: string, user: string): Promise<LlmResult> => {
  const client = new Anthropic({ timeout: LLM_SDK_TIMEOUT_MS });
  const res = await client.messages.create({
    model: MODEL,
    max_tokens: MAX_OUTPUT_TOKENS,
    system,
    messages: [{ role: 'user', content: user }],
  });
  const text = res.content
    .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
    .map((b) => b.text)
    .join('\n');
  return { markdown: text, usage: res.usage, model: res.model };
};

const generateViaCli = (system: string, user: string): Promise<LlmResult> => {
  const combined = `${system}\n\n----- USER MESSAGE -----\n\n${user}`;
  return new Promise((resolve, reject) => {
    const child = spawn('claude', ['-p'], { stdio: ['pipe', 'pipe', 'inherit'] });
    const chunks: Buffer[] = [];
    let byteCount = 0;
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`claude subprocess exceeded ${LLM_CLI_TIMEOUT_MS}ms timeout`));
    }, LLM_CLI_TIMEOUT_MS);

    child.stdout.on('data', (d: Buffer) => {
      byteCount += d.length;
      if (byteCount > CLI_MAX_BUFFER_BYTES) {
        child.kill('SIGKILL');
        clearTimeout(timer);
        reject(new Error('claude stdout exceeded max buffer size'));
        return;
      }
      chunks.push(d);
    });

    child.on('error', (err: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      if (err.code === 'ENOENT') {
        reject(
          new Error('`claude` CLI not on PATH. Install Claude Code or set ANTHROPIC_API_KEY.'),
        );
      } else {
        reject(err);
      }
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`claude subprocess exited with code ${code ?? 'null'}`));
        return;
      }
      resolve({
        markdown: Buffer.concat(chunks).toString('utf8').trim(),
        usage: { input_tokens: 0, output_tokens: 0 },
        model: 'claude-code-cli',
      });
    });

    child.stdin.write(combined);
    child.stdin.end();
  });
};

/** Options for `generateText` — the low-level LLM entry point. */
export type GenerateTextOptions = {
  readonly viaCli?: boolean;
};

/**
 * Low-level LLM call. Picks backend based on env + opts and applies retry
 * on transient failures. Both `generate` (spec generation) and other
 * pipeline steps like `expandKeywords` (query expansion) call this — keeps
 * backend selection and retry policy in one place.
 *
 * @param system - system prompt
 * @param user - user message
 * @param opts.viaCli - force CLI subprocess regardless of env
 * @returns generated text + model + usage
 */
export async function generateText(
  system: string,
  user: string,
  opts: GenerateTextOptions = {},
): Promise<LlmResult> {
  if (opts.viaCli) {
    header('(--via-cli — routing through `claude -p` subprocess.)');
    return generateViaCli(system, user);
  }

  if (process.env.ANTHROPIC_API_KEY) {
    return withRetry(() => generateViaSdk(system, user), {
      attempts: LLM_RETRY_ATTEMPTS,
      backoffMs: LLM_RETRY_BACKOFF_MS,
      isRetryable: isRetryableLlmError,
    });
  }

  header('(No ANTHROPIC_API_KEY — falling back to `claude -p` subprocess.)');
  return generateViaCli(system, user);
}

/** Options for `generate`. */
export type GenerateOptions = {
  readonly viaCli?: boolean;
  readonly workItemType?: string;
};

/**
 * Generate a spec markdown given the user's ask + collected context bundle.
 *
 * @param prompt - user's free-text ask
 * @param contextBundle - concatenated per-source context from the collector
 * @param opts.viaCli - force the CLI subprocess path regardless of env
 * @param opts.workItemType - selects the spec template variant (Epic → SPEC-EPIC.md, else SPEC-ISSUE.md)
 * @returns the generated markdown plus usage and model metadata
 */
export async function generate(
  prompt: string,
  contextBundle: string,
  opts: GenerateOptions = {},
): Promise<LlmResult> {
  const template = loadTemplate(templateFilenameForType(opts.workItemType));
  const system = buildSystemPrompt(template);
  const user = buildUserMessage(prompt, contextBundle);
  return generateText(system, user, { viaCli: opts.viaCli });
}
