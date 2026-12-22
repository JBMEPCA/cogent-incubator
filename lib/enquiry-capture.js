import { prisma } from "./prisma";
import { listSites, getSiteContext } from "./site";
import { listInbox } from "./gmail";
import { ENQUIRY_QUERY, advertisingEnquiry } from "./mail-triage";
import { HUB } from "./inbox-labels";

// Advertising enquiries from every title's inbox into the Enquiries list,
// unassigned at stage "new". Run hourly by /api/cron/enquiries and on demand
// by "Check inboxes now" on /enquiries.
//
// Never twice for one conversation. Three checks, because one email reaches
// two mailboxes (each title forwards to the hub, see lib/fleet-mail.js):
//   1. the RFC Message-ID, identical in both copies;
//   2. the mailbox + Gmail thread, so a later reply in a thread already listed
//      is not a new enquiry;
//   3. the same sender and subject within 30 days, for a reply that reached
//      the hub as a thread of its own there.
// Within one run the title's own copy beats the hub's, as on the mail page,
// because it says which magazine the enquiry was for.

// Three days back: an hourly job that misses a few ticks still catches up,
// and a run over a short window reads only a handful of messages per title.
const WINDOW = "newer_than:3d";
const PER_TITLE = 15;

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

export async function captureEnquiries() {
  const sites = await listSites();
  const ownDomains = sites.map((s) => (s.domain || "").toLowerCase().replace(/^www\./, "")).filter(Boolean);

  const unavailable = [];
  const found = [];
  await Promise.all(
    sites.map(async (s) => {
      try {
        const ctx = await getSiteContext(s.slug);
        if (!ctx) return;
        const inbox = await listInbox(ctx.creds?.outreach, { max: PER_TITLE, q: `${ENQUIRY_QUERY} ${WINDOW}` });
        if (!inbox.available) return void unavailable.push(s.name);
        const hub = String(inbox.address || "").toLowerCase() === HUB.toLowerCase();
        for (const msg of inbox.messages) {
          const hit = advertisingEnquiry(msg, { ownDomains });
          if (hit) found.push({ site: s, mailbox: inbox.address, hub, msg, ...hit });
        }
      } catch (err) {
        unavailable.push(`${s.name} (${err.message})`);
      }
    })
  );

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

  const since = new Date(Date.now() - 30 * 864e5);
  const created = [];
  for (const c of candidates) {
    const { msg, sender } = c;
    const threadId = msg.threadId || msg.id;
    const or = [{ mailbox: c.mailbox, gmailThreadId: threadId }];
    if (msg.messageId) or.push({ gmailMessageId: msg.messageId });
    const seen = await prisma.advertisingEnquiry.findFirst({ where: { OR: or }, select: { id: true } });
    if (seen) continue;

    const subject = bareSubject(msg.subject);
    if (sender.email && subject) {
      const same = await prisma.advertisingEnquiry.findMany({
        where: { email: sender.email, receivedAt: { gte: since } },
        select: { subject: true },
      });
      if (same.some((e) => bareSubject(e.subject || "") === subject)) continue;
    }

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
          receivedAt: msg.date ? new Date(msg.date) : new Date(),
          createdBy: "Inbox",
          events: {
            create: {
              kind: "created",
              author: "Inbox",
              text: `Found in ${c.mailbox}${c.via === "form" ? " (website form)" : ""}: “${msg.subject || "(no subject)"}”`,
            },
          },
        },
        select: { id: true, company: true, email: true },
      });
      created.push({ ...row, title: c.site.name });
    } catch (err) {
      // P2002: another run filed the same email a moment ago. Nothing lost.
      if (err?.code !== "P2002") throw err;
    }
  }

  return { checked: sites.length - unavailable.length, candidates: candidates.length, created, unavailable };
}
