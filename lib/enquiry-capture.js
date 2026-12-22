import { prisma } from "./prisma";
import { listSites, getSiteContext } from "./site";
import { listInbox } from "./gmail";
import { ENQUIRY_QUERY, advertisingEnquiry } from "./mail-triage";
import { HUB } from "./inbox-labels";

// Advertising enquiries from every title's mailbox into the Enquiries list,
// unassigned at stage "new". Run hourly by /api/cron/enquiries, on demand by
// "Check inboxes now" on /enquiries, and once over all history with
// { backfill: true } (/api/cron/enquiries?backfill=1).
//
// The inbox AND the junk folder: a sales email on 21 Dec 2026 said real
// media-pack requests had been landing in junk, unseen, for weeks.
//
// Never twice for one conversation. Three checks, because one email reaches
// two mailboxes (each title forwards to the hub, see lib/fleet-mail.js):
//   1. the RFC Message-ID, identical in both copies;
//   2. the mailbox + Gmail thread, so a later reply in a thread already listed
//      is not a new enquiry;
//   3. the same sender and subject within 30 days of it, for a reply that
//      reached the hub as a thread of its own there.
// Within one run the title's own copy beats the hub's, as on the mail page,
// because it says which magazine the enquiry was for. And never one that was
// deleted from the list: those are remembered in DELETED_KEY.

// Three days back: an hourly job that misses a few ticks still catches up,
// and a run over a short window reads only a handful of messages per title.
const HOURLY = { q: "newer_than:3d -in:sent -in:drafts -in:chats", max: 15, pages: 1 };
// Everything ever received, 500 a page, up to 5,000 matches per mailbox.
const BACKFILL = { q: "-in:sent -in:drafts -in:chats", max: 500, pages: 10 };

/** GlobalSetting holding the keys of deleted enquiries, as a JSON array. */
export const DELETED_KEY = "enquiries_deleted";

/** The keys one inbox enquiry is remembered by once deleted. */
export function deletedKeys(e) {
  return [e.gmailMessageId, e.mailbox && e.gmailThreadId ? `${e.mailbox}|${e.gmailThreadId}` : null].filter(Boolean);
}

export async function loadDeleted() {
  const row = await prisma.globalSetting.findUnique({ where: { key: DELETED_KEY } }).catch(() => null);
  try {
    return new Set(JSON.parse(row?.value || "[]"));
  } catch {
    return new Set();
  }
}

// Our own mail that is not a title's: CIM Ltd (the team) and MEPCA, whose
// media-pack sends and the team's own replies about enquiries both use the
// words. The 22 Dec 2026 backfill filed one of each before these were added.
const TEAM_DOMAINS = ["cimltd.co.uk", "mepca.com", "mepca.co.uk"];

const FREE_MAIL = /^(gmail|googlemail|hotmail|outlook|live|yahoo|ymail|icloud|me|aol|proton|protonmail|btinternet|sky|virginmedia)\./i;

const bareSubject = (s = "") => String(s).replace(/^\s*((re|fwd?|aw|wg)\s*:\s*)+/i, "").trim().toLowerCase();

// Gmail's snippet comes HTML-escaped ("They&#39;re").
const decodeEntities = (s = "") =>
  String(s)
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&quot;/g, "\"")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

/** The company as best the address says: its domain, unless it is free mail. */
function companyFrom(sender) {
  if (!sender.domain || FREE_MAIL.test(sender.domain)) return null;
  return sender.domain.replace(/^www\./, "");
}

export async function captureEnquiries({ backfill = false } = {}) {
  const scan = backfill ? BACKFILL : HOURLY;
  const sites = await listSites();
  const ownDomains = [
    ...TEAM_DOMAINS,
    ...sites.map((s) => (s.domain || "").toLowerCase().replace(/^www\./, "")).filter(Boolean),
  ];
  const deleted = await loadDeleted();

  const unavailable = [];
  const found = [];
  let read = 0;
  // One mailbox at a time when backfilling: thousands of message reads in
  // parallel across fifteen mailboxes is how Gmail starts answering 429.
  const each = async (s) => {
    try {
      const ctx = await getSiteContext(s.slug);
      if (!ctx) return;
      const inbox = await listInbox(ctx.creds?.outreach, {
        max: scan.max,
        pages: scan.pages,
        q: `${ENQUIRY_QUERY} ${scan.q} -in:trash`,
        inboxOnly: false,
        includeSpam: true,
      });
      if (!inbox.available) return void unavailable.push(s.name);
      read += inbox.messages.length;
      const hub = String(inbox.address || "").toLowerCase() === HUB.toLowerCase();
      for (const msg of inbox.messages) {
        // Archived mail counts in a backfill; the hourly run keeps to what
        // is still waiting in the inbox or junk.
        if (!backfill && !msg.inInbox && !msg.spam) continue;
        const hit = advertisingEnquiry(msg, { ownDomains });
        if (hit) found.push({ site: s, mailbox: inbox.address, hub, msg, ...hit });
      }
    } catch (err) {
      unavailable.push(`${s.name} (${err.message})`);
    }
  };
  if (backfill) for (const s of sites) await each(s);
  else await Promise.all(sites.map(each));

  // One candidate per email (title copy first), then the oldest per thread.
  const byMessage = new Map();
  for (const c of found) {
    const k = c.msg.messageId || `${c.mailbox}|${c.msg.id}`;
    const prev = byMessage.get(k);
    if (!prev || (prev.hub && !c.hub)) byMessage.set(k, c);
  }
  const byThread = new Map();
  for (const c of [...byMessage.values()].sort((a, b) => new Date(a.msg.date || 0) - new Date(b.msg.date || 0))) {
    const k = `${c.mailbox}|${c.msg.threadId || c.msg.id}`;
    if (!byThread.has(k)) byThread.set(k, c);
  }
  // Title copies before hub copies, so check 3 sees the title's row first.
  const candidates = [...byThread.values()].sort((a, b) => Number(a.hub) - Number(b.hub));

  const created = [];
  let skippedDeleted = 0;
  for (const c of candidates) {
    const { msg, sender } = c;
    const threadId = msg.threadId || msg.id;
    if ((msg.messageId && deleted.has(msg.messageId)) || deleted.has(`${c.mailbox}|${threadId}`)) {
      skippedDeleted++;
      continue;
    }
    const or = [{ mailbox: c.mailbox, gmailThreadId: threadId }];
    if (msg.messageId) or.push({ gmailMessageId: msg.messageId });
    const seen = await prisma.advertisingEnquiry.findFirst({ where: { OR: or }, select: { id: true } });
    if (seen) continue;

    const at = msg.date ? new Date(msg.date) : new Date();
    const subject = bareSubject(msg.subject);
    if (sender.email && subject) {
      const same = await prisma.advertisingEnquiry.findMany({
        where: { email: sender.email, receivedAt: { gte: new Date(at - 30 * 864e5), lte: new Date(+at + 30 * 864e5) } },
        select: { subject: true },
      });
      if (same.some((e) => bareSubject(e.subject || "") === subject)) continue;
    }

    const where = `${c.mailbox}${msg.spam ? " (junk folder)" : ""}${c.via === "form" ? " (website form)" : ""}`;
    try {
      const row = await prisma.advertisingEnquiry.create({
        data: {
          siteId: c.site.id,
          company: companyFrom(sender),
          contactName: sender.name && sender.name !== sender.email ? sender.name : null,
          email: sender.email || null,
          subject: msg.subject || null,
          summary: decodeEntities(msg.snippet) || null,
          source: c.via === "form" ? "web_form" : "email",
          mailbox: c.mailbox,
          gmailThreadId: threadId,
          gmailMessageId: msg.messageId || null,
          receivedAt: at,
          createdBy: "Inbox",
          events: {
            create: {
              kind: "created",
              author: "Inbox",
              text: `${backfill ? "Backdated from" : "Found in"} ${where}: “${msg.subject || "(no subject)"}”`,
            },
          },
        },
        select: { id: true, company: true, email: true, subject: true, receivedAt: true },
      });
      created.push({ ...row, title: c.site.name, spam: !!msg.spam });
    } catch (err) {
      // P2002: another run filed the same email a moment ago. Nothing lost.
      if (err?.code !== "P2002") throw err;
    }
  }

  return { checked: sites.length - unavailable.length, read, candidates: candidates.length, skippedDeleted, created, unavailable };
}
