// The press log: one PressEmail per email delivered to a title's press@
// address, and a PressEvent for everything that happens to it.
//
// The desk (lib/press-intake.js) decides; this only writes down what it
// decided, and when, and who. Every function here swallows its own errors and
// logs them: the log must never be the reason a release fails to publish.
//
// docs/pr-pipeline-spec.md, section B.
import { prisma } from "./prisma";
import { outcomeFromResult, senderDomains, bodyFingerprint, dupKey } from "./press-codes";

const quiet = (where) => (e) => {
  console.warn(`[press-log] ${where}: ${e?.message?.slice(0, 200) || e}`);
  return null;
};

function parseFrom(from) {
  const s = String(from || "");
  const m = s.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>/);
  if (m) return { name: m[1].trim() || null, email: m[2].trim().toLowerCase() };
  const e = s.match(/[\w.+-]+@[\w-]+\.[\w.-]+/);
  return { name: null, email: e ? e[0].toLowerCase() : null };
}

/** Header value off a Gmail metadata/full message. */
const header = (m, name) => (m?.payload?.headers || []).find((h) => h.name.toLowerCase() === name.toLowerCase())?.value || "";

/**
 * Write the arrival of one email, if it is not already logged. Takes a Gmail
 * message in metadata or full format. Returns the row (new or existing).
 *
 * `stage`/`reasonCode` let the intake log an email it already knows it will
 * not look at (too old, or never labelled by the press filter) as rejected on
 * arrival, so it is on the PR tab with the reason rather than nowhere.
 */
export async function logArrival({ site, mailbox, message, stage = "received", reasonCode = null, reasonDetail = null }) {
  if (!message?.id || String(message.id).startsWith("dry-")) return null;
  const existing = await prisma.pressEmail.findUnique({ where: { gmailMessageId: message.id } }).catch(quiet("find"));
  if (existing) return existing;
  const from = parseFrom(header(message, "From"));
  const subject = header(message, "Subject").slice(0, 300) || "(no subject)";
  const receivedAt = message.internalDate ? new Date(Number(message.internalDate)) : new Date();
  const { senderDomain, agencyDomain } = senderDomains(from.email);
  try {
    return await prisma.pressEmail.create({
      data: {
        siteId: site.id,
        originalSiteId: site.id,
        mailbox,
        gmailMessageId: message.id,
        threadId: message.threadId || null,
        receivedAt,
        fromName: from.name,
        fromEmail: from.email,
        senderDomain,
        agencyDomain,
        subject,
        dupGroupId: dupKey(subject) || null,
        stage,
        reasonCode,
        reasonDetail,
        events: { create: { kind: "stage", toStage: stage, actor: "desk", note: reasonDetail } },
      },
    });
  } catch (e) {
    // Two ticks raced to log the same email: the other one won, which is fine.
    return prisma.pressEmail.findUnique({ where: { gmailMessageId: message.id } }).catch(quiet("refind"));
  }
}

/**
 * Write what one run of the desk did with one email: the stages it passed
 * through (from `trace`, which processRelease fills in) and where it ended (from
 * its result). Creates the row if the arrival pass missed it.
 *
 *   trace: { feedItemId, parsed: {attachments, images}, text, sorted, lane, siteId }
 */
export async function recordRun({ site, mailbox, msg, result, trace = {}, actor = "desk", note = null, costUsd = null }) {
  if (!msg?.id || String(msg.id).startsWith("dry-")) return null;
  try {
    let row = await prisma.pressEmail.findUnique({ where: { gmailMessageId: msg.id } });
    if (!row) {
      const from = parseFrom(msg.from);
      const { senderDomain, agencyDomain } = senderDomains(from.email);
      row = await prisma.pressEmail.create({
        data: {
          siteId: site.id,
          originalSiteId: site.id,
          mailbox,
          gmailMessageId: msg.id,
          threadId: msg.threadId || null,
          receivedAt: msg.date || new Date(),
          fromName: from.name,
          fromEmail: from.email,
          senderDomain,
          agencyDomain,
          subject: String(msg.subject || "(no subject)").slice(0, 300),
          dupGroupId: dupKey(msg.subject) || null,
          events: { create: { kind: "stage", toStage: "received", actor: "desk" } },
        },
      });
    }

    const events = [];
    const data = {};
    let stage = row.stage;
    const step = (to, extra = {}) => {
      if (stage === to) return;
      events.push({ kind: "stage", fromStage: stage, toStage: to, actor, ...extra });
      stage = to;
    };

    if (trace.feedItemId) data.feedItemId = trace.feedItemId;
    if (trace.parsed) {
      data.attachmentCount = trace.parsed.attachments || 0;
      data.imageCount = trace.parsed.images || 0;
      if (trace.text) data.bodyHash = bodyFingerprint(trace.text);
      if (["received"].includes(stage)) step("parsed");
    }
    if (trace.sorted) {
      const s = trace.sorted;
      data.scores = {
        relevance: s.relevance ?? null,
        newsValue: s.newsValue ?? null,
        usefulness: s.usefulness ?? null,
        isPressRelease: s.isPressRelease ?? null,
        guide: s.guide ?? null,
        pitch: s.pitch ?? null,
        comment: s.comment ?? null,
        advertising: s.advertising ?? null,
        reason: s.reason ? String(s.reason).slice(0, 300) : null,
      };
      if (s.company) data.company = String(s.company).slice(0, 120);
      if (s.embargo?.present) {
        const t = new Date(s.embargo.untilIso || "");
        data.embargoUntil = Number.isNaN(t.getTime()) ? null : t;
        data.embargoClear = !!s.embargo.clear;
      }
      if (trace.lane) data.lane = trace.lane;
      if (["received", "parsed"].includes(stage)) {
        if (stage === "received") step("parsed");
        step("triaged");
      }
    }
    if (trace.label) data.label = trace.label;

    const out = outcomeFromResult(result);
    if (out) {
      if (out.stage) {
        // A rejected or queued email passed through triage on its way, even
        // when the desk turned it down before the sorter (too thin, a dup).
        if (out.stage !== "triaged" && ["received", "parsed"].includes(stage)) step("triaged");
        step(out.stage, { note: out.reasonDetail || null, data: out.reasonCode ? { reasonCode: out.reasonCode } : undefined });
      } else if (out.holdCode === "error") {
        events.push({ kind: "error", actor, note: out.reasonDetail });
      }
      if ("reasonCode" in out) data.reasonCode = out.reasonCode;
      if ("reasonDetail" in out && out.stage) data.reasonDetail = out.reasonDetail || null;
      if ("holdCode" in out) data.holdCode = out.holdCode;
      if (out.articleId) data.articleId = out.articleId;
      if (out.liveUrl) data.liveUrl = out.liveUrl;
      if (out.embargoUntil) data.embargoUntil = out.embargoUntil;
      if (out.stage === "published") data.publishedAt = new Date();
      if (out.stage === "queued" && out.holdCode === "embargo") data.publishedAt = out.embargoUntil || null;
    }
    if (costUsd != null) data.costUsd = (row.costUsd || 0) + costUsd;
    if (note && events.length) events[events.length - 1].note = [events[events.length - 1].note, note].filter(Boolean).join(" | ");
    data.stage = stage;

    // The article's WordPress id, for the page-view pull-back later.
    if (data.articleId && out?.stage === "published") {
      const { forSite } = await import("./prisma");
      const a = await forSite(row.siteId).article.findUnique({ where: { id: data.articleId }, select: { wpPostId: true, prLabel: true } }).catch(() => null);
      if (a?.wpPostId) data.wpPostId = a.wpPostId;
      if (a?.prLabel) data.label = a.prLabel;
    }

    return await prisma.pressEmail.update({
      where: { id: row.id },
      data: { ...data, events: events.length ? { create: events } : undefined },
    });
  } catch (e) {
    return quiet("recordRun")(e);
  }
}

/** A person's action on a row: rescue, reassign, edit. */
export async function logAction(emailId, { kind, actor, note = null, data = null, patch = {} }) {
  return prisma.pressEmail
    .update({
      where: { id: emailId },
      data: { ...patch, events: { create: { kind, actor, note, data: data || undefined } } },
    })
    .catch(quiet(`logAction ${kind}`));
}

/** When a scheduled (embargoed) post has gone live: the sweep tells us. */
export async function markLive(gmailMessageId, url) {
  const row = await prisma.pressEmail.findUnique({ where: { gmailMessageId } }).catch(() => null);
  if (!row || row.stage === "published") return null;
  return prisma.pressEmail
    .update({
      where: { id: row.id },
      data: {
        stage: "published",
        holdCode: null,
        liveUrl: url || row.liveUrl,
        events: { create: { kind: "stage", fromStage: row.stage, toStage: "published", actor: "desk", note: "embargo lifted" } },
      },
    })
    .catch(quiet("markLive"));
}
