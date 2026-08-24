/**
 * GitHub docs fetcher across configured repos.
 *
 * Fetches markdown/text docs from each configured repo via the Git Trees +
 * Contents APIs. Deliberately does NOT query `/search/issues` — in this
 * project, issues live in Azure DevOps (see memory
 * `feedback_no_github_issues.md`).
 *
 * Why not `/search/code`? GitHub's code search index for private repos lags
 * arbitrarily (minutes to hours after push) and fine-grained tokens have
 * inconsistent support. Fetching via the Git Trees + Contents APIs works
 * immediately regardless of indexing state.
 */

import { z } from 'zod';
import { createEnvLoader } from '#lib/env.js';
import { fetchWithTimeout } from '#lib/fetch.js';
import { error, info, warn } from '#lib/logger.js';
import type { GithubItem } from '#lib/types.js';

const SOURCE_NAME = 'github';
const REQUEST_TIMEOUT_MS = 30_000;
/** Extensions we can meaningfully feed to the LLM as text. */
const DOC_SUFFIXES = /\.(md|markdown|txt|mdx|rst)$/i;
/** Cap files per repo so we don't burn rate limit on huge repos. */
const MAX_DOCS_PER_REPO = 20;
/** Skip anything larger than this. Protects against giant generated docs. */
const MAX_BYTES = 200_000;

const env = createEnvLoader(
  z.object({
    GITHUB_TOKEN: z.string().optional(),
    GITHUB_REPOS: z.string().optional(),
  }),
  SOURCE_NAME,
);

const getRepos = (): readonly string[] =>
  (env().GITHUB_REPOS ?? '')
    .split(',')
    .map((r) => r.trim())
    .filter(Boolean);

const headers = (): Record<string, string> => {
  const token = env().GITHUB_TOKEN;
  const h: Record<string, string> = { Accept: 'application/vnd.github+json' };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
};

const RepoMetaSchema = z.object({
  default_branch: z.string(),
});

const TreeEntrySchema = z.object({
  path: z.string(),
  type: z.string(),
  size: z.number().optional(),
});

const TreeResponseSchema = z.object({
  tree: z.array(TreeEntrySchema).optional(),
  truncated: z.boolean().optional(),
});

const ContentResponseSchema = z.object({
  content: z.string().optional(),
  encoding: z.string().optional(),
  html_url: z.string().optional(),
});

const repoMeta = async (repo: string): Promise<z.infer<typeof RepoMetaSchema> | undefined> => {
  const response = await fetchWithTimeout(
    `https://api.github.com/repos/${repo}`,
    { headers: headers() },
    REQUEST_TIMEOUT_MS,
  );
  if (!response.ok) {
    error(SOURCE_NAME, `repo lookup failed for ${repo} (${response.status})`);
    return undefined;
  }
  return RepoMetaSchema.parse(await response.json());
};

const repoTree = async (
  repo: string,
  branch: string,
): Promise<readonly z.infer<typeof TreeEntrySchema>[]> => {
  const url = `https://api.github.com/repos/${repo}/git/trees/${branch}?recursive=1`;
  const response = await fetchWithTimeout(url, { headers: headers() }, REQUEST_TIMEOUT_MS);
  if (!response.ok) {
    error(SOURCE_NAME, `tree fetch failed for ${repo}@${branch} (${response.status})`);
    return [];
  }
  const parsed = TreeResponseSchema.parse(await response.json());
  if (parsed.truncated) {
    warn(SOURCE_NAME, `tree truncated for ${repo} — some files not listed`);
  }
  return parsed.tree ?? [];
};

const fetchFileContent = async (
  repo: string,
  path: string,
): Promise<{ readonly text: string; readonly htmlUrl: string | undefined } | undefined> => {
  const url = `https://api.github.com/repos/${repo}/contents/${encodeURI(path)}`;
  const response = await fetchWithTimeout(url, { headers: headers() }, REQUEST_TIMEOUT_MS);
  if (!response.ok) return undefined;
  const parsed = ContentResponseSchema.parse(await response.json());
  if (!parsed.content || parsed.encoding !== 'base64') return undefined;
  return {
    text: Buffer.from(parsed.content, 'base64').toString('utf8'),
    htmlUrl: parsed.html_url,
  };
};

/**
 * Rank docs by "reader would open this first" — README before ARCHITECTURE
 * before anything in docs/ before other markdown.
 */
const priority = (path: string): number => {
  const p = path.toLowerCase();
  if (/^readme\.(md|markdown|txt)$/.test(p)) return 0;
  if (/^architecture\.(md|markdown|txt)$/.test(p)) return 1;
  if (p.startsWith('docs/')) return 2;
  return 3;
};

const fetchDocsFromRepo = async (repo: string): Promise<readonly GithubItem[]> => {
  const meta = await repoMeta(repo);
  if (!meta) return [];

  const tree = await repoTree(repo, meta.default_branch);
  const docs = tree
    .filter((t) => t.type === 'blob' && DOC_SUFFIXES.test(t.path))
    .filter((t) => (t.size ?? 0) <= MAX_BYTES)
    .toSorted((a, b) => priority(a.path) - priority(b.path))
    .slice(0, MAX_DOCS_PER_REPO);

  const out: GithubItem[] = [];
  for (const f of docs) {
    const content = await fetchFileContent(repo, f.path);
    if (!content) continue;
    out.push({
      source: 'github',
      kind: 'doc',
      title: `${repo}:${f.path}`,
      description: content.text.slice(0, 4000),
      rawContent: content.text,
      url: content.htmlUrl ?? `https://github.com/${repo}/blob/${meta.default_branch}/${f.path}`,
    });
  }
  return out;
};

/**
 * Fetch documentation files from every configured GitHub repo.
 *
 * @param _keywords - accepted for interface parity with other sources; not used
 *   (ranking happens later in `collect.ts` by keyword-hit count)
 * @returns array of shaped `GithubItem`s for the collector
 */
export async function search(_keywords: readonly string[]): Promise<readonly GithubItem[]> {
  const repos = getRepos();
  if (repos.length === 0) {
    warn(SOURCE_NAME, 'GITHUB_REPOS not set, skipping');
    return [];
  }
  const results: GithubItem[] = [];
  for (const repo of repos) {
    const docs = await fetchDocsFromRepo(repo);
    results.push(...docs);
  }
  info(SOURCE_NAME, `${results.length} result(s)`);
  return results;
}
