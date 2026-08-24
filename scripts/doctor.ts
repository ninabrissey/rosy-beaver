#!/usr/bin/env -S npx tsx
/**
 * rosy-beaver doctor: verify every source's env is set and auth actually works.
 *
 * Usage:
 *   npm run doctor
 *
 * Behavior:
 * - Runs an env-override preflight (warns if shell env is shadowing .env).
 * - Pings each source in parallel with a small auth-verifying call:
 *     ADO         → GET /_apis/projects/{project}
 *     GitHub      → GET /user
 *     Confluence  → GET /wiki/api/v2/spaces?limit=1
 *     SharePoint  → GET /sites/{siteId} (verifies Sites.Selected grant + site ID)
 *     Drive       → drive.about.get() + optional folder.get()
 *     Anthropic   → format check only (does not make a paid request)
 * - Prints one line per source: OK / SKIP / FAIL.
 * - Exits 1 if any source is FAIL. SKIP does not fail (optional sources).
 */

import fs from 'node:fs';
import path from 'node:path';
import { google } from 'googleapis';
import { ClientSecretCredential } from '@azure/identity';
import { Client, type AuthenticationProvider } from '@microsoft/microsoft-graph-client';
import { fetchWithTimeout } from '#lib/fetch.js';

const CHECK_TIMEOUT_MS = 10_000;

type Status = 'OK' | 'SKIP' | 'FAIL';
type CheckResult = {
  readonly source: string;
  readonly status: Status;
  readonly message: string;
};

const useColor = process.stdout.isTTY;
const color = (code: string, s: string): string => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);
const STATUS_STYLE: Readonly<Record<Status, string>> = {
  OK: '32', // green
  SKIP: '33', // yellow
  FAIL: '31', // red
};

const formatLine = (r: CheckResult): string => {
  const sourceCell = `[${r.source}]`.padEnd(14);
  const statusCell = color(STATUS_STYLE[r.status], r.status.padEnd(4));
  return `  ${sourceCell} ${statusCell}  ${r.message}`;
};

/** Duplicates the pattern in `scripts/generate-spec.ts`. Kept inline to keep this script self-contained. */
const reportEnvOverrides = (): void => {
  const envPath = path.join(process.cwd(), '.env');
  if (!fs.existsSync(envPath)) {
    console.log('  (no .env in cwd — reading env vars from shell only)\n');
    return;
  }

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
    console.log(color('33', '  Shell env overrides .env for:'));
    for (const k of overridden) console.log(color('33', `    - ${k}`));
    console.log(color('33', `  Fix: 'unset ${overridden.join(' ')}' or 'set -a; source .env; set +a'\n`));
  }
};

const checkAdo = async (): Promise<CheckResult> => {
  const source = 'ado';
  const { ADO_ORG, ADO_PROJECT, ADO_PAT } = process.env;
  if (!ADO_ORG || !ADO_PROJECT || !ADO_PAT) {
    return { source, status: 'FAIL', message: 'missing ADO_ORG / ADO_PROJECT / ADO_PAT (required)' };
  }
  try {
    const auth = `Basic ${Buffer.from(`:${ADO_PAT}`).toString('base64')}`;
    const url = `https://dev.azure.com/${ADO_ORG}/_apis/projects/${encodeURIComponent(ADO_PROJECT)}?api-version=7.1`;
    const res = await fetchWithTimeout(
      url,
      { headers: { Authorization: auth, Accept: 'application/json' } },
      CHECK_TIMEOUT_MS,
    );
    if (!res.ok) {
      const hint =
        res.status === 401 || res.status === 403
          ? ' — check ADO_PAT scope (needs Work Items R/W/M)'
          : res.status === 404
            ? ' — check ADO_ORG / ADO_PROJECT spelling'
            : '';
      return { source, status: 'FAIL', message: `${res.status} ${res.statusText}${hint}` };
    }
    const proj = (await res.json()) as { readonly name?: string };
    return { source, status: 'OK', message: `project "${proj.name ?? ADO_PROJECT}" reachable` };
  } catch (err) {
    return { source, status: 'FAIL', message: (err as Error).message };
  }
};

const checkGithub = async (): Promise<CheckResult> => {
  const source = 'github';
  const { GITHUB_TOKEN, GITHUB_REPOS } = process.env;
  if (!GITHUB_TOKEN && !GITHUB_REPOS) {
    return { source, status: 'SKIP', message: 'not configured (optional)' };
  }
  if (!GITHUB_TOKEN) {
    return { source, status: 'FAIL', message: 'GITHUB_REPOS set but GITHUB_TOKEN missing' };
  }
  try {
    const res = await fetchWithTimeout(
      'https://api.github.com/user',
      {
        headers: { Authorization: `Bearer ${GITHUB_TOKEN}`, Accept: 'application/vnd.github+json' },
      },
      CHECK_TIMEOUT_MS,
    );
    if (!res.ok) {
      const hint = res.status === 401 ? ' — token invalid or revoked' : '';
      return { source, status: 'FAIL', message: `${res.status} ${res.statusText}${hint}` };
    }
    const user = (await res.json()) as { readonly login?: string };
    const repoCount = (GITHUB_REPOS ?? '').split(',').filter((r) => r.trim()).length;
    return {
      source,
      status: 'OK',
      message: `token owned by "${user.login ?? 'unknown'}" — ${repoCount} repo(s) configured`,
    };
  } catch (err) {
    return { source, status: 'FAIL', message: (err as Error).message };
  }
};

const checkConfluence = async (): Promise<CheckResult> => {
  const source = 'confluence';
  const { CONFLUENCE_BASE_URL, CONFLUENCE_EMAIL, CONFLUENCE_TOKEN, CONFLUENCE_SPACE } = process.env;
  if (!CONFLUENCE_BASE_URL && !CONFLUENCE_EMAIL && !CONFLUENCE_TOKEN) {
    return { source, status: 'SKIP', message: 'not configured (optional)' };
  }
  if (!CONFLUENCE_BASE_URL || !CONFLUENCE_EMAIL || !CONFLUENCE_TOKEN) {
    return {
      source,
      status: 'FAIL',
      message: 'partial config — need CONFLUENCE_BASE_URL + EMAIL + TOKEN',
    };
  }
  try {
    const auth = `Basic ${Buffer.from(`${CONFLUENCE_EMAIL}:${CONFLUENCE_TOKEN}`).toString('base64')}`;
    const url = `${CONFLUENCE_BASE_URL.replace(/\/$/, '')}/wiki/api/v2/spaces?limit=1`;
    const res = await fetchWithTimeout(
      url,
      { headers: { Authorization: auth, Accept: 'application/json' } },
      CHECK_TIMEOUT_MS,
    );
    if (!res.ok) {
      const hint =
        res.status === 401
          ? ' — email/token invalid (regenerate at id.atlassian.com)'
          : res.status === 404
            ? ' — CONFLUENCE_BASE_URL wrong (should be https://<site>.atlassian.net, no /wiki)'
            : '';
      return { source, status: 'FAIL', message: `${res.status} ${res.statusText}${hint}` };
    }
    const suffix = CONFLUENCE_SPACE ? ` — space key "${CONFLUENCE_SPACE}" configured` : '';
    return { source, status: 'OK', message: `auth OK${suffix}` };
  } catch (err) {
    return { source, status: 'FAIL', message: (err as Error).message };
  }
};

const checkDrive = async (): Promise<CheckResult> => {
  const source = 'drive';
  const { GOOGLE_APPLICATION_CREDENTIALS, DRIVE_FOLDER_ID } = process.env;
  if (!GOOGLE_APPLICATION_CREDENTIALS) {
    return { source, status: 'SKIP', message: 'not configured (optional)' };
  }
  if (!fs.existsSync(GOOGLE_APPLICATION_CREDENTIALS)) {
    return {
      source,
      status: 'FAIL',
      message: `credentials file not found: ${GOOGLE_APPLICATION_CREDENTIALS}`,
    };
  }
  try {
    const auth = new google.auth.GoogleAuth({
      scopes: ['https://www.googleapis.com/auth/drive.readonly'],
    });
    const drive = google.drive({ version: 'v3', auth });
    const about = await drive.about.get({ fields: 'user' });
    const email = about.data.user?.emailAddress ?? 'unknown';
    if (DRIVE_FOLDER_ID) {
      try {
        const folder = await drive.files.get({ fileId: DRIVE_FOLDER_ID, fields: 'name' });
        return {
          source,
          status: 'OK',
          message: `service account "${email}" — folder "${folder.data.name ?? DRIVE_FOLDER_ID}" reachable`,
        };
      } catch {
        return {
          source,
          status: 'FAIL',
          message: `service account "${email}" authenticated, but DRIVE_FOLDER_ID not accessible — share the folder with this email (Viewer)`,
        };
      }
    }
    return {
      source,
      status: 'OK',
      message: `service account "${email}" — no DRIVE_FOLDER_ID set (search will span all visible files)`,
    };
  } catch (err) {
    return { source, status: 'FAIL', message: (err as Error).message };
  }
};

const checkSharepoint = async (): Promise<CheckResult> => {
  const source = 'sharepoint';
  const { MICROSOFT_TENANT_ID, MICROSOFT_CLIENT_ID, MICROSOFT_CLIENT_SECRET, SHAREPOINT_SITE_ID } =
    process.env;
  const allEmpty =
    !MICROSOFT_TENANT_ID && !MICROSOFT_CLIENT_ID && !MICROSOFT_CLIENT_SECRET && !SHAREPOINT_SITE_ID;
  if (allEmpty) {
    return { source, status: 'SKIP', message: 'not configured (optional)' };
  }
  if (!MICROSOFT_TENANT_ID || !MICROSOFT_CLIENT_ID || !MICROSOFT_CLIENT_SECRET || !SHAREPOINT_SITE_ID) {
    return {
      source,
      status: 'FAIL',
      message: 'partial config — need MICROSOFT_TENANT_ID + CLIENT_ID + CLIENT_SECRET + SHAREPOINT_SITE_ID',
    };
  }
  try {
    const credential = new ClientSecretCredential(
      MICROSOFT_TENANT_ID,
      MICROSOFT_CLIENT_ID,
      MICROSOFT_CLIENT_SECRET,
    );
    const authProvider: AuthenticationProvider = {
      getAccessToken: async () => {
        const token = await credential.getToken('https://graph.microsoft.com/.default');
        if (!token) throw new Error('token acquisition returned null');
        return token.token;
      },
    };
    const client = Client.initWithMiddleware({ authProvider });
    const site = (await client.api(`/sites/${SHAREPOINT_SITE_ID}`).get()) as {
      readonly displayName?: string;
      readonly name?: string;
    };
    const name = site.displayName ?? site.name ?? SHAREPOINT_SITE_ID;
    return { source, status: 'OK', message: `site "${name}" reachable` };
  } catch (err) {
    const msg = (err as Error).message;
    const hint = /401/.test(msg)
      ? ' — check MICROSOFT_CLIENT_SECRET or that admin consent for Sites.Selected was granted'
      : /403/.test(msg)
        ? ' — Sites.Selected grant not yet run for this site (see notes/microsoft-setup.md step 6.5)'
        : /404/.test(msg)
          ? ' — SHAREPOINT_SITE_ID malformed (must be hostname,guid,guid)'
          : '';
    return { source, status: 'FAIL', message: `${msg}${hint}` };
  }
};

const checkAnthropic = (): CheckResult => {
  const source = 'anthropic';
  const { ANTHROPIC_API_KEY } = process.env;
  if (!ANTHROPIC_API_KEY) {
    return {
      source,
      status: 'SKIP',
      message: 'not set — LLM will fall back to `claude -p` subprocess',
    };
  }
  if (!ANTHROPIC_API_KEY.startsWith('sk-ant-')) {
    return {
      source,
      status: 'FAIL',
      message: 'ANTHROPIC_API_KEY does not start with "sk-ant-" — likely wrong value',
    };
  }
  return {
    source,
    status: 'OK',
    message: 'ANTHROPIC_API_KEY set (format check only; no request made)',
  };
};

async function main(): Promise<void> {
  console.log('\nRosy Beaver env check');
  console.log('=====================\n');

  reportEnvOverrides();

  const results = await Promise.all([
    checkAdo(),
    checkGithub(),
    checkConfluence(),
    checkSharepoint(),
    checkDrive(),
    Promise.resolve(checkAnthropic()),
  ]);

  for (const r of results) console.log(formatLine(r));

  const fails = results.filter((r) => r.status === 'FAIL');
  const skips = results.filter((r) => r.status === 'SKIP');
  const oks = results.filter((r) => r.status === 'OK');

  console.log();
  if (fails.length > 0) {
    console.log(color('31', `${fails.length} source(s) failed. Fix and re-run.`));
    process.exit(1);
  } else if (oks.length === 0) {
    console.log(color('33', 'No sources configured. Fill in .env and re-run.'));
    process.exit(1);
  } else {
    const suffix = skips.length > 0 ? ` (${skips.length} optional source(s) skipped)` : '';
    console.log(color('32', `All configured sources green${suffix}. You're ready.`));
  }
}

main().catch((err) => {
  console.error('\nFatal error:', (err as Error).message);
  process.exit(1);
});
