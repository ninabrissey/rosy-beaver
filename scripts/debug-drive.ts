#!/usr/bin/env -S npx tsx
/**
 * Drive diagnostic. Lists every file the service account can see, with no
 * keyword or mime filter. If this returns nothing, the SA can't see anything
 * you've shared — usually a sharing or folder-ID problem.
 *
 * Usage:
 *   npm run debug-drive
 */

import fs from 'node:fs';
import { google, type drive_v3 } from 'googleapis';

const KEY = process.env.GOOGLE_APPLICATION_CREDENTIALS;
const FOLDER = process.env.DRIVE_FOLDER_ID;

const parseServiceAccount = (
  keyPath: string,
): { readonly email?: string; readonly projectId?: string } => {
  try {
    const raw = fs.readFileSync(keyPath, 'utf8');
    const json = JSON.parse(raw) as { client_email?: string; project_id?: string };
    return { email: json.client_email, projectId: json.project_id };
  } catch {
    return {};
  }
};

async function main(): Promise<void> {
  console.log('Drive diagnostic\n');
  console.log(`GOOGLE_APPLICATION_CREDENTIALS: ${KEY ?? '(unset)'}`);
  console.log(`  file exists: ${KEY ? fs.existsSync(KEY) : 'N/A'}`);
  if (KEY && fs.existsSync(KEY)) {
    const sa = parseServiceAccount(KEY);
    console.log(`  client_email: ${sa.email ?? '(unknown)'}`);
    console.log(`  project_id:   ${sa.projectId ?? '(unknown)'}`);
  }
  console.log(`DRIVE_FOLDER_ID:                ${FOLDER ?? '(unset)'}\n`);

  if (!KEY) {
    console.error('GOOGLE_APPLICATION_CREDENTIALS not set — stopping.');
    process.exit(1);
  }

  const auth = new google.auth.GoogleAuth({
    scopes: ['https://www.googleapis.com/auth/drive.readonly'],
  });
  const drive = google.drive({ version: 'v3', auth });

  console.log('=== All files the service account can see (no filter) ===');
  const all = await drive.files.list({
    pageSize: 50,
    fields: 'files(id,name,mimeType,parents,owners(emailAddress),webViewLink)',
  });
  const files = all.data.files ?? [];
  if (files.length === 0) {
    console.log('  (none)\n');
    console.log('Diagnosis: the service account has not been granted access to any Drive files.');
    console.log('Fix: share your seed folder with the client_email above (Viewer access).');
    return;
  }
  for (const f of files) {
    console.log(`  [${f.mimeType ?? '?'}] ${f.name ?? '?'}`);
    console.log(`    id=${f.id ?? '?'}  parents=${(f.parents ?? []).join(',') || '(none)'}`);
    console.log(`    ${f.webViewLink ?? ''}`);
  }
  console.log();

  if (FOLDER) {
    console.log(`=== Verifying DRIVE_FOLDER_ID=${FOLDER} ===`);
    try {
      const folder = await drive.files.get({
        fileId: FOLDER,
        fields: 'id,name,mimeType,owners(emailAddress)',
      });
      const data = folder.data as drive_v3.Schema$File;
      console.log(`  Folder found: "${data.name ?? '?'}" (${data.mimeType ?? '?'})`);
    } catch (err) {
      console.log(`  FAILED: ${(err as Error).message}`);
      console.log(
        "  Diagnosis: the folder ID is wrong, or the SA doesn't have access to that folder.",
      );
      return;
    }

    console.log('\n=== Files inside the folder ===');
    const inFolder = await drive.files.list({
      q: `'${FOLDER}' in parents and trashed=false`,
      pageSize: 50,
      fields: 'files(id,name,mimeType)',
    });
    const kids = inFolder.data.files ?? [];
    if (kids.length === 0) {
      console.log('  (empty — no files in the folder)');
    } else {
      for (const f of kids) console.log(`  [${f.mimeType ?? '?'}] ${f.name ?? '?'}`);
    }
  }
}

main().catch((err) => {
  console.error('\nFatal:', (err as Error).message);
  process.exit(1);
});
