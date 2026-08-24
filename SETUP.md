# Rosy Beaver — setup

Zero to first spec in ~20 minutes. Follow top-to-bottom.

## What you'll need from Nina (the org owner)

Nina provisions your access to each system first (ADO org, Confluence space, GitHub repo, Drive folder). Then you generate your own credentials — never share tokens.

Get these from her over Slack/DM (not this repo):

- **ADO org name** (e.g. `contoso`) + project name — she invites your account to the org
- **Confluence base URL** (e.g. `https://<site>.atlassian.net`) + space key — she shares the space with you
- **GitHub repo(s)** in `owner/repo` form — she adds you as a collaborator (or to a team)
- **SharePoint block** — Nina sends you a snippet with `MICROSOFT_TENANT_ID`, `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`, and `SHAREPOINT_SITE_ID`. These are shared credentials for the Rosy Beaver Entra app (see step 5 for why sharing is safe here)
- **Google Drive folder ID** (OPTIONAL) — only if the team stores design docs in Drive. Most Microsoft-shop setups skip this

You'll generate your own PATs below for the per-user services (ADO, GitHub, Confluence).

## Prerequisites

- **Node 22 or newer** — check with `node --version`. Install via [nvm](https://github.com/nvm-sh/nvm) if needed.
- **npm** — ships with Node.
- **git** — for cloning.
- (Optional) **Claude Code CLI** — if you don't set `ANTHROPIC_API_KEY`, the tool falls back to `claude -p` using your Claude Code auth. Install per [claude.com/product/claude-code](https://claude.com/product/claude-code).

## 1. Clone + install

```bash
git clone <repo-url> rosy-beaver
cd rosy-beaver
npm install
cp .env.example .env
```

Leave the `.env` open in your editor — you'll fill it in as you go.

## 2. Azure DevOps PAT

1. Go to `https://dev.azure.com/<org>/_usersSettings/tokens` (replace `<org>` with the ADO org Nina sent).
2. Click **New Token**.
3. **Name:** `rosy-beaver-local` — **Expiration:** 90 days (or your team's max) — **Scopes:** click *Custom defined* → **Work Items: Read, Write, & Manage**.
4. Click **Create**, copy the token — you can't see it again.
5. In `.env`, fill in:
   ```
   ADO_ORG=<org name Nina sent, e.g. contoso>
   ADO_PROJECT=<project name>
   ADO_PAT=<paste token>
   ```
   `ADO_ORG` is just the slug, not the full URL.

## 3. GitHub fine-grained PAT

1. Go to [github.com/settings/personal-access-tokens/new](https://github.com/settings/personal-access-tokens/new) (fine-grained, not classic).
2. **Token name:** `rosy-beaver-local` — **Expiration:** 90 days.
3. **Resource owner:** whichever account owns the demo repo (Nina will tell you).
4. **Repository access:** *Only select repositories* → pick the demo repo(s).
5. **Permissions → Repository → Contents:** *Read-only*.
6. **Generate token**, copy it.
7. In `.env`:
   ```
   GITHUB_TOKEN=<paste token, starts with github_pat_>
   GITHUB_REPOS=<owner>/<repo>
   ```
   For multiple repos: comma-separated `owner/repo1,owner/repo2`.

## 4. Confluence API token

1. Go to [id.atlassian.com/manage-profile/security/api-tokens](https://id.atlassian.com/manage-profile/security/api-tokens).
2. Click **Create API token** — name it `rosy-beaver-local` — copy it.
3. In `.env`:
   ```
   CONFLUENCE_BASE_URL=<from Nina, e.g. https://acme.atlassian.net>
   CONFLUENCE_EMAIL=<your Atlassian email>
   CONFLUENCE_TOKEN=<paste token>
   CONFLUENCE_SPACE=<space key from Nina, e.g. ENG — NOT the full name>
   ```
   `CONFLUENCE_BASE_URL` must NOT include `/wiki` at the end.

## 5. SharePoint (shared Entra app credentials)

Unlike ADO/GitHub/Confluence — where each teammate generates their own token — the SharePoint block is **one shared set of credentials** for everyone on the team. Nina sends it to you over Slack/1Password.

Why shared is safe here: the app uses **app-only auth** (Microsoft Graph client credentials flow). It authenticates as itself, not as any human user. The credentials aren't tied to any teammate's identity — they identify the "rosy-beaver" app. No per-user license consumed, no per-user audit trail on SharePoint side (that's the tradeoff we accepted).

The other services stay per-user because their tokens ARE tied to human identities and audit trails.

Paste into `.env`:
```
MICROSOFT_TENANT_ID=<from Nina>
MICROSOFT_CLIENT_ID=<from Nina>
MICROSOFT_CLIENT_SECRET=<from Nina>
SHAREPOINT_SITE_ID=<from Nina>
```

Enterprise note: at a real client, this section changes — an IT-registered Entra app + certificate auth instead of a client secret. See `notes/microsoft-setup.md` section B for that flow. Code impact is one line (swap `ClientSecretCredential` for `ClientCertificateCredential`).

## 6. Google Drive (OPTIONAL — skip if the team doesn't use Drive)

Only fill this in if the team stores design docs in Google Drive. Most Microsoft-shop clients use SharePoint (step 5) instead — you can skip Drive entirely and the pipeline will log `[drive] WARN: ... skipping` and continue.

If you DO want Drive: create your OWN service account (never share someone else's JSON — service account JSONs are private keys).

1. Go to [console.cloud.google.com](https://console.cloud.google.com).
2. Create a new project (or reuse one), e.g. `rosy-beaver-<yourname>`.
3. **APIs & Services → Enable APIs and Services** → enable **Google Drive API**.
4. **IAM & Admin → Service Accounts → Create Service Account** → name it e.g. `rosy-beaver-drive` → **Done**.
5. Click the new service account → **Keys** tab → **Add Key → Create new key → JSON**. A JSON downloads — move it somewhere safe (e.g. `~/.config/rosy-beaver/drive-key.json`).
6. Send Nina the service account email (`rosy-beaver-drive@your-project.iam.gserviceaccount.com`) so she can share the Drive folder with it as **Viewer**.
7. In `.env`:
   ```
   GOOGLE_APPLICATION_CREDENTIALS=/absolute/path/to/drive-key.json
   DRIVE_FOLDER_ID=<folder ID from Nina>
   ```

## 7. Anthropic API key (optional)

Skip this if you have Claude Code installed and are OK with the CLI subprocess fallback.

Otherwise: get a key from [console.anthropic.com](https://console.anthropic.com) and put it in `.env`:
```
ANTHROPIC_API_KEY=sk-ant-...
```

## 8. Verify with the doctor

```bash
npm run doctor
```

Expected output: one line per configured source, all `OK` or `SKIP`. Any `FAIL` tells you which var to fix. Common failures and hints:

| Failure | Likely cause |
|---|---|
| `[ado] FAIL 401` | ADO_PAT missing required scope |
| `[ado] FAIL 404` | ADO_ORG or ADO_PROJECT spelling |
| `[github] FAIL 401` | Token expired or wrong repo access |
| `[confluence] FAIL 404` | `CONFLUENCE_BASE_URL` includes `/wiki` (it shouldn't) |
| `[sharepoint] FAIL 401` | `MICROSOFT_CLIENT_SECRET` expired, or admin consent for `Sites.Selected` not granted |
| `[sharepoint] FAIL 403` | Per-site grant (step 6.5 in `notes/microsoft-setup.md`) not run against this site |
| `[sharepoint] FAIL 404` | `SHAREPOINT_SITE_ID` malformed — must be `hostname,guid,guid`, all three parts |
| `[drive] FAIL … not accessible` | Nina hasn't shared the folder with your service account yet |
| Shell env overrides warning | You have a stale `export ADO_PAT=…` in your shell; `unset` it and try again |

## 9. Generate your first spec

```bash
npm run spec -- "explain how the export endpoint is rate limited" --dry-run
```

`--dry-run` skips the ADO write and just leaves the generated markdown in `out/<slug>.md`. Once you're confident, drop the flag to create a real ADO work item.

Other useful flags (`npm run spec -- --help` isn't wired, but see `scripts/generate-spec.ts` header):

- `--type Epic` — use the Epic template instead of the Issue template
- `--source sharepoint` — restrict collection to one source (repeatable, useful when debugging auth per source)
- `--collect-only` — print the context bundle and stop before calling the LLM

## Troubleshooting

- **Everything green in doctor but `spec` fails** — your shell may be overriding a `.env` var only for interactive commands. `doctor` and `spec` both use `--env-file=.env`, so this is rare. If it happens: run `env | grep <VAR>` and `unset <VAR>`.
- **`gcloud` or Google errors mentioning Application Default Credentials** — `GOOGLE_APPLICATION_CREDENTIALS` must be an absolute path to the JSON file itself, not a directory.
- **Rate limits on GitHub** — fine-grained PATs get 5,000 req/hr. If you hit it, wait an hour or reduce `GITHUB_REPOS`.
- **Anything else** — read `CLAUDE.md` (project overview + gotchas), then `docs/ADO-RULES.md` for ADO-specific quirks.
