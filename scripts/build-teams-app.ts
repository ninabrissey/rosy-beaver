#!/usr/bin/env -S npx tsx
/**
 * Build the Teams RSC app package.
 *
 * Renders `teams-app/manifest.template.json` against MICROSOFT_CLIENT_ID +
 * TEAMS_APP_ID from the environment, writes `teams-app/manifest.json`,
 * then zips manifest + icons into `teams-app/rosy-beaver-teams.zip` for
 * upload to Teams Admin Center.
 *
 * Both generated files are gitignored — regenerate freely.
 *
 * Usage:
 *   npm run build-teams-app
 *
 * See teams-app/README.md for the full walkthrough (env prep, icons,
 * upload, install, team ID collection).
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const TEAMS_APP_DIR = path.join(process.cwd(), 'teams-app');
const TEMPLATE_PATH = path.join(TEAMS_APP_DIR, 'manifest.template.json');
const OUT_MANIFEST = path.join(TEAMS_APP_DIR, 'manifest.json');
const OUT_ZIP_NAME = 'rosy-beaver-teams.zip';
const ICON_FILES = ['color.png', 'outline.png'] as const;

function main(): void {
  const { MICROSOFT_CLIENT_ID, TEAMS_APP_ID } = process.env;
  const missing: string[] = [];
  if (!MICROSOFT_CLIENT_ID) missing.push('MICROSOFT_CLIENT_ID');
  if (!TEAMS_APP_ID) missing.push('TEAMS_APP_ID');
  if (missing.length > 0) {
    throw new Error(`missing env var(s): ${missing.join(', ')} — see teams-app/README.md step 1`);
  }

  if (!fs.existsSync(TEMPLATE_PATH)) {
    throw new Error(`template not found: ${TEMPLATE_PATH}`);
  }
  for (const icon of ICON_FILES) {
    const p = path.join(TEAMS_APP_DIR, icon);
    if (!fs.existsSync(p)) {
      throw new Error(`icon missing: ${p} — see teams-app/README.md step 2`);
    }
  }

  const template = fs.readFileSync(TEMPLATE_PATH, 'utf8');
  const rendered = template
    .replace(/\$\{MICROSOFT_CLIENT_ID\}/g, MICROSOFT_CLIENT_ID as string)
    .replace(/\$\{TEAMS_APP_ID\}/g, TEAMS_APP_ID as string);

  if (/\$\{[A-Z_]+\}/.test(rendered)) {
    const stray = rendered.match(/\$\{[A-Z_]+\}/g)?.join(', ');
    throw new Error(`unsubstituted placeholder(s) remain in manifest: ${stray}`);
  }

  fs.writeFileSync(OUT_MANIFEST, rendered);
  console.log(`Wrote ${OUT_MANIFEST}`);

  const zipPath = path.join(TEAMS_APP_DIR, OUT_ZIP_NAME);
  if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);
  // Zip from inside the folder so files are flat at the archive root
  // (not nested under teams-app/), which is what Teams expects.
  execFileSync('zip', [OUT_ZIP_NAME, 'manifest.json', ...ICON_FILES], {
    cwd: TEAMS_APP_DIR,
    stdio: 'inherit',
  });
  console.log(`Wrote ${zipPath}`);
  console.log('\nUpload this at: https://admin.teams.microsoft.com/policies/manage-apps');
}

main();
