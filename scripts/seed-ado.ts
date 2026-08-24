#!/usr/bin/env -S npx tsx
/**
 * Seed the Rosy Beaver fake project into ADO via API.
 *
 * Creates 1 Epic and 2 child items, all tagged `rosy-beaver`. The two
 * children mirror the GitHub docs, so the cross-source narrative stays
 * coherent.
 *
 * Usage:
 *   npm run seed-ado                                  # actually create
 *   npm run seed-ado -- --dry-run                     # preview, no writes
 *   npm run seed-ado -- --child-type "Product Backlog Item"
 *
 * Note on child type (per docs/ADO-RULES.md R5):
 * - Basic template  -> Issue (default)
 * - Agile template  -> User Story
 * - Scrum template  -> Product Backlog Item
 * - CMMI template   -> Requirement
 */

import { createWorkItem } from '#output/ado-writer.js';

const RATE_LIMIT_DELAY_MS = 200;

type SeedChild = {
  readonly title: string;
  readonly tags: readonly string[];
  readonly description: string;
};

const EPIC = {
  type: 'Epic',
  title: 'Rosy Beaver — dam-integrity survey pipeline',
  tags: ['rosy-beaver', 'dam-detection'],
  description: `Rosy Beaver's flagship inspection mission is autonomous dam-integrity survey: fly a pre-programmed shoreline route, detect visible structural anomalies (cracks, seepage staining, displaced armor stone, overtopping erosion), and produce a report the field engineer can triage from a phone.

This Epic covers the end-to-end pipeline from mission upload through report delivery. Core subsystems in scope:

- Locomotion: Nav2-based path following along a geo-referenced shoreline polyline, with cost-aware detours around no-go zones (fenced spillways, active machinery).
- Perception: fused RGB + depth + LIDAR, plus the new dam-detection module which classifies patches of the dam face into severity buckets.
- Comms: LTE-first with LoRa fallback for status pings when out of cell coverage.
- Reporting: post-mission upload of geotagged severity annotations to the operator portal.

Out of scope for v1: sub-surface (sonar) inspection, active flow measurement, night ops.

See design notes in Confluence ("Dam-detection module: design notes") and PRD in Drive ("Rosy Beaver v1 PRD").`,
} as const;

const CHILDREN: readonly SeedChild[] = [
  {
    title: 'Waterline costmap layer confuses inflation layer at reservoir edges',
    tags: ['rosy-beaver', 'costmap', 'bug'],
    description: `The custom waterline costmap layer in rb_locomotion produces high-cost cells right up against the water edge as intended, but on reservoirs with a very flat bank the inflation layer then bleeds those high-cost cells 2-3m onto dry land, which pushes the global planner far enough from the shoreline that Rosy Beaver can't get close enough to photograph the dam face.

Repro:
1. Load the Green River Dam test scene (rb_bringup/test/scenes/greenriver.world).
2. Upload the shoreline patrol mission (missions/greenriver-loop.yaml).
3. Watch the global plan in RViz — path deviates ~2.5m off the shoreline whenever the bank flattens below 5 degrees.

Expected: 0.5m standoff from the water edge regardless of bank slope.
Actual: 2-3m on flat banks. Dam face is out of camera range.

Root cause hypothesis: the waterline layer publishes as INSCRIBED_INFLATED_OBSTACLE cost; the inflation layer then treats those cells as real inscribed obstacles. On steep banks the water edge is a hard vertical drop so inflation is bounded by geometry. On flat banks it's not.

Related: mirrors GitHub docs. Blocks the delta-store proposal because inconsistent standoff would poison lap-over-lap comparison.`,
  },
  {
    title: 'Shoreline-change delta store for temporal comparison across inspection laps',
    tags: ['rosy-beaver', 'dam-detection', 'reporting', 'enhancement'],
    description: `rb_dam_detection currently scores each patch of the dam face independently on every lap, then throws the scored image away. Field engineers keep asking "is this crack getting worse?" and we can't answer without pulling raw images off the robot and comparing them by eye.

Proposal: introduce an rb_delta_store module that keeps:
- A geohash-indexed table of (patch_id, timestamp, severity, thumbnail_hash).
- The last N thumbnails per patch (N configurable, default 3).
- A hash-based "did anything visibly change" pre-filter so we don't run expensive comparisons on unchanged patches.

After each lap, emit a delta report showing per-patch severity trajectory. Feeds into report uploader and eventually a "changed since last lap" filter in the operator portal.

Open design questions:
- On-robot storage vs operator-portal storage.
- Patch identity when standoff jitters (waterline bug affects this).
- Retention policy for stable patches.

Related: GitHub docs on architecture. Blocked (soft) by the waterline standoff bug. See Drive: "Shoreline change detection — literature review" for prior art.`,
  },
];

const DRY_RUN = process.argv.includes('--dry-run');
const childTypeFlag = process.argv.indexOf('--child-type');
const CHILD_TYPE = childTypeFlag > -1 ? (process.argv[childTypeFlag + 1] ?? 'Issue') : 'Issue';

async function main(): Promise<void> {
  console.log(`${DRY_RUN ? '[DRY RUN] ' : ''}Seeding Rosy Beaver into ADO`);
  console.log(`Child type: ${CHILD_TYPE} (override with --child-type "<name>")\n`);

  if (DRY_RUN) {
    console.log(`Would create Epic: ${EPIC.title}`);
    for (const c of CHILDREN) console.log(`Would create ${CHILD_TYPE}: ${c.title}`);
    return;
  }

  console.log('Creating Epic...');
  const epic = await createWorkItem(EPIC);
  console.log(`  [${epic.id}] Epic: ${EPIC.title}`);
  console.log(`  ${epic.url}\n`);

  console.log(`Creating ${CHILDREN.length} ${CHILD_TYPE}(s) linked to Epic...`);
  for (const child of CHILDREN) {
    const created = await createWorkItem({
      ...child,
      type: CHILD_TYPE,
      parentApiUrl: epic.apiUrl,
    });
    console.log(`  [${created.id}] ${CHILD_TYPE}: ${child.title.slice(0, 60)}`);
    console.log(`  ${created.url}`);
    // R19: be gentle on ADO's throttling.
    await new Promise((r) => setTimeout(r, RATE_LIMIT_DELAY_MS));
  }

  console.log('\nDone. Verify with:');
  console.log('  npm run spec -- "rosy beaver dam detection" --source ado --collect-only');
}

main().catch((err) => {
  console.error('\nFatal:', (err as Error).message);
  process.exit(1);
});
