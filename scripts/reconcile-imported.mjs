/**
 * Make the database agree with the audience about who is already subscribed.
 *
 *   node --import ./scripts/_register.mjs scripts/reconcile-imported.mjs
 *   node --import ./scripts/_register.mjs scripts/reconcile-imported.mjs --write
 *
 * Found 11 September 2026: Mailchimp held 994 Smart SME members tagged
 * tranche-003 that the database still had queued. runDrip uploaded them, then
 * hit its 60s limit before the single statement at the end that recorded it.
 * Because the queue is ordered by rank, the same 994 were then picked, re-sent
 * and re-tagged on every run afterwards, so the drip burned a batch a week and
 * added nobody.
 *
 * runDrip now writes each slice back as it goes, so the gap should not reopen.
 * This stays because the repair is worth having and because it is the only
 * honest way to answer "how many people are actually on this list".
 *
 * Reads the audience, not our own records, and only ever fills IN a missing
 * importedAt. It never marks anyone unimported: someone who unsubscribed has
 * left the audience but was still genuinely imported, and re-sending them would
 * be the one thing worse than the bug.
 */

import "./_env.mjs";
import { prisma } from "../lib/prisma.js";
import { reconcileImported } from "../lib/prospects.js";
import { activeSites } from "../lib/cron.js";

const WRITE = process.argv.includes("--write");

console.log(WRITE ? "Reconciling (writing).\n" : "Dry run. Pass --write to apply.\n");

// The work itself lives in lib/prospects.js so the app can run it too; this
// stays as the way to run it by hand.
for (const { site, creds } of await activeSites()) {
  const r = await reconcileImported(site, { mailchimp: creds?.mailchimp, write: WRITE });
  if (r.skipped) {
    console.log(`${site.slug}: ${r.skipped}, skipped`);
    continue;
  }
  console.log(
    `${site.slug.padEnd(26)} audience ${String(r.audience).padStart(6)}   queued ${String(r.queued).padStart(6)}` +
      `   already subscribed but still queued ${String(r.drifted).padStart(5)}`
  );
  for (const g of r.groups) console.log(`  marked ${g.count} imported, tranche ${g.tranche}, dated ${g.dated}`);
}

await prisma.$disconnect();
