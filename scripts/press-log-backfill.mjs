// Bring the press desk's history into the press log (PressEmail), so the PR
// tab's stages, reason codes and counts cover the weeks before the log existed.
//
//   node --import ./scripts/node-resolve-hook.mjs --env-file=.env scripts/press-log-backfill.mjs [--days 90] [--write]
//
// Read-only without --write: it prints what it would create. With --write it
// creates one PressEmail per gmail: FeedItem that has none, from what the
// board already derives (lib/press-desk.js pressBoard). Nothing is read from
// Gmail and nothing is sent; it never touches a row that already exists, so it
// is safe to run twice. Run once, after the migration, before the desk ticks.
import { pressBoard } from "../lib/press-desk.js";
import { prisma } from "../lib/prisma.js";
import { senderDomains, dupKey } from "../lib/press-codes.js";

const args = process.argv.slice(2);
const write = args.includes("--write");
const days = Number(args[args.indexOf("--days") + 1]) || 90;

const sites = await prisma.site.findMany({ select: { id: true, slug: true } });
const bySlug = new Map(sites.map((s) => [s.slug, s]));
// The PR tab shows the newest 500; a backfill wants every item in the window.
const board = await pressBoard({ days, limit: 20000 });
const mailboxes = new Map();
const { getSiteContext } = await import("../lib/site.js");
async function mailboxFor(slug) {
  if (!mailboxes.has(slug)) {
    const ctx = await getSiteContext(slug).catch(() => null);
    mailboxes.set(slug, ctx?.creds?.outreach?.fromEmail?.toLowerCase() || "");
  }
  return mailboxes.get(slug);
}

let made = 0;
let skipped = 0;
const tally = {};
for (const r of board.rows) {
  if (r.pressEmailId || String(r.id).startsWith("pe:")) {
    skipped++;
    continue;
  }
  const site = bySlug.get(r.siteSlug);
  if (!site) continue;
  const item = await prisma.$queryRaw`SELECT link FROM "FeedItem" WHERE id = ${r.id}`;
  const link = item?.[0]?.link || "";
  if (!link.startsWith("gmail:") || link.startsWith("gmail:dry-")) continue;
  const key = `${r.stage}${r.reasonCode ? `/${r.reasonCode}` : ""}`;
  tally[key] = (tally[key] || 0) + 1;
  if (!write) continue;
  const { senderDomain, agencyDomain } = senderDomains(r.fromEmail);
  const holdCode =
    r.outcome === "scheduled" ? "embargo" : r.outcome === "held" ? (r.needsForce ? "embargo_unclear" : /picture|photo/i.test(r.reason || "") ? "image" : "qa") : null;
  try {
    await prisma.pressEmail.create({
      data: {
        siteId: site.id,
        originalSiteId: site.id,
        mailbox: await mailboxFor(r.siteSlug),
        gmailMessageId: link.slice("gmail:".length),
        receivedAt: new Date(r.receivedAt),
        loggedAt: new Date(r.handledAt || r.receivedAt),
        fromName: r.fromName,
        fromEmail: r.fromEmail,
        senderDomain,
        agencyDomain,
        company: r.company,
        subject: String(r.subject || "(no subject)").slice(0, 300),
        dupGroupId: dupKey(r.subject) || null,
        stage: r.stage,
        reasonCode: r.reasonCode,
        reasonDetail: r.reason ? String(r.reason).slice(0, 300) : null,
        holdCode,
        feedItemId: r.id,
        articleId: r.articleId,
        liveUrl: r.articleUrl,
        publishedAt: r.outcome === "live" || r.outcome === "scheduled" ? new Date(r.goLiveAt || r.handledAt || r.receivedAt) : null,
        costUsd: r.costUsd,
        events: { create: { kind: "stage", toStage: r.stage, actor: "backfill", note: "brought in from the desk's history" } },
      },
    });
    made++;
  } catch (e) {
    console.warn(`skip ${r.id}: ${e.message.split("\n").pop()}`);
  }
}
console.log(write ? `created ${made} rows; ${skipped} already logged` : `would create (dry): ${JSON.stringify(tally, null, 1)}; ${skipped} already logged`);
process.exit(0);
