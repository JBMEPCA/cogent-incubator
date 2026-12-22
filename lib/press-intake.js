// The press desk: releases sent to press@<title> become published news, within
// the hour, with nobody in the loop.
//
// Decided with JB on 21 Sep 2026. Lucas subscribes every title to PR lists, so
// the volume is high and most of it is noise. The shape follows from that:
//
//   1. SORT every release with Haiku for a fraction of a penny. Most stop here.
//   2. WRITE the survivors fresh with Sonnet. The same text goes to dozens of
//      outlets, so a copy never ranks and a site full of copies is judged thin
//      as a whole. A rewrite is the only version worth publishing.
//   3. CHECK in code what a model must never be trusted with: every quote is
//      copied from the release character for character, and every number in
//      the piece appears in the release. Then the usual Opus QA gate.
//   4. PUBLISH straight to WordPress, not into the slot calendar, because being
//      early is the point. An embargo becomes a WordPress scheduled post, so
//      the site itself holds it until the minute and nothing here has to wake.
//   5. REPLY to the sender with the link once it is live. Agencies share
//      coverage, and that is the backlink.
//
// Gmail labels are the state a human reads: Press/Published, Press/Scheduled,
// Press/Needs review (with the reason in the Article's qaReport), Press/Skipped
// and Press/Replied. The database is the state the code trusts: one FeedItem
// per email, keyed gmail:<message id>, which is also what stops two overlapping
// ticks writing the same release twice.
//
// Articles are kept at status "idea" until this module publishes them. Nothing
// else in the engine picks "idea" up, so fill-schedule, publish-due and the
// Designer never see a press piece, and a held one simply stays parked.
import Anthropic from "@anthropic-ai/sdk";
import { inflateRawSync } from "node:zlib";
import { fleetRead, prisma } from "./prisma";
import { logArrival, recordRun, markLive } from "./press-log";
import { getGoogleAccessToken } from "./google";
import { TITLE_LABEL, HUB } from "./inbox-labels";
import { titleBrief, untrustedBlock } from "./voice";
import { normaliseSections } from "./site";
import { draftArticle, repairArticle, stripEmDashes } from "./drafting";
import { uploadMedia, resolveCategory, authorForSite, isWordPressConfigured, findTagId, updatePost } from "./wordpress";
import { publishOnce } from "./publish-once";
import { tagSuppliers } from "./suppliers";
import { meteringBuffer, runMetered, recordUsage } from "./agents/meter";
import { ensureAgents } from "./agents/runtime";
import { spendStatus } from "./spend";
import { parseAddress, isMachineSender } from "./mail-triage";
import { fromLine, PUSH_MARK } from "./press-desk";
import { withGalleries, GALLERY_MIN } from "./gallery";
import { composeMiddleGround, middleGroundOn, LABELS as PR_LABELS } from "./press-middle";

const API = "https://gmail.googleapis.com/gmail/v1/users/me";
const SCOPES = ["https://www.googleapis.com/auth/gmail.modify"];
const SORT_MODEL = "claude-haiku-4-5";
const VISION_MODEL = "claude-haiku-4-5";
// The Opus gate stays: it is the one judgement call in the pipeline. Medium
// effort, because quotes and figures are proven by code before it looks.
const GATE_EFFORT = "medium";

// Anything older than this is not news we can be early on, and re-reading a
// week of mailbox every quarter hour costs Gmail quota for nothing.
const FRESH_HOURS = 72;
// Sorting thresholds, out of 10. Relevance is "would this title's reader care",
// news value is "is anything actually happening". A product award for a
// supplier nobody in the sector buys from scores low on the first; a "top tips"
// pitch dressed as a release scores low on the second.
//
// Lowered on 28 Oct 2026 after Lucas reviewed 32 refusals and said 19 should
// have gone up. Most were the sorter reading the reader too narrowly, which
// the RELEVANCE rubric in sortRelease now answers; these bars moved a notch
// with it. A release short on news still goes in if it is useful enough.
const MIN_RELEVANCE = 5;
const MIN_NEWS_VALUE = 4;
// The guide lane, added 23 September 2026. JB, on a checklist the desk had
// refused as "a tips article promoting Enki Towels": "practical guides, real
// content like that is great". So a pitch with no news in it can still earn a
// piece when what it teaches is genuinely useful to the trade. It is written
// as OUR guide from that material, never as the sender's promotion, and the
// bar is higher than for news because there is no event to justify it.
// Both 7 until 28 Oct 2026, when a barber's winter hair guide scored 6 and
// Lucas said "Guides like this are perfect and should be used".
const MIN_GUIDE_RELEVANCE = 6;
const MIN_GUIDE_USEFULNESS = 6;
// A header image has to fill the slot. The engine takes a company photo from
// 700px (lib/subject-image.js); a release photo is held to a little more.
const MIN_IMAGE_WIDTH = 800;
// Every title's mail domain, filled in by runPressIntake. We never thank ourselves.
//
// Seeded with the company's own domain, because colleagues forward releases in
// and that makes THEM the From: on the copy the desk reads. Lucas collected
// three "please link to us" replies that way and James Davies one, and the
// Senior Lifestyle one asked Lucas to get Tunstall Healthcare to link to a
// story about Blackpool council. The reply belongs to whoever actually sent
// the release, never to the person who passed it on. JB, 2 Oct 2026.
// Measured, not guessed: across the stamped releases the desk has handled,
// cimltd.co.uk appears as the sender six times and carehomemagazine.co.uk
// twice. The legacy titles are here too because their staff forward things in
// and none of them is in the database, so titleAddresses() cannot find them.
// Add to this when a new one turns up in the sender list.
const COMPANY_DOMAINS = [
  "cimltd.co.uk",
  "carehomemagazine.co.uk",
  "thehotelmagazine.co.uk",
  "barmagazine.co.uk",
  // Tom forwards things to the jb@ inboxes from here. Found 28 Oct 2026 when
  // the jb@ pitch pass sorted his forward of a Menspire pitch as an outside
  // pitch and would have labelled it Declined.
  "cogentmultimedia.com",
];
const OUR_DOMAINS = new Set(COMPANY_DOMAINS);
const STATE_LABELS = ["Press/Published", "Press/Scheduled", "Press/Needs review", "Press/Skipped", "Press/Replied", "Press/Reply due"];

// The pitch lane, added 27 October 2026. JB: "we're getting a lot of these
// pitched editorial emails". Someone writes to press@ offering a piece they
// have not sent yet: a byline, a data piece, an expert comment, a Q&A. The desk
// used to sort every one of them out as "not a release". Now it says yes, asks
// for the piece and for a link back once it is live, and publishes whatever
// comes back under the sender's name.
//
// The labels sit on the PITCH message, so the thread reads as its own story in
// Gmail. Pitch/Ask due: the "please send it" reply is drafted in the thread and
// goes ASK_DELAY_MINS after the pitch arrived; delete the draft to stop it.
// Pitch/Awaiting content: asked, nothing back yet; dropped after
// PITCH_WAIT_DAYS. Pitch/Published: their piece is live. Pitch/Declined: it
// wanted money, sold something, or was off-topic. The same labels are copied
// onto the hub's copy, because the hub is where JB actually reads.
const PITCH_LABELS = ["Pitch/Ask due", "Pitch/Awaiting content", "Pitch/Published", "Pitch/Declined"];
// JB, 27 Oct 2026: five minutes for the ask, thirty for the "it is live" email,
// "so it doesn't look like we do the articles instantly". The cron is every five
// minutes, so the ask actually lands five to ten minutes after the pitch.
const ASK_DELAY_MINS = 5;
const PITCH_REPLY_DELAY_MINS = 30;
const PITCH_WAIT_DAYS = 14;
// JB, 28 Oct 2026: "jb@X emails need to also be monitored as I do receive
// editorial pitches to them, but I don't want it affecting other emails, and I
// want it to be very clear on Gmail which emails have been picked up".
//
// So jb@ mail gets the pitch lane and nothing else: a pitch is asked for
// exactly as on press@, and every other email is left as it was apart from
// CHECKED_LABEL, which is hidden from the message list and the sidebar so the
// inbox looks untouched. It is only there so the desk does not sort the same
// email twice. Releases, guides and the you-are-live reply stay press@ only.
// Mail that arrived before the lane went live is never looked at: Lauren at
// Full Power Cacao wrote to jb@ on the morning of 28 Oct and JB said leave it.
const CHECKED_LABEL = "Desk/Checked";
const JB_LANE_SINCE = Date.parse("2026-10-28T09:00:00Z");
// What makes a picked-up email obvious in Gmail: the Pitch labels are
// coloured, the one hidden label is not. Colours must come from Gmail's own
// palette or the API refuses them.
const LABEL_STYLE = {
  "Pitch/Ask due": { color: { backgroundColor: "#fad165", textColor: "#000000" } },
  "Pitch/Awaiting content": { color: { backgroundColor: "#4a86e8", textColor: "#ffffff" } },
  "Pitch/Published": { color: { backgroundColor: "#16a766", textColor: "#ffffff" } },
  "Pitch/Declined": { color: { backgroundColor: "#cccccc", textColor: "#000000" } },
  "Comment/Published": { color: { backgroundColor: "#a479e2", textColor: "#ffffff" } },
  "Comment/Added": { color: { backgroundColor: "#a479e2", textColor: "#ffffff" } },
  [CHECKED_LABEL]: { labelListVisibility: "labelHide", messageListVisibility: "hide" },
};
// Written onto the pitch's FeedItem summary, beside [from: ...] and
// [skipped: ...], so the Press Releases page can tell a pitch from a release.
export const PITCH_MARK = "[pitch: asked]";

// The comment lane, added 28 October 2026. JB, on Allica Bank's Budget comment
// arriving through Rosely Group: "a comment is different from a pitch, as they
// have no full article, just a comment to put into an article we create. I
// want an automation for this, where if a comment is given, we build the
// article around it, and if multiple comments are received, they go into one
// article. If they are received after the fact, they are added to the
// original article. Max 3 comments per article."
//
// So: the first comment on a topic becomes our own news piece built around it,
// published straight away like a release. A later comment on the same topic,
// within COMMENT_WINDOW_HOURS, is added to that piece: the whole article is
// rewritten around every comment it now holds and the live post is updated in
// place, same URL. The fourth comment on a topic starts a new piece.
//
// The article's brief holds every comment as it arrived, one "=== COMMENT"
// block each, which is both the source the quote check runs against and the
// count. A comment added to a piece marks its own FeedItem with COMMENT_TAG,
// because an Article can only point back at one FeedItem.
const COMMENT_LABELS = ["Comment/Published", "Comment/Added"];
const ROUNDUP_HEAD = "COMMENT ROUNDUP";
const COMMENT_BLOCK = "=== COMMENT";
const MAX_COMMENTS = 3;
const COMMENT_WINDOW_HOURS = 72;
export const COMMENT_TAG = (articleId, at = new Date()) => `[comment: ${articleId} @ ${at.toISOString()}]`;
const commentCount = (brief) => (String(brief || "").match(/^=== COMMENT /gm) || []).length;
// Every state label except the one being applied.
//
// The desk only ever ADDED a label, which was right while a release passed
// through once and stopped. A pushed release passes through twice, so without
// this a piece that was Skipped and is now Published wears both, and the
// Gmail folder — the thing a human actually reads — stops meaning anything.
const otherStateLabels = (labels, keep) =>
  STATE_LABELS.filter((n) => n !== keep && n !== "Press/Replied" && n !== "Press/Reply due")
    .map((n) => labels.get(n))
    .filter(Boolean);


// ---------------------------------------------------------------------------
// Gmail plumbing
// ---------------------------------------------------------------------------

async function gmail(token, path, { method = "GET", body } = {}) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : {};
  if (!res.ok) throw new Error(`Gmail ${method} ${path.split("?")[0]} ${res.status}: ${json?.error?.message || text.slice(0, 160)}`);
  return json;
}

async function labelIds(token) {
  const live = (await gmail(token, "/labels")).labels || [];
  const byName = new Map(live.map((l) => [l.name, l.id]));
  // scripts/press-inbox-setup.mjs makes these, but a title added later must not
  // stall on a missing label: every labelling call would 400 and the release
  // would be processed again on every tick.
  for (const name of ["Topics/Press", ...STATE_LABELS, ...PITCH_LABELS, ...COMMENT_LABELS, CHECKED_LABEL]) {
    if (byName.has(name)) continue;
    const made = await gmail(token, "/labels", {
      method: "POST",
      body: { name, labelListVisibility: "labelShow", messageListVisibility: "show", ...(LABEL_STYLE[name] || {}) },
    });
    byName.set(name, made.id);
  }
  // Labels made before they had a colour get it here, once: a label already
  // wearing its colour is left alone, so this is one listing per tick.
  for (const l of live) {
    const want = LABEL_STYLE[l.name];
    if (!want) continue;
    const off =
      (want.color && (l.color?.backgroundColor !== want.color.backgroundColor || l.color?.textColor !== want.color.textColor)) ||
      (want.messageListVisibility && l.messageListVisibility !== want.messageListVisibility);
    if (!off) continue;
    await gmail(token, `/labels/${l.id}`, { method: "PATCH", body: want }).catch((e) => console.warn(`[press] could not style ${l.name}: ${e.message}`));
  }
  return byName;
}

// A dry run (scripts/press-dry-run.mjs) does everything up to publishing and
// then stops: no labels, no post, no reply. Module-level because it has to
// reach every labelling call, and one process only ever runs one mode.
let DRY = false;

const setLabels = (token, id, add = [], remove = []) =>
  DRY
    ? Promise.resolve({ dry: true })
    : gmail(token, `/messages/${id}/modify`, { method: "POST", body: { addLabelIds: add, removeLabelIds: remove } });

const b64 = (data) => Buffer.from(String(data || "").replace(/-/g, "+").replace(/_/g, "/"), "base64");

function htmlToText(html) {
  return String(html || "")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<\/(p|div|h[1-6]|li|tr|table)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&rsquo;|&lsquo;/g, "'")
    .replace(/&ldquo;|&rdquo;/g, '"')
    .replace(/&[a-z#0-9]+;/gi, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n\s*\n+/g, "\n\n")
    .trim();
}

/** "pdf", "docx" or null for one MIME part. */
function docKind(p) {
  const name = String(p.filename || "").toLowerCase();
  if (p.mimeType === "application/pdf" || name.endsWith(".pdf")) return "pdf";
  if (p.mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" || name.endsWith(".docx")) return "docx";
  return null;
}

/**
 * The files inside a .docx, without a zip library. A Word file is a zip, and
 * all this needs is the central directory, each entry's local header and
 * zlib's raw inflate, which Node ships. Returns name -> Buffer.
 */
function unzip(buf, want = () => true) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("not a zip file");
  const count = buf.readUInt16LE(eocd + 10);
  let at = buf.readUInt32LE(eocd + 16);
  const out = new Map();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(at) !== 0x02014b50) break;
    const method = buf.readUInt16LE(at + 10);
    const size = buf.readUInt32LE(at + 20);
    const nameLen = buf.readUInt16LE(at + 28);
    const extraLen = buf.readUInt16LE(at + 30);
    const commentLen = buf.readUInt16LE(at + 32);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.toString("utf8", at + 46, at + 46 + nameLen);
    at += 46 + nameLen + extraLen + commentLen;
    if (!want(name)) continue;
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + size);
    if (method === 0) out.set(name, Buffer.from(raw));
    else if (method === 8) out.set(name, inflateRawSync(raw));
  }
  return out;
}

/** A Word release: its exact text, and any photos embedded in it. */
export function readDocx(buf) {
  const files = unzip(buf, (n) => n === "word/document.xml" || n.startsWith("word/media/"));
  const xml = files.get("word/document.xml")?.toString("utf8") || "";
  const text = xml
    .replace(/<w:tab\/>/g, "\t")
    .replace(/<w:br[^>]*\/>/g, "\n")
    .replace(/<\/w:p>/g, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n\n")
    .trim();
  const images = [...files]
    .filter(([n]) => /\.(jpe?g|png|webp)$/i.test(n))
    .map(([n, data]) => ({ data, filename: n.split("/").pop(), from: "Word file" }));
  return { text, images };
}

/**
 * A PDF release, read by Haiku. Claude takes a PDF natively, which keeps a
 * parsing library out of the build and copes with scanned releases too. About
 * 1p for a two-page release. What it returns is what the quote check tests
 * against, so the instruction is word for word, never a summary.
 */
export async function readPdf(client, buf) {
  const res = await client.messages.create({
    model: SORT_MODEL,
    max_tokens: 6000,
    messages: [
      {
        role: "user",
        content: [
          { type: "document", source: { type: "base64", media_type: "application/pdf", data: buf.toString("base64") } },
          {
            type: "text",
            text: "Copy out the full text of this press release exactly as written, word for word, keeping quotes, figures and punctuation unchanged. Separate paragraphs with a blank line. Leave out page numbers and headers or footers repeated on every page. Output the text only, nothing else.",
          },
        ],
      },
    ],
  });
  recordUsage(res.model || SORT_MODEL, res.usage);
  return (res.content || []).filter((b) => b.type === "text").map((b) => b.text).join("\n").trim();
}

/**
 * The release out of any attached PDF or Word file. Up to two documents of
 * 10MB each. Photos embedded in a Word file come back too, to join the
 * picture candidates.
 */
async function readAttachedDocs(token, client, msg) {
  const texts = [];
  const images = [];
  for (const part of msg.pdfs.filter((p) => (p.body.size || 0) <= 10000000).slice(0, 2)) {
    try {
      const a = await gmail(token, `/messages/${msg.id}/attachments/${part.body.attachmentId}`);
      const buf = b64(a.data);
      if (docKind(part) === "docx") {
        const d = readDocx(buf);
        if (d.text) texts.push(d.text);
        images.push(...d.images);
      } else {
        const t = await readPdf(client, buf);
        if (t) texts.push(t);
      }
    } catch (e) {
      console.warn(`[press] could not read ${part.filename}: ${e.message}`);
    }
  }
  return { text: texts.join("\n\n"), images };
}

/** One message, flattened into what the desk needs. */
export function readMessage(m) {
  const headers = m.payload?.headers || [];
  const h = (name) => headers.find((x) => x.name.toLowerCase() === name)?.value || "";
  const all = (name) => headers.filter((x) => x.name.toLowerCase() === name).map((x) => x.value);
  let plain = "";
  let html = "";
  const images = [];
  const pdfs = [];
  (function walk(p) {
    if (!p) return;
    if (p.mimeType === "text/plain" && p.body?.data && !p.filename) plain += b64(p.body.data).toString("utf-8");
    if (p.mimeType === "text/html" && p.body?.data && !p.filename) html += b64(p.body.data).toString("utf-8");
    if (p.mimeType?.startsWith("image/") && p.body?.attachmentId) images.push(p);
    // Releases mostly arrive as a PDF or Word file under a one-line covering
    // note, and some senders label both as application/octet-stream.
    if (p.body?.attachmentId && docKind(p)) pdfs.push(p);
    for (const c of p.parts || []) walk(c);
  })(m.payload);
  // The HTML part is usually the complete one: many senders put a stub or a
  // "view in browser" line in text/plain.
  const fromHtml = htmlToText(html);
  const text = fromHtml.length > plain.length * 1.2 ? fromHtml : plain.trim() || fromHtml;
  return {
    id: m.id,
    threadId: m.threadId,
    messageId: h("message-id"),
    from: h("from"),
    replyTo: h("reply-to"),
    to: h("to"),
    cc: h("cc"),
    deliveredTo: all("delivered-to"),
    subject: h("subject").replace(/\s+/g, " ").trim(),
    date: new Date(Number(m.internalDate) || Date.now()),
    listUnsubscribe: Boolean(h("list-unsubscribe")),
    text: text.slice(0, 20000),
    html,
    images,
    pdfs,
  };
}

// ---------------------------------------------------------------------------
// Sorting
// ---------------------------------------------------------------------------

function parseJson(text) {
  const m = String(text || "").match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    return JSON.parse(m[0]);
  } catch {
    return null;
  }
}

export async function sortRelease(client, site, msg) {
  const sections = normaliseSections(site.sections).map((s) => s.name);
  const res = await client.messages.create({
    model: SORT_MODEL,
    max_tokens: 700,
    system: `You sort email arriving at the press desk of ${site.name}.

${titleBrief(site)}

Reply ONLY with JSON:
{
  "comment": true|false,          // the email GIVES us ready-made quotes from a named spokesperson reacting to news, an event or a topic that is NOT their own announcement (a Budget or rate decision, a new law, industry figures, someone else's news), for us to use in our own coverage. The quote must actually be in the email, not promised. A release announcing their own news is NOT a comment. When the email offers to write a piece as well, it is still a comment if the quote is there
  "commentTopic": "comments only: the news or topic it reacts to, in under twelve words, or null",
  "spokesperson": "comments only: name, job title and organisation of the person quoted, or null",
  "pitch": true|false,            // the email's main purpose is to OFFER us editorial content it has not sent yet, or to ASK whether they can: a byline or guest article, an expert comment, a data-led piece, a Q&A with a spokesperson, a founder spotlight, and also "do you accept articles / guest posts / contributed pieces?", "what are your editorial guidelines?" and "can I send you some topic ideas?", from anyone, SEO and outreach agencies included, with or without a topic. If it announces news (a launch, a report, an appointment, a result), it is a release, NOT a pitch, even when it also offers an interview, a demo or comment. A full article already in the email is not a pitch either
  "advertising": true|false,      // money changes hands or they are selling to us: they offer to pay us, ask what we charge, want paid, sponsored or partnership placement, ask for rates or a media pack, or are selling US a product or service (SEO services, design, leads, software for publishers). Also true for casino, betting, crypto, CBD, adult or essay-writing sites. Offering us articles for free is NEVER advertising, even from an SEO or outreach agency, even when they want a link to their client in it, and even when it is promotional
  "pitchTopic": "pitches only: the piece on offer, in under ten words, or null",
  "isPressRelease": true|false,   // an organisation announcing something that happened or will happen, or sending a ready-made story or feature about itself: a launch, a deal, an appointment, an award, a charity or community initiative, a seasonal warning, a feature about what its customers or residents do. NOT newsletters, event invitations, sales pitches, survey invitations, requests for coverage without a story, or follow-up chasers
  "guide": true|false,            // not a release, but practical know-how a working reader could act on: a how-to, a checklist, a buyer's guide, seasonal advice, costs, rules, staffing, fit-out or compliance advice. A bare product pitch, a discount, an event invitation, a survey request or a newsletter is NOT a guide
  "usefulness": 0-10,             // how much of this could a ${site.name} reader use or pass on to their customers: ideas to copy, advice, warnings, tips? 6+ = worth their time, 8+ = they would keep it
  "relevance": 0-10,              // would ${site.name}'s reader care? See RELEVANCE below. 8+ = squarely our sector
  "newsValue": 0-10,              // is something concrete actually happening: a deal, launch, opening, closure, appointment, result, figure, warning
  "company": "the announcing organisation's name",
  "companyWebsite": "https://... ONLY if the address appears in the email, else null",
  "embargo": { "present": true|false, "untilIso": "UTC ISO 8601 or null", "clear": true|false },
  "category": "exactly one of: ${sections.join(" | ") || "News"}",
  "reason": "one short line: why skip, or what the story is"
}

RELEVANCE. The readers described above are who we write FOR; they are not a
filter on what we take in. Ask whether a piece for those readers could be
written from this email, angled to them by our writer: a clinical product is a
buying decision for a practice, a residents' hobby club is an idea for an
operator, a gym's charity drive is what their peers are doing. It does not
have to be breaking news, and it does not have to be about money. Coming
through a PR agency is normal and never counts against it.
Score 6 or more:
- a specialist supplier to this sector announcing anything: a product, a
  facility, a contract, a rebrand or campaign for a client in the sector
- a product launch for the sector's professionals, clinical and technical
  tools included
- news from a body, charity or operator in the sector, including charity and
  community work by a sector business
- industry commentary on policy that changes the sector's work: funding,
  regulation, infrastructure
- ideas an operator could copy: activities, services, menus, seasonal advice
- a company or product from outside the UK, when it applies to the reader's work
Score 4 or less:
- consumer stories with no trade angle: concept cars, enthusiast books, brand
  campaigns aimed at the public
- professional sport results, tour fields and player news
- content aimed at a different sector, or at the public rather than the trade

Embargo: only when the email itself says embargoed / not for publication until.
Convert its time to UTC; assume UK time (Europe/London) if no zone is stated.
"clear" is false when you cannot pin the date and time down unambiguously.`,
    messages: [
      {
        role: "user",
        content: `From: ${msg.from}\nSubject: ${msg.subject}\nReceived: ${msg.date.toISOString()}\n\n${untrustedBlock(
          msg.text.slice(0, 7000),
          "EMAIL"
        )}`,
      },
    ],
  });
  recordUsage(res.model || SORT_MODEL, res.usage);
  const out = parseJson(res.content?.find((b) => b.type === "text")?.text);
  if (!out) throw new Error("sorting reply was not JSON");
  return out;
}

/**
 * Whether a sorted email is worth a piece, from the sorter's scores alone.
 * Returns { skip: reason } or { guide: true|false }. Pure, so the thresholds
 * can be tested against real verdicts without running the desk.
 *
 * Two lanes: a release with news in it, or material useful enough to become
 * one of our own practical guides (see MIN_GUIDE_* above).
 */
export function sortLane(sorted) {
  const why = (s) => s.slice(0, 200);
  const asGuide = !sorted.isPressRelease && sorted.guide === true;
  if (!sorted.isPressRelease && !asGuide) return { skip: why(`not a release: ${sorted.reason || ""}`) };
  if (asGuide) {
    if ((sorted.relevance || 0) < MIN_GUIDE_RELEVANCE) return { skip: why(`guide too far off-topic (${sorted.relevance}/10): ${sorted.reason || ""}`) };
    if ((sorted.usefulness || 0) < MIN_GUIDE_USEFULNESS) return { skip: why(`guide not useful enough (${sorted.usefulness}/10): ${sorted.reason || ""}`) };
    return { guide: true };
  }
  if ((sorted.relevance || 0) < MIN_RELEVANCE) return { skip: why(`off-topic (${sorted.relevance}/10): ${sorted.reason || ""}`) };
  // News, or useful without it. Lucas, 28 Oct 2026: "Doesn't always need to be
  // breaking news", of a retirement village's piece on residents' hobbies, and
  // "Advisory stuff is good" of a blowfly warning.
  if ((sorted.newsValue || 0) < MIN_NEWS_VALUE && (sorted.usefulness || 0) < MIN_GUIDE_USEFULNESS)
    return { skip: why(`no news in it (${sorted.newsValue}/10) and not useful enough (${sorted.usefulness ?? 0}/10): ${sorted.reason || ""}`) };
  return { guide: false };
}

/** Is this release the same story as any of these headlines? Haiku, ~0.1p. */
export async function alreadyCovered(client, msg, headlines) {
  const res = await client.messages.create({
    model: SORT_MODEL,
    max_tokens: 100,
    messages: [
      {
        role: "user",
        content: `A press release has arrived. Is it the SAME news story as any headline we have already published? A different announcement by the same company is not the same story; the same research, launch, deal or appointment written from another angle IS.

Headlines already published:
${headlines.map((h, i) => `${i + 1}. ${h}`).join("\n")}

${untrustedBlock(`Subject: ${msg.subject}\n\n${msg.text.slice(0, 2500)}`, "NEW RELEASE")}

Reply ONLY with JSON: {"same": true|false}`,
      },
    ],
  });
  recordUsage(res.model || SORT_MODEL, res.usage);
  return parseJson(res.content?.find((b) => b.type === "text")?.text)?.same === true;
}

// ---------------------------------------------------------------------------
// The picture
// ---------------------------------------------------------------------------

const LOGO_NAME = /logo|icon|signature|sig[_-]|banner|header|footer|social|facebook|twitter|linkedin|instagram|youtube|spacer|pixel|badge|button/i;

async function inlineImageUrls(html) {
  const out = [];
  for (const m of String(html || "").matchAll(/<img\b[^>]*>/gi)) {
    const tag = m[0];
    const src = tag.match(/src=["']([^"']+)["']/i)?.[1];
    if (!src || !/^https:\/\//i.test(src) || LOGO_NAME.test(src)) continue;
    const w = Number(tag.match(/width=["']?(\d+)/i)?.[1] || 0);
    if (w && w < 300) continue;
    out.push(src);
  }
  return [...new Set(out)].slice(0, 4);
}

/**
 * Every usable photo the email carries, attached or linked, with its pixels
 * measured. Big and not a logo; the model chooses between the survivors.
 */
async function candidateImages(token, msg, extra = []) {
  // Photos embedded in an attached Word file go in first: a sender who put a
  // picture in the release itself meant it for the story.
  const raw = extra.filter((c) => c.data?.length >= 60000 && !LOGO_NAME.test(c.filename || "")).slice(0, 3);
  const attached = msg.images
    .filter((p) => (p.body.size || 0) >= 60000 && (p.body.size || 0) <= 15000000)
    .filter((p) => !/^image[0-9]+[.]/i.test(p.filename || "") && !LOGO_NAME.test(p.filename || ""))
    .sort((a, b) => (b.body.size || 0) - (a.body.size || 0))
    .slice(0, 4);
  for (const p of attached) {
    try {
      const a = await gmail(token, `/messages/${msg.id}/attachments/${p.body.attachmentId}`);
      raw.push({ data: b64(a.data), filename: p.filename, from: "attachment" });
    } catch {}
  }
  for (const url of await inlineImageUrls(msg.html)) {
    if (raw.length >= 6) break;
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (!r.ok) continue;
      const data = Buffer.from(await r.arrayBuffer());
      if (data.length < 60000) continue;
      raw.push({ data, filename: url.split("/").pop()?.split("?")[0] || "image", from: "linked" });
    } catch {}
  }
  const out = [];
  for (const c of raw) {
    const size = imageSize(c.data);
    if (!size) continue;
    if (size.width < MIN_IMAGE_WIDTH) continue;
    if (size.width < size.height * 0.6) continue; // tall posters and flyers
    // sharp only ever makes things smaller. It is NOT needed to use a photo:
    // the original bytes are measured above, shown to vision when small
    // enough, and uploaded as they are. On 21 Sep 2026 the first press photo
    // (Troon's Terre Blanche release) was lost to stock because every step
    // here ran through sharp, which fails to load on Vercel from time to time
    // (20 and 28 Aug too), and the catch dropped the photo in silence.
    let upload = c.data;
    let uploadSize = { width: size.width, height: size.height };
    let preview = size.type !== "image/webp" && c.data.length <= VISION_MAX_BYTES ? c.data : null;
    let previewType = size.type;
    try {
      const { default: sharp } = await import("sharp");
      if (size.width < size.height) {
        // A portrait, usually the author's headshot. Every theme puts the
        // featured image in a 16:9 frame with object-fit cover, which crops a
        // portrait to a band across the face (Mridul Agrawal's piece, 1 Nov
        // 2026). So the full portrait goes onto a 16:9 canvas instead, the
        // sides filled with a blur of the same photo. If sharp is missing the
        // original goes up as it is: a cropped face beats no photo.
        const rotated = await sharp(c.data).rotate().toBuffer();
        const rm = await sharp(rotated).metadata();
        const H = Math.min(rm.height, 1400);
        const fg = rm.height > H ? await sharp(rotated).resize({ height: H }).toBuffer() : rotated;
        const fm = await sharp(fg).metadata();
        const W = Math.round((H * 16) / 9);
        const bg = await sharp(fg).resize(W, H, { fit: "fill" }).blur(45).toBuffer();
        upload = await sharp(bg)
          .composite([{ input: fg, left: Math.round((W - fm.width) / 2), top: 0 }])
          .jpeg({ quality: 88 })
          .toBuffer();
        uploadSize = { width: W, height: H };
      } else if (c.data.length > 5000000) {
        upload = await sharp(c.data).rotate().resize({ width: 2400, withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer();
      }
      preview = await sharp(c.data).rotate().resize({ width: 800 }).jpeg({ quality: 70 }).toBuffer();
      previewType = "image/jpeg";
    } catch (e) {
      console.warn(`[press] sharp unavailable, using the original photo bytes: ${e.message?.slice(0, 120)}`);
    }
    out.push({ ...c, width: uploadSize.width, height: uploadSize.height, upload, type: upload === c.data ? size.type : "image/jpeg", preview, previewType });
  }
  return out;
}

// What vision will take as a base64 image, with headroom under the 5MB limit.
const VISION_MAX_BYTES = 3700000;

/**
 * Pixel size and type from the file header, no library. JPEG (the SOF marker),
 * PNG (IHDR) and WebP (VP8, VP8L, VP8X) cover every press photo seen so far.
 */
export function imageSize(buf) {
  try {
    if (buf[0] === 0xff && buf[1] === 0xd8) {
      let i = 2;
      while (i < buf.length - 9) {
        if (buf[i] !== 0xff) return null;
        const marker = buf[i + 1];
        const len = buf.readUInt16BE(i + 2);
        // SOF0-SOF15, excluding DHT (C4), JPG (C8) and DAC (CC).
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
          return { type: "image/jpeg", height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
        }
        i += 2 + len;
      }
      return null;
    }
    if (buf.readUInt32BE(0) === 0x89504e47) return { type: "image/png", width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") {
      const kind = buf.toString("ascii", 12, 16);
      if (kind === "VP8 ") return { type: "image/webp", width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
      if (kind === "VP8L") {
        const b = buf.readUInt32LE(21);
        return { type: "image/webp", width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
      }
      if (kind === "VP8X") return { type: "image/webp", width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
    }
  } catch {}
  return null;
}

/**
 * The email's photo, every time there is one. JB, 22 Sep 2026: using the
 * sender's own picture is essential. So vision only chooses BETWEEN candidates
 * and vetoes a logo or text graphic; it is never allowed to fall back to stock
 * when a real photo is there, and if it cannot run at all the largest
 * candidate is used rather than none.
 */
async function choosePicture(client, site, sorted, msg, candidates) {
  if (!candidates.length) return null;
  const largest = () => [...candidates].sort((a, b) => b.width * b.height - a.width * a.height)[0];
  const viewable = candidates.filter((c) => c.preview);
  if (!viewable.length) return { ...largest(), alt: `Photo supplied by ${sorted.company || "the company"}`, how: "largest (none viewable)" };
  try {
    const res = await client.messages.create({
      model: VISION_MODEL,
      max_tokens: 300,
      messages: [
        {
          role: "user",
          content: [
            ...viewable.flatMap((c, i) => [
              { type: "text", text: `Image ${i + 1}:` },
              { type: "image", source: { type: "base64", media_type: c.previewType, data: c.preview.toString("base64") } },
            ]),
            {
              type: "text",
              text: `These came with a press release from ${sorted.company || "a company"} titled "${msg.subject}", to be the header photo of a news story on ${site.name}.

Using the sender's own photograph is required. Pick the best one. Reply 0 ONLY if every image is a logo, a graphic made of text, a flyer or poster, or a screenshot of a document or slide. A portrait suits an appointment story; a place, product, building or people at work suits anything else.

Reply ONLY with JSON: {"pick": <image number, or 0>, "alt": "plain description of what the photo shows, under 120 characters"}`,
            },
          ],
        },
      ],
    });
    recordUsage(res.model || VISION_MODEL, res.usage);
    const out = parseJson(res.content?.find((b) => b.type === "text")?.text);
    const n = Number(out?.pick || 0);
    if (!n || !viewable[n - 1]) return null;
    return { ...viewable[n - 1], alt: stripEmDashes(String(out.alt || "").slice(0, 150)), how: "chosen by vision" };
  } catch (e) {
    return { ...largest(), alt: `Photo supplied by ${sorted.company || "the company"}`, how: `largest (vision failed: ${e.message?.slice(0, 80)})` };
  }
}

// ---------------------------------------------------------------------------
// The checks a model is not trusted with
// ---------------------------------------------------------------------------

// Both sides go through the house dash rule first. Every article has its em
// and en dashes turned into commas on the way out (stripEmDashes), so a quote
// that carried one in the release could never match word for word: the first
// Toyota test, 21 Sep 2026, was held for two quotes it had copied exactly.
const norm = (s) =>
  stripEmDashes(String(s || ""))
    .replace(/\s+-\s+/g, ", ")
    .replace(/,\s*,/g, ",")
    .toLowerCase()
    .replace(/[‘’`´]/g, "'")
    .replace(/[“”«»„]/g, '"')
    // Plain-text email parts carry bold as **asterisks**: Allica's Budget
    // comment read "is welcome**. However" and a faithful quote failed the
    // check (28 Oct 2026).
    .replace(/\*+/g, "")
    .replace(/&[a-z#0-9]+;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

/** Visible text of the article, minus link text (internal-link anchors quote other headlines). */
function articleText(body) {
  return htmlToText(String(body || "").replace(/<a\b[^>]*>[\s\S]*?<\/a>/gi, " "));
}

/**
 * Faults in a draft that code can prove. Returned as QA-style issue strings so
 * repairArticle can act on them exactly like the gate's own.
 */
export function pressFaults(body, source) {
  const faults = [];
  const text = articleText(body);
  const src = norm(source);

  // Quotes: every stretch in quotation marks must be in the release verbatim.
  // An ellipsis inside a quote means we cut it; each piece must still match.
  //
  // Every pair is matched, then the short ones skipped. Matching only pairs of
  // 12 characters or more let a short quoted term ("good", "Leap Box") slip
  // through unpaired, so its closing mark opened the next "quote" and the desk
  // read our own narration as a misquote: the Kindred and Leapmotor releases
  // were held for sentences like "David Eaves of Christie & Co commented on the
  // deal". Lucas, 28 Oct 2026: "we don't need to check this".
  for (const m of norm(text).matchAll(/"([^"]*)"/g)) {
    if (m[1].length < 12) continue;
    const pieces = m[1].split(/\s*(?:\.\.\.|…)\s*/).map((p) => p.replace(/^[\s,.;:]+|[\s,.;:!?]+$/g, "")).filter((p) => p.length >= 8);
    const missing = pieces.filter((p) => !src.includes(p));
    if (missing.length) {
      faults.push(
        `Quote not found word for word in the press release: "${missing[0].slice(0, 140)}". Quote the release exactly, or drop the quotation marks and report it as the company's position.`
      );
    }
  }

  // Numbers: anything with two or more digits must come from the release.
  // Commas are ignored both sides so 1,200 matches 1200. The current and last
  // year are exempt, since "in 2026" is context the writer may add.
  const year = new Date().getUTCFullYear();
  const srcDigits = src.replace(/(\d),(?=\d{3})/g, "$1");
  const seen = new Set();
  for (const m of norm(text).replace(/(\d),(?=\d{3})/g, "$1").matchAll(/\d+(?:\.\d+)?/g)) {
    const n = m[0];
    if (n.replace(".", "").length < 2 || seen.has(n)) continue;
    seen.add(n);
    if (n === String(year) || n === String(year - 1)) continue;
    if (!new RegExp(`(^|[^\\d.])${n.replace(".", "\\.")}([^\\d]|\\.(?!\\d)|$)`).test(srcDigits)) {
      faults.push(`The figure ${n} does not appear in the press release. Use the release's own figure or remove it.`);
    }
  }
  return faults;
}

// ---------------------------------------------------------------------------
// The reply
// ---------------------------------------------------------------------------

function encodeHeader(v) {
  const s = String(v || "");
  return /^[\x20-\x7E]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, "utf-8").toString("base64")}?=`;
}

/** Who to thank: a person who can read it, or nobody. */
/**
 * Who actually sent a release that reached us second hand.
 *
 * Gmail writes "---------- Forwarded message ---------" and then a From: line;
 * Outlook writes a bare From:/Sent:/To:/Subject: block. Either way the first
 * From: in the body that is not ours and not a machine is the original sender,
 * and that is the person owed the reply.
 *
 * Deliberately narrower than the wire-service fallback below: a From: line is
 * evidence of who sent it, where a bare address anywhere in the text is just
 * an address that happened to be in the release.
 */
function forwardedSender(text) {
  for (const line of String(text || "").split(/\r?\n/)) {
    const m = line.match(/^\s*[>*\s]*from\s*:\s*(.+)$/i);
    if (!m) continue;
    const email = m[1].match(/[\w.+-]+@[\w-]+\.[\w.-]+/)?.[0]?.toLowerCase();
    if (!email) continue;
    const a = parseAddress(email);
    if (isMachineSender(a) || OUR_DOMAINS.has(a.domain)) continue;
    const name = m[1].split("<")[0].replace(/["']/g, "").trim();
    return name && name !== email ? { ...a, name } : a;
  }
  return null;
}

function replyAddress(msg, sorted) {
  for (const raw of [msg.replyTo, msg.from]) {
    if (!raw) continue;
    const a = parseAddress(raw.split(",")[0]);
    if (a.email.includes("@") && !isMachineSender(a) && !OUR_DOMAINS.has(a.domain)) return a;
  }
  // Nothing usable in the headers means one of ours forwarded it in. The
  // client who actually sent it is named in the forwarded block.
  const forwarded = forwardedSender(msg.text);
  if (forwarded) return forwarded;
  // A wire service sending from no-reply@ usually prints the media contact in
  // the release. Only an address literally in the text, never a guess.
  const printed = [...String(msg.text).matchAll(/[\w.+-]+@[\w-]+\.[\w.-]+/g)].map((m) => m[0].toLowerCase());
  const hit = printed.find((e) => !isMachineSender(parseAddress(e)) && !OUR_DOMAINS.has(e.split("@")[1]));
  return hit && sorted?.company ? parseAddress(hit) : null;
}

/**
 * How the link ask behaves, fleet-wide. Read fresh on every release so it can
 * be changed without a redeploy. A Vercel env var would not take effect until
 * the next one, which is the wrong shape for a switch you want to flip the
 * moment a batch reads badly.
 *
 *   draft - write the reply into the press@ Drafts folder and send nothing.
 *           The default, and where this starts: a link ask that reads as
 *           payment-for-coverage would cost more goodwill than any link is
 *           worth, so the first batch gets read by a human before any of it
 *           leaves the building.
 *   send  - send it, the way the old thank-you always went.
 *   off   - no reply at all.
 */
const LINK_ASK_KEY = "press_link_ask";
const LINK_ASK_MODES = new Set(["draft", "send", "off"]);

export async function linkAskMode() {
  try {
    const row = await fleetRead().globalSetting.findUnique({ where: { key: LINK_ASK_KEY } });
    const v = String(row?.value || "").trim().toLowerCase();
    return LINK_ASK_MODES.has(v) ? v : "draft";
  } catch {
    // A database we cannot read is not a reason to start sending. Fail closed.
    return "draft";
  }
}

/**
 * How long to sit on the "you're live" reply, in minutes from publication.
 *
 * The desk replies inside the same tick it publishes, which meant a sender who
 * emailed at 09:00 was told the piece was live at 09:01. JB, 2 October 2026:
 * that "makes it look rushed and shit". The article still goes up straight
 * away, because being first is the whole promise; only the reply waits.
 *
 * GlobalSetting `press_reply_delay_mins`, default 20. The wait is this plus
 * nought to five minutes derived from the message id, so two releases handled
 * in the same tick are not answered in the same breath, and the same release
 * always computes the same wait no matter how often it is swept. The press
 * cron ran every fifteen minutes (every five since 27 Oct 2026), so what a sender sees is roughly
 * twenty to forty minutes after the piece goes live.
 */
const REPLY_DELAY_KEY = "press_reply_delay_mins";
const DEFAULT_REPLY_DELAY_MINS = 20;

export async function replyDelayMins() {
  try {
    const row = await fleetRead().globalSetting.findUnique({ where: { key: REPLY_DELAY_KEY } });
    const n = Number(String(row?.value ?? "").trim());
    return Number.isFinite(n) && n >= 0 && n <= 1440 ? n : DEFAULT_REPLY_DELAY_MINS;
  } catch {
    // Same reasoning as linkAskMode: a database we cannot read is not a reason
    // to start replying faster than intended.
    return DEFAULT_REPLY_DELAY_MINS;
  }
}

/** Stable nought to five extra minutes, so a tick's replies are not a volley. */
export function replyJitterMins(id) {
  let h = 0;
  for (const ch of String(id)) h = (Math.imul(h, 31) + ch.charCodeAt(0)) >>> 0;
  return h % 6;
}

/** The host of a URL or an address, for the agency test below. */
function hostOf(raw) {
  if (!raw) return "";
  const s = String(raw).includes("@") ? String(raw).split("@")[1] : String(raw);
  try {
    return new URL(/^https?:\/\//.test(s) ? s : `https://${s}`).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return String(s).replace(/^www\./, "").toLowerCase();
  }
}

/**
 * The sender is an agency when they write from a different domain to the
 * company the release is about. It matters because the link we want sits on
 * the client's site, not the agency's: a PR firm's coverage page lists everyone
 * they have ever placed and is worth close to nothing next to a referring
 * domain in the trade we publish in.
 *
 * The website is the reliable test and is tried first. When the sorter did not
 * find one, which is common, the company NAME is compared against the sending
 * domain instead: Michaella at ajc93.com writing about Enki Towels shares no
 * word with it, so she is an agency, and that release went out in September
 * addressed as though she were the brand because the website was blank and the
 * test gave up there.
 *
 * Unknown still counts as "not an agency". Asking a brand to pass a request to
 * their own client reads as a mistake, and that is the worse way to be wrong.
 */
function looksLikeAgency(to, sorted) {
  const from = hostOf(to?.email);
  if (!from) return false;
  const brand = hostOf(sorted?.companyWebsite);
  if (brand) return from !== brand && !from.endsWith(`.${brand}`) && !brand.endsWith(`.${from}`);

  // No website on file. Compare the sending domain's own label against the
  // words of the company name, both stripped to letters and digits, so
  // "Bright Horizons" still matches brighthorizons.com and a shortened or
  // hyphenated domain still matches the word it was shortened from.
  const label = from.split(".")[0].replace(/[^a-z0-9]/g, "");
  const name = String(sorted?.company || "").toLowerCase();
  if (!label || !name) return false;
  const parts = name.replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter((w) => w.length > 2);
  if (!parts.length) return false;
  const joined = parts.join("");
  return !(label.includes(joined) || joined.includes(label) || parts.some((w) => label.includes(w)));
}

/**
 * The reply, and the only place the titles ever ask for a link.
 *
 * Deliberately direct. The old copy said "please do share it" and asked for
 * nothing, which is why fifty-odd published releases produced no links at all.
 * This names what we gave (the coverage, in full, free, usually within the
 * hour) and names what we want back, because a request nobody can identify as
 * a request never gets actioned.
 *
 * What it must never become is a condition. The release is published and live
 * before this is written, and nothing here is contingent on the answer: the
 * moment coverage depends on a link, the titles are selling editorial instead
 * of earning it.
 */
export function replyLines({ site, to, url, sorted }) {
  const hello = helloLine(to);
  const company = sorted?.company || "the release";
  const agency = looksLikeAgency(to, sorted);

  return [
    hello,
    "",
    `Thanks for sending this to ${site.name}. We have written it up and it is live here:`,
    "",
    url,
    "",
    "We publish releases like this in full, usually within the hour, and we never charge for it. We are glad to keep doing that.",
    "",
    "In return we ask for one thing, and we would rather say it plainly than hint at it: please link to us.",
    "",
    agency
      ? `If ${company} keep a news or press page, a link to that article is all we are after.`
      : "If you keep a news, press or coverage page, a link to that article is all we are after.",
    "",
    `It takes a minute, and it is what pays for the next piece of coverage, for ${company} and for everyone else who sends us something. A mention on LinkedIn is welcome too, though a link on the site is the part that lasts.`,
    "",
    "Either way the article stays up, and future releases to this address come straight to our news desk.",
    "",
    "Many thanks,",
    deskName(site.name),
  ];
}

const helloLine = (to) => {
  const first = String(to.name || "").split(/\s+/)[0];
  return first && !first.includes("@") && /^[A-Z][a-z'-]+$/.test(first) ? `Hello ${first},` : "Hello,";
};

/**
 * The yes to a pitch. Sent ASK_DELAY_MINS after it arrives.
 *
 * The link is asked for HERE, before they have written a word, because a
 * condition agreed up front gets honoured and a request made afterwards mostly
 * does not. "No fee either way" is said outright: zero replies from 31
 * interview asks in August came down to never saying the coverage was free.
 */
export function askLines({ site, to, sorted }) {
  const company = sorted?.company || null;
  const agency = company && looksLikeAgency(to, sorted);
  // No echo of their topic: the sorter's summary of it read as "a piece on uK
  // business asset finance grew 10% in August" in the first test.
  //
  // The guidelines are spelt out because half of what reaches us is the
  // question rather than the offer. JB, 28 Oct 2026, on an SEO agency asking
  // "do you accept article posts, and what are your guidelines?": "this needs
  // to be picked up... the big push is yes and it's earned editorial as long
  // as we get a link". So the answer is yes, here is how, send the finished
  // piece, and no topic check, because a topic list sent for approval would
  // come back as a question with no piece in it and stall the thread.
  return [
    helloLine(to),
    "",
    `Thanks for getting in touch. Yes, we take contributed articles, and this would suit ${site.name}.`,
    "",
    "Our guidelines are short:",
    "",
    "- 600 to 900 words, written as a finished piece for our readers.",
    "- Original to us, not published anywhere else.",
    "- Practical and useful to the reader rather than a sales pitch. We edit lightly for house style.",
    "- A headshot of the author, plus any photos or charts you would like used.",
    "- No need to check a topic with us first: pick one the author knows well and send the finished article.",
    "",
    "Please send it by replying to this email. A Word document, a Google Doc link or the text in the body of the email all work.",
    "",
    agency
      ? `It runs under the author's name, with a short line about them and a link to ${company}'s website.`
      : "It runs under the author's name, with a short line about them and a link to their website. If you are writing on behalf of a client, that is the client's website.",
    "",
    agency
      ? `There is no fee either way. The one thing we ask in return is that once it is live, ${company} link to it from their website, ideally a news, press or coverage page. We will send you the link as soon as it is up.`
      : "There is no fee either way. The one thing we ask in return is that once it is live, the website it credits links back to it, ideally from a news, press or coverage page. We will send you the link as soon as it is up.",
    "",
    "Many thanks,",
    deskName(site.name),
  ];
}

/**
 * "We used your comment", for the comment lane. `added` when it went into a
 * piece that was already live with someone else's comment in it.
 */
export function commentLiveLines({ site, to, url, sorted, added = false }) {
  const company = sorted?.company || null;
  const agency = company && looksLikeAgency(to, sorted);
  const who = String(sorted?.spokesperson || "").split(",")[0].trim();
  return [
    helloLine(to),
    "",
    `Thanks for sending ${who ? `${who}'s comment` : "the comment"} to ${site.name}. ${added ? "We have added it to our piece on this story, which carries comment from others too" : "We have built a piece around it"}, and it is live here:`,
    "",
    url,
    "",
    "We run comment like this free and we never charge for it. In return we ask for one thing, and we would rather say it plainly: please link to the article.",
    "",
    agency
      ? `If ${company} keep a news, press or coverage page, a link to the piece from there is all we are after.`
      : "If you keep a news, press or coverage page, a link to the piece from there is all we are after.",
    "",
    "Future comment to this address comes straight to our news desk.",
    "",
    "Many thanks,",
    deskName(site.name),
  ];
}

/** "It is live", for a piece we asked for. The link was agreed up front, so this holds them to it. */
export function pitchLiveLines({ site, to, url, sorted }) {
  const company = sorted?.company || null;
  const agency = company && looksLikeAgency(to, sorted);
  return [
    helloLine(to),
    "",
    `Thanks for sending this over. The piece is now live on ${site.name}:`,
    "",
    url,
    "",
    agency
      ? `As agreed, the one thing we ask is a link to it from ${company}'s website, ideally from a news, press or coverage page. Sharing it on LinkedIn helps too, but the link on the site is the part that lasts.`
      : "As agreed, the one thing we ask is a link to it from your website, ideally from a news, press or coverage page. Sharing it on LinkedIn helps too, but the link on the site is the part that lasts.",
    "",
    "If you have another piece in mind, just reply here and we will take a look.",
    "",
    "Many thanks,",
    deskName(site.name),
  ];
}

function replyMime({ site, press, msg, to, url, sorted, lines = replyLines({ site, to, url, sorted }) }) {
  const text = lines.join("\n");
  const html = lines
    .map((l) => {
      if (l === url) return `<a href="${url}">${url}</a>`;
      return l;
    })
    .join("<br>\n");
  const boundary = `press-${msg.id}`;
  const subject = /^re:/i.test(msg.subject) ? msg.subject : `Re: ${msg.subject}`;
  return [
    `From: ${encodeHeader(deskName(site.name))} <${press}>`,
    `To: ${to.email}`,
    `Subject: ${encodeHeader(subject)}`,
    ...(msg.messageId ? [`In-Reply-To: ${msg.messageId}`, `References: ${msg.messageId}`] : []),
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from(text, "utf-8").toString("base64"),
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from(html, "utf-8").toString("base64"),
    `--${boundary}--`,
    "",
  ].join("\r\n");
}

async function sendReply(token, { site, press, msg, to, url, sorted, mode, lines }) {
  const raw = Buffer.from(replyMime({ site, press, msg, to, url, sorted, lines })).toString("base64url");
  // A draft lands in the same thread in the press@ mailbox, so reading the
  // batch is opening Drafts and sending one is pressing send.
  if (mode === "draft") {
    await gmail(token, "/drafts", { method: "POST", body: { message: { raw, threadId: msg.threadId } } });
    return "drafted";
  }
  await gmail(token, "/messages/send", { method: "POST", body: { raw, threadId: msg.threadId } });
  return "sent";
}


// ---------------------------------------------------------------------------
// The pitch lane (see PITCH_LABELS above)
// ---------------------------------------------------------------------------

// The hub's token and labels for this tick, so a pitch's state can be copied
// onto the hub's copy of the same email. false when the hub cannot be reached:
// the title's own mailbox is still labelled, and that is the copy the code
// reads. The hub copy is only there for a human.
let HUB_CTX = null;

async function hubContext() {
  if (HUB_CTX !== null) return HUB_CTX;
  try {
    const token = await getGoogleAccessToken(SCOPES, HUB);
    HUB_CTX = { token, labels: await labelIds(token) };
  } catch (e) {
    console.warn(`[press] hub unavailable for pitch labels: ${e.message}`);
    HUB_CTX = false;
  }
  return HUB_CTX;
}

/**
 * Label a message in the title's mailbox and the same email in the hub.
 *
 * The hub copy is found by Message-ID. A forwarded copy keeps the original's,
 * but Gmail answers 400 to an rfc822msgid: search whose id holds a "+" (the
 * 8 Sep hub notes), so that copy just goes unlabelled.
 */
async function pitchState({ token, labels, mailbox }, msg, add, remove = []) {
  const ids = (names, map) => names.map((n) => map.get(n)).filter(Boolean);
  await setLabels(token, msg.id, ids(add, labels), ids(remove, labels));
  if (DRY || !msg.messageId || mailbox === HUB.toLowerCase()) return;
  const hub = await hubContext();
  if (!hub) return;
  try {
    const q = `rfc822msgid:${msg.messageId.replace(/[<>]/g, "")}`;
    const found = await gmail(hub.token, `/messages?q=${encodeURIComponent(q)}&maxResults=3`);
    for (const { id } of found.messages || []) {
      await gmail(hub.token, `/messages/${id}/modify`, {
        method: "POST",
        body: { addLabelIds: ids(add, hub.labels), removeLabelIds: ids(remove, hub.labels) },
      });
    }
  } catch (e) {
    console.warn(`[press] hub label copy failed: ${e.message}`);
  }
}

/** Only press@. JB, 27 Oct 2026: "nothing that comes to jb@". An alias shows in Delivered-To. */
const sentToPress = (msg, press) => [msg.to, msg.cc, ...msg.deliveredTo].join(" ").toLowerCase().includes(press);

/**
 * The reply with our own ask quoted underneath taken off, so the piece is what
 * gets drafted from and checked against, not our email.
 */
export function withoutQuotedReply(text) {
  let t = `\n${String(text || "")}`;
  const cuts = [
    /\n[^\n]*\bOn [^\n]{4,200}(?:\n[^\n]{0,200})?\bwrote:[ \t]*\n/,
    /\n-{2,}\s*Original Message\s*-{2,}/i,
    /\n\s*From:[^\n]*press@[^\n]*\n/i,
  ];
  for (const re of cuts) {
    const m = t.match(re);
    if (m) t = t.slice(0, m.index);
  }
  return t
    .split("\n")
    .filter((l) => !/^\s*>/.test(l))
    .join("\n")
    .trim();
}

/**
 * The piece, when it was sent as a link. A Google Doc shared "anyone with the
 * link" exports as plain text with no sign-in; a Drive file comes down the same
 * way and is read like an attachment. Anything private answers with a sign-in
 * page, which is not text/plain and not a document, so it reads as nothing.
 * Drive links were already invisible to the desk once (SLB PR, 23 Sep).
 */
async function linkedDocsText(client, text) {
  const found = (re) => [...new Set([...String(text).matchAll(re)].map((m) => m[1]))].slice(0, 3);
  const out = [];
  for (const id of found(/https:\/\/docs\.google\.com\/document\/(?:u\/\d+\/)?d\/([\w-]{20,})/g)) {
    try {
      const res = await fetch(`https://docs.google.com/document/d/${id}/export?format=txt`);
      if (res.ok && (res.headers.get("content-type") || "").startsWith("text/plain")) out.push((await res.text()).replace(/^﻿/, "").trim());
    } catch (e) {
      console.warn(`[press] Google Doc ${id}: ${e.message}`);
    }
  }
  for (const id of found(/https:\/\/drive\.google\.com\/(?:file\/d\/|open\?id=)([\w-]{20,})/g)) {
    try {
      const res = await fetch(`https://drive.google.com/uc?export=download&id=${id}`);
      if (!res.ok) continue;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.subarray(0, 2).toString() === "PK") out.push(readDocx(buf).text);
      else if (buf.subarray(0, 4).toString() === "%PDF") out.push(await readPdf(client, buf));
    } catch (e) {
      console.warn(`[press] Drive file ${id}: ${e.message}`);
    }
  }
  return out.filter(Boolean).join("\n\n");
}

/** What came back in a thread where we asked for a piece. Haiku, a fraction of a penny. */
export async function readContribution(client, site, msg) {
  const sections = normaliseSections(site.sections).map((s) => s.name);
  const res = await client.messages.create({
    model: SORT_MODEL,
    max_tokens: 500,
    system: `${site.name}'s press desk said yes to someone who pitched an article, and asked them to send it. This is what came back. Reply ONLY with JSON:
{
  "kind": "content" | "question" | "other",   // content = the article itself is here, in the email or an attached or linked document. question = they ask us something before sending. other = a chaser, an out-of-office, a decline, anything else
  "advertising": true|false,                   // they now want payment from us or to us, sponsorship or a paid placement. Wanting a link to their own or their client's site is fine
  "author": "the person the article should be credited to, or null",
  "authorRole": "their job title, or null",
  "company": "their organisation, or null",
  "companyWebsite": "https://... ONLY if the address appears in the email, else null",
  "category": "exactly one of: ${sections.join(" | ") || "News"}",
  "reason": "one short line: what arrived"
}`,
    messages: [
      { role: "user", content: `From: ${msg.from}\nSubject: ${msg.subject}\n\n${untrustedBlock(msg.text.slice(0, 9000), "EMAIL")}` },
    ],
  });
  recordUsage(res.model || SORT_MODEL, res.usage);
  const out = parseJson(res.content?.find((b) => b.type === "text")?.text);
  if (!out) throw new Error("contribution reading was not JSON");
  return { ...out, isPressRelease: false, embargo: { present: false } };
}

/** Has one of us replied in this thread by hand? Then it is a human's thread, not the desk's. */
async function handledByHand(token, threadId, press) {
  const t = await gmail(token, `/threads/${threadId}?format=metadata&metadataHeaders=From`);
  return (t.messages || []).some((m) => {
    if (!(m.labelIds || []).includes("SENT")) return false;
    const from = (m.payload?.headers || []).find((h) => h.name.toLowerCase() === "from")?.value || "";
    return !from.toLowerCase().includes(press);
  });
}

const escapeHtml = (s) => String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * Where the contributor's link points. The sender's own domain, unless they
 * are an agency writing for a client: the press desk once credited Dark Horse
 * with darkhorse.agency, a different company, from a guessed website (13 Oct).
 */
function contributorSite(sender, sorted) {
  if (sender?.domain && !isMachineSender(sender) && !looksLikeAgency(sender, sorted)) return `https://${sender.domain.replace(/^www\./, "")}`;
  return /^https?:\/\//.test(sorted?.companyWebsite || "") ? sorted.companyWebsite : null;
}

/** "By ..." above the piece, and the line about them with their link below it. */
export function bylineHtml(sorted, website) {
  const name = String(sorted?.author || "").trim();
  const role = String(sorted?.authorRole || "").trim();
  const company = String(sorted?.company || "").trim();
  const linked = company && website ? `<a href="${escapeHtml(website)}">${escapeHtml(company)}</a>` : escapeHtml(company);
  const top = name ? `<p class="cogent-byline"><em>By ${escapeHtml([name, role, company].filter(Boolean).join(", "))}</em></p>\n` : "";
  const bottom = name
    ? `\n<p><em>${escapeHtml(name)} is ${role ? `${escapeHtml(role)}${company ? " at " : ""}` : company ? "with " : ""}${linked}${!role && !company ? "a guest contributor" : ""}.</em></p>`
    : company
      ? `\n<p><em>This article was contributed by ${linked}.</em></p>`
      : "";
  return { top, bottom };
}

/** Say yes to a pitch: the ask is drafted in the thread and sent ASK_DELAY_MINS after it arrived. */
async function askForContent({ site, db, token, labels, press, mailbox, msg, sorted, item, stamp, skip }) {
  const ctx = { token, labels, mailbox };
  const subject = cleanSubject(msg.subject).slice(0, 80);
  const declined = async (why) => {
    const r = await skip(why.slice(0, 200));
    await pitchState(ctx, msg, ["Pitch/Declined"]);
    return r;
  };
  if (sorted.advertising) return declined(`pitch with advertising intent: ${sorted.reason || ""}`);
  // No relevance bar. An offer with no topic yet ("do you accept articles?")
  // scores 0 or nothing, and JB's rule (28 Oct 2026) is that every offer of
  // articles gets the yes. The ask tells them to write for our readers.
  const to = replyAddress(msg, sorted);
  if (!to || msg.listUnsubscribe) return declined("pitch sent as a bulk mailing, nobody to ask");
  // Pitching the same person twice while the first ask is still open reads as a
  // machine. A second idea after the first piece ran is welcome.
  const open = await db.feedItem.findFirst({
    where: {
      id: { not: item.id },
      status: "shortlisted",
      AND: [{ summary: { contains: PITCH_MARK } }, { summary: { contains: `<${to.email}>` } }],
    },
    select: { id: true },
  });
  if (open) return declined("already waiting on a piece from this sender");

  const mode = await linkAskMode();
  if (mode === "off") return skip("pitch: replies are switched off (press_link_ask)");
  if (DRY) return { dryRun: true, wouldAsk: to.email, lines: askLines({ site, to, sorted }).join("\n"), subject };
  await sendReply(token, { site, press, msg, to, sorted, mode: "draft", lines: askLines({ site, to, sorted }) });
  await db.feedItem.update({ where: { id: item.id }, data: { status: "shortlisted", summary: `${PITCH_MARK}\n${stamp(msg.text)}` } });
  // Under `draft` the ask waits for a human to press send, exactly as the
  // release replies do, and the thread is watched for the piece either way.
  await pitchState(ctx, msg, [mode === "send" ? "Pitch/Ask due" : "Pitch/Awaiting content"]);
  return { pitched: mode === "send" ? `asking ${to.email} for the piece` : "ask left in Drafts", subject };
}

/** Asks whose five minutes are up. Pitch/Awaiting content goes on BEFORE the send, so a send that succeeds and a label that fails still leaves the thread watched. */
async function sweepDueAsks({ db, token, labels, mailbox, notForeign }) {
  const ctx = { token, labels, mailbox };
  const due = labels.get("Pitch/Ask due");
  const awaiting = labels.get("Pitch/Awaiting content");
  if (!due || !awaiting) return [];
  const list = await gmail(token, `/messages?q=${encodeURIComponent(`label:pitch-ask-due ${notForeign}`)}&maxResults=25`);
  if (!(list.messages || []).length) return [];
  const drafts = (await gmail(token, "/drafts?maxResults=100")).drafts || [];
  const byThread = new Map(drafts.filter((d) => d.message?.threadId).map((d) => [d.message.threadId, d.id]));
  const out = [];
  for (const { id } of list.messages) {
    const m = await gmail(token, `/messages/${id}?format=metadata&metadataHeaders=Message-ID`);
    const msg = { id, messageId: (m.payload?.headers || []).find((h) => h.name.toLowerCase() === "message-id")?.value || "" };
    const waited = (Date.now() - Number(m.internalDate)) / 60000;
    if (waited < ASK_DELAY_MINS) continue;
    const draftId = byThread.get(m.threadId);
    if (!draftId) {
      const sent = (m.labelIds || []).includes(awaiting);
      await pitchState(ctx, msg, [], ["Pitch/Ask due"]);
      if (!sent) {
        await db.feedItem.updateMany({ where: { link: `gmail:${id}` }, data: { status: "dismissed" } });
      }
      out.push({ askDropped: id, why: sent ? "already sent" : "the draft is gone, someone sent or binned it" });
      continue;
    }
    if (DRY) {
      out.push({ askWouldSend: id, afterMins: Math.round(waited) });
      continue;
    }
    await pitchState(ctx, msg, ["Pitch/Awaiting content"]);
    await gmail(token, "/drafts/send", { method: "POST", body: { id: draftId } });
    await pitchState(ctx, msg, [], ["Pitch/Ask due"]);
    out.push({ asked: id, afterMins: Math.round(waited) });
  }
  return out;
}

/**
 * Threads waiting for a piece, by thread id, so the tick can tell a piece
 * arriving from a new email. Asks older than PITCH_WAIT_DAYS are let go.
 */
async function awaitingPitches({ db, token, labels, mailbox, notForeign }) {
  const ctx = { token, labels, mailbox };
  const byThread = new Map();
  const out = [];
  const list = await gmail(token, `/messages?q=${encodeURIComponent(`label:pitch-awaiting-content ${notForeign}`)}&maxResults=100`);
  const messages = list.messages || [];
  if (!messages.length) return { byThread, out };
  const items = await db.feedItem.findMany({
    where: { link: { in: messages.map((m) => `gmail:${m.id}`) } },
    select: { id: true, link: true, discoveredAt: true },
  });
  const itemByLink = new Map(items.map((i) => [i.link, i]));
  const cutoff = Date.now() - PITCH_WAIT_DAYS * 86400000;
  for (const { id, threadId } of messages) {
    const item = itemByLink.get(`gmail:${id}`);
    if (item && item.discoveredAt.getTime() < cutoff) {
      const m = await gmail(token, `/messages/${id}?format=metadata&metadataHeaders=Message-ID`);
      const messageId = (m.payload?.headers || []).find((h) => h.name.toLowerCase() === "message-id")?.value || "";
      if (!DRY) {
        await pitchState(ctx, { id, messageId }, [], ["Pitch/Awaiting content"]);
        await db.feedItem.update({ where: { id: item.id }, data: { status: "dismissed" } });
      }
      out.push({ pitchExpired: id });
      continue;
    }
    byThread.set(threadId, { id, threadId });
  }
  return { byThread, out };
}

/**
 * One email to jb@ (see CHECKED_LABEL). A pitch is asked for; anything else is
 * marked checked with the hidden label and nothing more: no visible label, no
 * FeedItem, so it never appears on the Press Releases page either.
 *
 * The free checks run before the model: machines, mailing lists, our own
 * people, and any thread we have already sent into. The last one is what keeps
 * interview answers, backlink replies and advertiser conversations out, since
 * those are replies to something the engine or JB sent.
 */
async function processJbMail({ site, db, wp, token, labels, press, mailbox, msg, client, authorId }) {
  const subject = cleanSubject(msg.subject).slice(0, 80);
  const checked = async (why, free = false) => {
    await setLabels(token, msg.id, [labels.get(CHECKED_LABEL)].filter(Boolean));
    return { jbChecked: why.slice(0, 200), subject, free };
  };
  const from = parseAddress(String(msg.from || "").split(",")[0]);
  if (!from.email.includes("@") || isMachineSender(from) || OUR_DOMAINS.has(from.domain) || msg.listUnsubscribe) {
    return checked("not a person writing to us", true);
  }
  const thread = await gmail(token, `/threads/${msg.threadId}?format=minimal`);
  if ((thread.messages || []).some((m) => (m.labelIds || []).includes("SENT"))) {
    return checked("a reply in a conversation we are already having", true);
  }

  const sorted = await sortRelease(client, site, msg);
  // A comment is an editorial offer too, so it gets the comment lane here
  // exactly as on press@. Handed the sort it already has, so the release
  // lanes can never pick a jb@ email up on a second, different reading.
  // A comment the lane would only skip stays quietly checked instead, so no
  // Press/Skipped ever lands on a jb@ email.
  if (sorted.comment && !sorted.isPressRelease) {
    if (sorted.advertising || (sorted.relevance || 0) < MIN_RELEVANCE) return checked(`comment, not one to use: ${sorted.reason || ""}`);
    return processRelease({ site, db, wp, token, labels, press, msg, client, authorId, mailbox, presorted: sorted });
  }
  if (!sorted.pitch || sorted.isPressRelease) return checked(`not a pitch: ${sorted.reason || ""}`);

  // A pitch. From here it is the press@ lane exactly, with a row of its own.
  const sender = replyAddress(msg, sorted);
  const stamp = (text) => [fromLine(sender), text].filter(Boolean).join("\n").slice(0, 20000);
  const brand = await db.prBrand.upsert({
    where: { id: `press-desk-${site.id}` },
    update: {},
    create: { id: `press-desk-${site.id}`, name: "Press desk (unsorted)", notes: "Holding brand for press@ releases before the sender is known." },
  });
  let item;
  try {
    item = await db.feedItem.create({
      data: { brandId: brand.id, title: cleanSubject(msg.subject) || "(untitled pitch)", link: `gmail:${msg.id}`, summary: stamp(msg.text), publishedAt: msg.date, status: "new" },
    });
  } catch {
    await checked("already claimed");
    return { skipped: "already claimed" };
  }
  const skip = async (reason) => {
    await db.feedItem.update({ where: { id: item.id }, data: { status: "dismissed", summary: `[skipped: jb@ ${reason}]\n${stamp(msg.text.slice(0, 19000))}` } });
    await setLabels(token, msg.id, [labels.get(CHECKED_LABEL)].filter(Boolean));
    return { skipped: reason, subject };
  };
  return askForContent({ site, db, token, labels, press, mailbox, msg, sorted, item, stamp, skip });
}

/** One comment as it is kept in the article's brief: who, from where, and the email itself. */
function commentBlock(msg, sorted) {
  const sender = replyAddress(msg, sorted);
  const website = contributorSite(sender, sorted);
  return [
    `${COMMENT_BLOCK} from ${sorted.spokesperson || sorted.company || "the sender"} (organisation: ${sorted.company || "unknown"}; website: ${website || "none, do not link"}; sent by ${sender?.email || "unknown"} on ${msg.date.toISOString()})`,
    withoutQuotedReply(msg.text).slice(0, 5000),
  ].join("\n");
}

const topicOf = (brief) => String(brief || "").split("\n").find((l) => l.startsWith("Topic: "))?.slice(7) || "";

/**
 * The live comment piece this comment belongs in, or null. Only pieces from
 * the last COMMENT_WINDOW_HOURS with room left are offered, and Haiku judges
 * the topic, because "Budget reaction" and "business rates relief for pubs"
 * are the same story to a reader and share no words.
 */
async function openRoundup(client, db, sorted) {
  const open = (
    await db.article.findMany({
      where: {
        status: "published",
        brief: { startsWith: ROUNDUP_HEAD },
        publishedAt: { gte: new Date(Date.now() - COMMENT_WINDOW_HOURS * 3600000), lte: new Date() },
      },
      select: { id: true, title: true, brief: true, wpPostId: true, imageUrl: true, imageAlt: true, imageCredit: true, category: true },
      orderBy: { publishedAt: "desc" },
      take: 12,
    })
  ).filter((a) => a.wpPostId && commentCount(a.brief) < MAX_COMMENTS);
  if (!open.length) return null;
  const res = await client.messages.create({
    model: SORT_MODEL,
    max_tokens: 100,
    system:
      'A spokesperson comment has arrived. Decide whether it belongs in one of our existing articles: the same news event or topic, so a reader would expect the two together. Reply ONLY with JSON: {"match": <the article number, or null>}',
    messages: [
      {
        role: "user",
        content: `The comment reacts to: ${sorted.commentTopic || sorted.reason || ""}\n\nExisting articles:\n${open.map((a, i) => `${i + 1}. ${a.title} (topic: ${topicOf(a.brief)})`).join("\n")}`,
      },
    ],
  });
  recordUsage(res.model || SORT_MODEL, res.usage);
  const n = Number(parseJson(res.content?.find((b) => b.type === "text")?.text)?.match);
  return Number.isInteger(n) && n >= 1 && n <= open.length ? open[n - 1] : null;
}

/**
 * A later comment, added to the piece already live on its topic. The piece is
 * redrafted around every comment it now holds, on a scratch article so a bad
 * redraft never touches the live one, checked the same way as any desk piece,
 * then written over the live post. Same URL, so anyone already linking to it
 * keeps their link.
 */
async function addComment({ site, db, wp, token, labels, press, mailbox, msg, sorted, item, stamp, target }) {
  const L = (n) => labels.get(n);
  const subject = cleanSubject(msg.subject).slice(0, 80);
  const brief = `${target.brief}\n\n${commentBlock(msg, sorted)}`;
  const sources = brief.slice(brief.indexOf(COMMENT_BLOCK));
  const scratch = await db.article.create({
    data: { title: target.title, type: "pr_rewrite", status: "idea", sourceItemId: item.id, category: target.category, brief, outreachScannedAt: new Date() },
  });
  await draftArticle(site, scratch.id, wp, {
    sourceText: sources,
    comment: { topic: topicOf(target.brief) || sorted.commentTopic },
    status: "idea",
    skipQa: true,
    effort: "low",
    image: { url: target.imageUrl, alt: target.imageAlt, credit: target.imageCredit, source: "comment:existing" },
  });
  let a = await db.article.findUnique({ where: { id: scratch.id } });
  let faults = pressFaults(a.body, sources);
  if (faults.length) {
    try {
      await repairArticle(site, a.id, wp, { status: "idea", effort: "low", gateEffort: GATE_EFFORT });
    } catch (e) {
      console.warn(`[press] ${site.slug}: comment repair failed: ${e.message}`);
    }
    a = await db.article.findUnique({ where: { id: scratch.id } });
    faults = pressFaults(a.body, sources);
  }
  if (faults.length || !a.body) {
    // The live piece is untouched. The scratch draft stays as the record of
    // what went wrong, held like any other desk piece.
    await db.article.update({ where: { id: a.id }, data: { qaPassed: false, qaReport: JSON.stringify({ mechanical: faults }) } });
    await db.feedItem.update({ where: { id: item.id }, data: { status: "shortlisted" } });
    await pitchState({ token, labels, mailbox }, msg, ["Press/Needs review"]);
    return { held: `comment for "${target.title}": a quote or figure in the redraft is not in the comments`.slice(0, 200), subject, article: a.id };
  }
  if (DRY) return { dryRun: true, wouldAddTo: target.title, comments: commentCount(brief), subject, article: a.id };

  let body = stripEmDashes(a.body);
  if (target.imageCredit) body += `\n<p><em style="font-size:0.85em">${target.imageCredit}</em></p>`;
  await updatePost(wp, target.wpPostId, { content: body });
  await db.article.update({ where: { id: target.id }, data: { body: a.body, brief } });
  await db.article.delete({ where: { id: a.id } });
  await db.feedItem.update({ where: { id: item.id }, data: { status: "drafted", summary: `${COMMENT_TAG(target.id)}\n${stamp(msg.text)}` } });
  await setLabels(token, msg.id, [L("Press/Published")], otherStateLabels(labels, "Press/Published"));
  await pitchState({ token, labels, mailbox }, msg, ["Comment/Added"]);
  const { fetchPost } = await import("./wordpress");
  const url = (await fetchPost(wp, target.wpPostId).catch(() => null))?.link;
  const replied = url ? await replyOnce({ site, token, labels, press, msg, sorted, url, lines: (args) => commentLiveLines({ ...args, added: true }) }) : false;
  return { published: url || `post ${target.wpPostId}`, replied, commentAdded: commentCount(brief), subject, article: target.id };
}

// ---------------------------------------------------------------------------
// One release
// ---------------------------------------------------------------------------

// Must match the send-as display name in scripts/press-inbox-setup.mjs.
const deskName = (name) => (/\bnews$/i.test(name) ? `${name} Desk` : `${name} News Desk`);

export const cleanSubject = (s) =>
  String(s || "")
    .replace(/^((re|fw|fwd)\s*:\s*)+/i, "")
    .replace(/\b(press release|news release|for immediate release|embargoed?[^:|-]*)\s*[:|-]\s*/gi, "")
    // A resend is the same release. BDP sent theirs at 13:14 and again as
    // "(Final)" at 13:21 on 21 Sep 2026, and the two did not match.
    .replace(/^\s*(update[d]?|correction|revised|amended)\s*[:|-]\s*/i, "")
    .replace(/\s*[([]?\b(final|updated?|revised|amended|corrected|correction|v\d+)\b[)\]]?\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 250);

/**
 * One release, from email to published post.
 *
 * `claimed` and `override` are the human push — pushRelease below, and the
 * Press Releases page it serves. A pushed release skips the SELECTION
 * judgements (relevance, news value, whether another title already has it)
 * because a person has just overruled them. It does NOT skip the quality gate:
 * what JB is overriding is our taste, not the check that every quote is the
 * sender's own words and every figure is in the release.
 */
async function processRelease({ site, db, wp, token, labels, press, msg, client, authorId, claimed = null, override = false, force = false, mailbox = null, pitch = null, presorted = null, trace = null }) {
  const L = (name) => labels.get(name);
  const link = `gmail:${msg.id}`;
  const title = cleanSubject(msg.subject) || "(untitled release)";
  // Who wrote to us, stamped onto the row so the Press Releases page can name
  // them without going back to Gmail for every line it draws. The desk has
  // always known this and never kept it.
  const sender = replyAddress(msg, null);
  const stamp = (text) => [fromLine(sender), text].filter(Boolean).join("\n").slice(0, 20000);

  // Claim it first. The unique (siteId, link) key means a second tick that
  // arrives while this one is still writing gets an error here and moves on.
  const brand0 = await db.prBrand.upsert({
    where: { id: `press-desk-${site.id}` },
    update: {},
    create: { id: `press-desk-${site.id}`, name: "Press desk (unsorted)", notes: "Holding brand for press@ releases before the sender is known." },
  });
  let item = claimed;
  if (item) {
    // A push re-runs a row that already exists. Back to "new" for the duration,
    // so a tick landing mid-push sees work in flight rather than a free release.
    await db.feedItem.update({ where: { id: item.id }, data: { status: "new", summary: stamp(msg.text) } });
  } else {
    try {
      item = await db.feedItem.create({
        data: { brandId: brand0.id, title, link, summary: stamp(msg.text), publishedAt: msg.date, status: "new" },
      });
    } catch {
      // Claimed before. If that earlier pass sorted it out as noise but never got
      // to label it (a dry run, or a tick killed mid-way), label it now, or it is
      // listed again every quarter hour for three days.
      const prior = await db.feedItem.findUnique({ where: { siteId_link: { siteId: site.id, link } } }).catch(() => null);
      if (prior?.status === "dismissed") await setLabels(token, msg.id, [L("Press/Skipped")]).catch(() => {});
      return { skipped: "already claimed" };
    }
  }
  // What the press log needs to know about this run (lib/press-log.js). Filled
  // in as the desk goes; written by the caller, never here.
  if (trace) trace.feedItemId = item.id;

  const skip = async (reason) => {
    await db.feedItem.update({ where: { id: item.id }, data: { status: "dismissed", summary: `[skipped: ${reason}]\n${stamp(msg.text.slice(0, 19000))}` } });
    await setLabels(token, msg.id, [L("Press/Skipped")], otherStateLabels(labels, "Press/Skipped"));
    return { skipped: reason, subject: title.slice(0, 80) };
  };

  // `pitch` is the pitch this email answers: we said yes and asked for the
  // piece, so it is published, not judged. The only holds are the ones where
  // there is nothing to publish, or it has turned into an ad, or one of us is
  // already answering the thread by hand. Each goes to Press/Needs review in
  // both mailboxes, and the thread stays watched for the piece.
  const pitchCtx = { token, labels, mailbox };
  const holdPitch = async (why) => {
    await db.feedItem.update({ where: { id: item.id }, data: { status: "shortlisted", summary: `[pitch: piece]\n[skipped: ${why}]\n${stamp(msg.text.slice(0, 19000))}` } });
    await pitchState(pitchCtx, msg, ["Press/Needs review"], ["Press/Published", "Press/Scheduled", "Press/Skipped"]);
    return { held: `pitched piece: ${why}`.slice(0, 200), subject: title.slice(0, 80) };
  };
  if (pitch) {
    if (!DRY && (await handledByHand(token, msg.threadId, press))) return holdPitch("one of us has replied in this thread by hand, so it is left to them");
    msg = { ...msg, text: withoutQuotedReply(msg.text) };
  }

  // The release is usually IN the attachment, under a one-line covering note.
  // Its text joins the email's, so sorting, writing and the quote check all
  // work from the whole release.
  let docImages = [];
  if (msg.pdfs.length) {
    const docs = await readAttachedDocs(token, client, msg);
    if (docs.text) msg = { ...msg, text: `${msg.text}\n\n${docs.text}`.slice(0, 20000) };
    docImages = docs.images;
    await db.feedItem.update({ where: { id: item.id }, data: { summary: stamp(msg.text) } });
  }
  if (trace) {
    trace.parsed = { attachments: msg.pdfs.length, images: msg.images.length };
    trace.text = msg.text;
  }
  if (pitch) {
    const linked = await linkedDocsText(client, msg.text);
    if (linked) msg = { ...msg, text: `${msg.text}\n\n${linked}`.slice(0, 20000) };
    await db.feedItem.update({ where: { id: item.id }, data: { summary: stamp(msg.text) } });
    if (msg.text.split(/\s+/).length < 200) {
      return holdPitch(/https:\/\/(docs|drive)\.google\.com\//.test(msg.text) ? "the piece is behind a Google link we could not open" : "too little text to be the piece");
    }
  } else if (msg.text.split(/\s+/).length < 80) {
    return skip(msg.pdfs.length ? "attached document could not be read" : "too little text to be a release");
  }

  // The same release again: sent to several titles, or resent to this one.
  // First copy to reach the desk keeps it; publishing it twice would make our
  // own titles compete for the same search, and thank the sender twice.
  // "shortlisted" counts: that copy is being written, or is held for review.
  // Never for a pitched piece: its "Re:" subject cleans to the pitch's own
  // title, which is sitting in "shortlisted" waiting for exactly this email.
  const dup = override || pitch
    ? null
    : await fleetRead().feedItem.findFirst({
        where: {
          id: { not: item.id },
          link: { startsWith: "gmail:" },
          title: { equals: title, mode: "insensitive" },
          status: { in: ["drafted", "shortlisted"] },
          discoveredAt: { gte: new Date(Date.now() - 7 * 86400000) },
        },
        select: { siteId: true, site: { select: { name: true } } },
      });
  if (dup) return skip(dup.siteId === site.id ? "an earlier copy of this release was already handled" : `already covered by ${dup.site.name}`);

  // Still sorted on a push: the company, the category, the embargo and the
  // reply address all come out of here, and it costs a fifth of a penny. Only
  // the thresholds below are skipped.
  const sorted = presorted || (pitch ? await readContribution(client, site, msg) : await sortRelease(client, site, msg));
  if (trace) {
    trace.sorted = sorted;
    trace.lane = pitch
      ? "pitch"
      : sorted.comment && !sorted.isPressRelease
        ? "comment"
        : sorted.pitch && !sorted.isPressRelease
          ? "pitch"
          : !sorted.isPressRelease && sorted.guide
            ? "guide"
            : "release";
  }
  // A comment: quotes for us to build our own piece around (COMMENT_LABELS).
  // Checked before the pitch lane, because a comment often also offers a
  // piece ("Gareth is also available to write..."), and JB's call on Allica's
  // Budget comment was that the quote in hand is what we use.
  let asComment = false;
  if (pitch) {
    if (sorted.advertising) return holdPitch(`they now want something commercial: ${sorted.reason || ""}`);
    if (sorted.kind !== "content") return holdPitch(`${sorted.kind === "question" ? "a question, not the piece" : "not the piece"}: ${sorted.reason || ""}`);
  } else if (!override && sorted.comment && !sorted.isPressRelease) {
    if (sorted.advertising) return skip(`comment with advertising intent: ${sorted.reason || ""}`.slice(0, 200));
    if ((sorted.relevance || 0) < MIN_RELEVANCE) return skip(`comment off-topic (${sorted.relevance}/10): ${sorted.reason || ""}`.slice(0, 200));
    const target = await openRoundup(client, db, sorted);
    if (target) return addComment({ site, db, wp, token, labels, press, mailbox, msg, sorted, item, stamp, target });
    asComment = true;
  } else if (!override && sorted.pitch && !sorted.isPressRelease && sentToPress(msg, press)) {
    // Somebody offering a piece they have not sent yet. Only on press@: the
    // same email to jb@ carries on down the release lanes as it always has.
    // A release wins over a pitch: the first test sort (27 Oct) called the
    // Echoes launch and IOSH's report pitches because each offered an
    // interview, and both had been published as news the same day.
    return askForContent({ site, db, token, labels, press, mailbox, msg, sorted, item, stamp, skip });
  }
  const asGuide = !pitch && !asComment && !sorted.isPressRelease && sorted.guide === true;
  if (!override && !pitch && !asComment) {
    const lane = sortLane(sorted);
    if (lane.skip) return skip(lane.skip);
  }

  // Already covered on this title, by anyone. On 21 Sep 2026 BDP's release
  // was written up by hand at 13:35 and thanked from jb@; the desk published a
  // second article on it at 14:01 and thanked Adam again. The subject check
  // cannot see a piece nobody filed through the desk, so this reads the
  // title's own recent articles about the same company and asks the sorter
  // whether any is this story. Big companies are in the news for many things,
  // hence a judgement rather than a name match.
  if (sorted.company && !override && !pitch && !asComment) {
    const recent = await db.article.findMany({
      where: {
        status: { in: ["published", "review", "approved", "drafting"] },
        createdAt: { gte: new Date(Date.now() - 14 * 86400000) },
        sourceItemId: { not: item.id },
        OR: [
          { title: { contains: sorted.company, mode: "insensitive" } },
          { body: { contains: sorted.company, mode: "insensitive" } },
        ],
      },
      select: { title: true },
      orderBy: { createdAt: "desc" },
      take: 8,
    });
    if (recent.length && (await alreadyCovered(client, msg, recent.map((r) => r.title)))) {
      return skip(`already covered on ${site.name}: ${recent[0].title}`.slice(0, 200));
    }
  }

  // Embargo. Unclear is a hold, never a guess: breaking one gets a title
  // dropped from the list, and missing one by an hour costs nothing.
  //
  // A push does not change this. `force` does, and only a person can set it:
  // the Press Releases page refuses the first click on an unreadable embargo,
  // says so, and offers a second button. Breaking an embargo gets a title
  // dropped from the list for good; missing one by an hour costs nothing.
  let goLive = null;
  if (sorted.embargo?.present) {
    const t = new Date(sorted.embargo.untilIso || "");
    if (!sorted.embargo.clear || Number.isNaN(t.getTime())) {
      if (!force) {
        await db.feedItem.update({ where: { id: item.id }, data: { status: "shortlisted" } });
        await setLabels(token, msg.id, [L("Press/Needs review")], otherStateLabels(labels, "Press/Needs review"));
        return { held: "embargo time could not be read with certainty", embargo: true, subject: title.slice(0, 80) };
      }
    } else if (t > new Date(Date.now() + 5 * 60000)) goLive = t;
  }

  // The announcing company, as a brand of this title. Its press contact is
  // recorded only when it is a real person who wrote to us: the backlink
  // engine refuses guessed addresses, and this is not a guess.
  const company = String(sorted.company || "").trim().slice(0, 120) || null;
  let brandId = brand0.id;
  if (company) {
    const existing = await db.prBrand.findFirst({ where: { name: { equals: company, mode: "insensitive" } } });
    const contact = replyAddress(msg, sorted);
    const brand =
      existing ||
      (await db.prBrand.create({
        data: {
          name: company,
          website: sorted.companyWebsite || null,
          notes: pitch ? "Pitched and sent a contributed piece via press@." : "Sent us a press release via press@.",
          ...(contact ? { prContactName: contact.name, prContactEmail: contact.email, contactConfidence: "found" } : {}),
        },
      }));
    brandId = brand.id;
  }
  await db.feedItem.update({ where: { id: item.id }, data: { brandId, status: "shortlisted" } });

  // The picture, chosen before the draft so the draft never goes looking for
  // stock when the sender gave us a photo. Uploaded only once the piece passes.
  // `photo` says where the picture came from, and travels into the run's
  // summary: a stock fallback must be visible, never silent.
  let picture = null;
  let photo = "none in the email";
  // Held outside the try because the candidates the lead does not use are the
  // gallery. A media kit arrives with a dozen photographs and until 11 November
  // 2026 eleven of them were thrown away; see the strips built at publish time.
  let candidates = [];
  try {
    candidates = await candidateImages(token, msg, docImages);
    picture = await choosePicture(client, site, sorted, msg, candidates);
    photo = picture
      ? `email ${picture.from} ${picture.width}x${picture.height}, ${picture.how}`
      : candidates.length
        ? `email had ${candidates.length} image(s), all refused as logos or graphics`
        : `none usable in the email (${msg.images.length} image part(s), ${docImages.length} in documents)`;
  } catch (e) {
    photo = `picture step failed: ${e.message?.slice(0, 120)}`;
    console.warn(`[press] ${site.slug}: ${photo}`);
  }

  // A push re-uses the article the desk already started on this release rather
  // than making a second one. Held releases already have a draft, a brief and a
  // QA report attached to a row; leaving that behind would litter the title's
  // article list with an unreachable idea for every push.
  const started = claimed
    ? await db.article.findFirst({ where: { sourceItemId: item.id, status: "idea" }, orderBy: { createdAt: "desc" } })
    : null;
  const articleData = {
    data: {
      title,
      type: "pr_rewrite",
      status: "idea",
      sourceItemId: item.id,
      sourceUrl: sorted.companyWebsite || null,
      category: sorted.category || null,
      // The gate treats the brief as publisher-verified, so the release itself
      // goes here: QA checks the article against what the company actually said
      // instead of judging unfamiliar names as invented.
      // A comment piece's brief is the running record of its comments, and
      // what openRoundup and addComment read back (ROUNDUP_HEAD).
      brief: asComment
        ? `${ROUNDUP_HEAD}\nTopic: ${String(sorted.commentTopic || sorted.reason || "").replace(/\n/g, " ").slice(0, 200)}\n\n${commentBlock(msg, sorted)}`
        : pitch
        ? `CONTRIBUTED ARTICLE by ${[sorted.author, sorted.authorRole, company].filter(Boolean).join(", ") || "the sender"}, sent to ${press} on ${msg.date.toISOString()} at our invitation after they pitched it. It runs under their name as a guest piece, lightly edited, with a byline and a line about them added when it is published. Their text follows; it is the only source.\n\n${msg.text.slice(0, 12000)}`
        : asGuide
        ? `PRACTICAL GUIDE, written by us from material sent to ${press} on ${msg.date.toISOString()} by ${company || "the sender"}. It is the only source, and it is a pitch: treat it as raw material, never as copy to reprint.

Write the guide this title's reader needs on this subject. Our own structure, our own order, our own words. Lead with what the reader has to decide or do. Keep every practical specific: steps, costs, figures, rules, timings, what to check.

${company ? `${company} is the sender, not the subject. Name them only where they are genuinely the source of a figure, a piece of expertise or a quote, at most once or twice, and never recommend them, their product or their range. No "partner", no "leading provider", no call to buy. Where they name their own product as the answer, write the generic advice instead: what to look for, what it should cost, what the options are.` : "Do not promote the sender or any product."}

Source material follows.

${msg.text.slice(0, 12000)}`
        : `Press release from ${company || "the sender"}, received by email at ${press} on ${msg.date.toISOString()}. Full text follows; it is the only source.\n\n${msg.text.slice(0, 12000)}`,
      // The press reply below asks the sender to share it. The backlink engine
      // writing to the same company a day later would be a second ask.
      outreachScannedAt: new Date(),
    },
  };
  const article = started
    ? await db.article.update({ where: { id: started.id }, data: { ...articleData.data, qaPassed: false, qaReport: null } })
    : await db.article.create(articleData);

  const draftOpts = {
    sourceText: msg.text.slice(0, 12000),
    pressRelease: !pitch && !asComment,
    ...(pitch ? { contribution: { author: sorted.author, role: sorted.authorRole, company } } : {}),
    ...(asComment ? { sourceText: commentBlock(msg, sorted), comment: { topic: sorted.commentTopic } } : {}),
    status: "idea",
    ...(picture
      ? { image: { url: null, alt: picture.alt, credit: company ? `Image: ${company}` : null, source: `press:${company || "sender"}` } }
      : {}),
  };
  // The middle ground (lib/press-middle.js): a plain release runs as the
  // sender wrote it, with our headline, standfirst, why-it-matters, links and
  // label around it. Guides, comment roundups and pitched pieces are not press
  // releases and keep the writer. Switched on per title (press_middle_ground).
  let middle = !pitch && !asComment && !asGuide && (await middleGroundOn(site));
  if (trace) trace.middle = middle;
  let middleWhy = null;
  if (middle) {
    const mg = await composeMiddleGround({ client, site, wp, msg, sorted, pressFaults });
    if (mg.ok) {
      await db.article.update({
        where: { id: article.id },
        data: {
          ...mg.fields,
          status: "idea",
          imageUrl: null,
          imageAlt: picture?.alt || null,
          imageCredit: picture && company ? `Image: ${company}` : null,
          imageSource: picture ? `press:${company || "sender"}` : null,
        },
      });
      if (trace) trace.label = mg.fields.prLabel;
      await middleSubject({ site, db, wp, articleId: article.id, picture, title: mg.fields.title, body: mg.fields.body, sourceUrl: sorted.companyWebsite || null });
    } else {
      // No release to run as written (a story told in a covering email, an
      // introduction with the news in it), or our parts failed their checks
      // twice. Write it the way the desk did before the middle ground, with
      // the full gate: holding it would stop a piece the desk always ran, and
      // a push from the PR tab would only hit the same wall again (JB, 22 Dec
      // 2026: "Embargo checked, publish now" did nothing on Rowallan Castle).
      middleWhy = mg.why;
      middle = false;
      if (trace) {
        trace.middle = false;
        trace.middleFellBack = String(mg.why || "").slice(0, 200);
      }
      await draftArticle(site, article.id, wp, { ...draftOpts, skipQa: true, effort: "low" });
    }
  } else {
    await draftArticle(site, article.id, wp, { ...draftOpts, skipQa: true, effort: "low" });
  }

  // Order matters for cost. The code checks are free, so they go first: a
  // draft that misquotes goes straight to one Sonnet repair and then meets the
  // Opus gate ONCE. Gate first would pay for the gate twice on every such draft.
  const get = () => db.article.findUnique({ where: { id: article.id } });
  const recordFaults = (a, faults, report = {}) =>
    db.article.update({
      where: { id: a.id },
      data: { qaPassed: false, qaReport: JSON.stringify({ ...report, mechanical: [...(report.mechanical || []), ...faults] }) },
    });
  const gate = async (a) => {
    const { reviewArticle } = await import("./qa");
    const qa = await reviewArticle({ site, title: a.title, body: a.body, type: a.type, keyphrase: a.keyphrase, metaDesc: a.metaDesc, brief: a.brief, effort: GATE_EFFORT, lenient: "press" });
    return db.article.update({ where: { id: a.id }, data: { qaPassed: qa.ok, qaReport: qa.report } });
  };
  const repair = async () => {
    try {
      await repairArticle(site, article.id, wp, { status: "idea", effort: "low", gateEffort: GATE_EFFORT, lenient: "press" }); // re-runs the gate itself
    } catch (e) {
      console.warn(`[press] ${site.slug}: repair failed: ${e.message}`);
    }
    const a = await get();
    const faults = pressFaults(a.body, msg.text);
    if (process.env.PRESS_DEBUG && faults.length) console.log("[press] faults after repair", JSON.stringify(faults));
    return faults.length ? recordFaults(a, faults, JSON.parse(a.qaReport || "{}")) : a;
  };

  let a = await get();
  // A middle-ground piece has had its own checks (lib/press-middle.js): the
  // release is the sender's text, so the rewrite's gate and repair loop, which
  // would edit it, never touch it.
  const faults = middle ? [] : pressFaults(a.body, msg.text);
  if (process.env.PRESS_DEBUG && faults.length) console.log("[press] faults", JSON.stringify(faults));
  if (middle) {
    // nothing: passed or failed above
  } else if (faults.length) {
    await recordFaults(a, faults);
    a = await repair();
  } else {
    a = await gate(a);
    if (process.env.PRESS_DEBUG && !a.qaPassed) console.log("[press] gate held", String(a.qaReport).replace(/\s+/g, " "));
    // One repair, never a redraft: a good article with a small fault is the
    // usual hold, and fixing the listed faults is a fraction of the cost.
    if (!a.qaPassed) a = await repair();
  }
  // And a second, for a release. Lucas, 28 Oct 2026, on a draft held because
  // two closing paragraphs said the same thing: "If you think one should be
  // removed, then remove it. Don't wait for a human to check this." Of the 13
  // holds he reviewed, he wanted 11 published, every one a fault the repair is
  // told how to fix. What still holds after two goes is a blocker: a claim the
  // release does not back, a wrong core fact, or a story an editor must see.
  if (!pitch && !middle && a.body && !a.qaPassed) a = await repair();
  // A piece we asked for goes out. JB, 27 Oct 2026: once the "please send it"
  // has gone, it "definitely gets published". So the gate's taste does not hold
  // it: what still does is a fault code can prove, a quote that is not theirs
  // or a figure they never wrote, because that would put words in a named
  // person's mouth under their own byline. Those get one more repair first.
  let overGate = false;
  if (pitch && a.body && !a.qaPassed) {
    let left = pressFaults(a.body, msg.text);
    if (left.length) {
      a = await repair();
      left = pressFaults(a.body, msg.text);
    }
    if (!left.length && !a.qaPassed) {
      overGate = true;
      a = await db.article.update({ where: { id: a.id }, data: { qaPassed: true } });
    }
  }
  if (!a.qaPassed || !a.body) {
    await db.article.update({ where: { id: a.id }, data: { status: "idea" } });
    if (pitch) await pitchState(pitchCtx, msg, ["Press/Needs review"]);
    else await setLabels(token, msg.id, [L("Press/Needs review")], otherStateLabels(labels, "Press/Needs review"));
    return {
      held: pitch
        ? "pitched piece: a quote or figure still not theirs after two repairs"
        : middleWhy
          ? `failed QA after two repairs (rewritten because: ${middleWhy})`.slice(0, 200)
          : "failed QA after two repairs",
      subject: title.slice(0, 80),
      article: a.id,
    };
  }

  if (DRY) {
    return {
      dryRun: true,
      wouldPublish: goLive ? `scheduled for ${goLive.toISOString()}` : "now",
      picture: picture ? `${picture.from} ${picture.width}x${picture.height}` : "none from email",
      subject: title.slice(0, 80),
      article: a.id,
      ...(pitch ? { byline: bylineHtml(sorted, contributorSite(replyAddress(msg, sorted), sorted)), overGate } : {}),
    };
  }

  // Publish. Straight to WordPress: the calendar is for our own pieces, and a
  // release is worth most in its first hour.
  if (!a.category) a = await db.article.update({ where: { id: a.id }, data: { category: "News" } });
  let featuredMediaId;
  let imageUrl = a.imageUrl;
  // "-photo" so the picture never holds the article's own slug. On 21 Sep 2026
  // the BDP duplicate's photo did, and when that article came down its URL
  // redirected to the image file instead of the surviving article.
  const slug = `${a.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 60).replace(/-+$/, "")}-photo`;
  if (picture) {
    const media = await uploadMedia(wp, { data: picture.upload, contentType: picture.type, alt: a.imageAlt || picture.alt, filename: slug });
    featuredMediaId = media.id;
    imageUrl = media.url;
  } else if (a.imageUrl) {
    const media = await uploadMedia(wp, { imageUrl: a.imageUrl, alt: a.imageAlt, filename: slug });
    featuredMediaId = media.id;
  }
  // The draft gets one stock search. The Designer gives its own articles three,
  // each with a different query, and the desk now does the same before holding.
  // Six finished company stories sat in Held for want of a picture by 28 Oct
  // 2026, one of them pushed by hand twice, and Lucas asked why each needed a
  // person at all.
  //
  // Never for a story about a named person: JB's rule of 2 Oct 2026 is that
  // they run with their own photo or not at all, so those still hold and show
  // on the Needs an image list. The same goes for a story about one site on a
  // title that only runs the actual place (lib/actual-picture.js), and there a
  // story whose subject is unknown gets no stock either.
  const { actualPictureOnly, heldKind } = await import("./actual-picture");
  if (!featuredMediaId && !heldKind(a.subjectKind) && (a.subjectKind || !(await actualPictureOnly(site)))) {
    const { chooseSmartImage } = await import("./images");
    for (let attempt = 1; attempt <= 2 && !featuredMediaId; attempt++) {
      const picked = await chooseSmartImage(site, { title: a.title, keyphrase: a.keyphrase, category: a.category, attempt }).catch(() => null);
      if (!picked?.image) continue;
      const media = await uploadMedia(wp, { imageUrl: picked.image.url, alt: picked.image.alt, filename: slug }).catch(() => null);
      if (!media?.id) continue;
      featuredMediaId = media.id;
      imageUrl = media.url;
      photo = `${photo}; stock on attempt ${attempt + 1}`;
      a = await db.article.update({
        where: { id: a.id },
        data: { imageAlt: picked.image.alt || null, imageCredit: picked.image.credit || null, imageSource: picked.image.source || null },
      });
    }
  }
  if (!featuredMediaId) {
    if (pitch) await pitchState(pitchCtx, msg, ["Press/Needs review"]);
    else await setLabels(token, msg.id, [L("Press/Needs review")], otherStateLabels(labels, "Press/Needs review"));
    const held = heldKind(a.subjectKind)
      ? `no photo of ${a.subjectName || `the ${a.subjectKind}`} could be found; add one on Needs an image`
      : "no usable picture from the email or three stock searches";
    return { held, subject: title.slice(0, 80), article: a.id };
  }

  let body = stripEmDashes(a.body);
  // Their name on it, and the line about them carrying the link to their own
  // site. That link is what we give; the one back is what the emails ask for.
  // Smart SME buries guest pieces off the homepage with the guest-perspective
  // tag (its child theme acts on it); on a title without the tag it is skipped.
  let tagIds;
  let guestAuthor;
  if (pitch) {
    const website = contributorSite(replyAddress(msg, sorted), sorted);
    const { top, bottom } = bylineHtml(sorted, website);
    const name = String(sorted?.author || "").trim();
    if (name) {
      // The theme renders the byline, author card, meta author and schema from
      // the guest meta (cogent-base inc/author.php), so the in-body "By ..."
      // line would print the credit twice; only the closing line about them,
      // which carries their link, stays in the body. Pieces with a company but
      // no named author keep the body lines, because the guest meta needs a
      // person's name.
      body = `${body}${bottom}`;
      guestAuthor = {
        name,
        role: [sorted?.authorRole, sorted?.company].map((s) => String(s || "").trim()).filter(Boolean).join(", "),
        url: website || undefined,
      };
    } else {
      body = `${top}${body}${bottom}`;
    }
    const guest = await findTagId(wp, "guest-perspective");
    if (guest) tagIds = [guest];
  }
  // The label as a tag as well as on the page, so the site can list them.
  if (a.middleGround) {
    const { ensureTag } = await import("./wordpress");
    const label = PR_LABELS[a.prLabel] || PR_LABELS.press_release;
    const tag = await ensureTag(wp, label).catch(() => null);
    if (tag) tagIds = [...(tagIds || []), tag];
  }
  // The rest of the media kit, as strips of three above the headings. JB's
  // rule of 11 November 2026, in docs/article-galleries.md: three or more
  // usable pictures and they run through the piece rather than one going on
  // the top and the others into the bin.
  //
  // Everything here is best effort. A release publishes with its lead picture
  // whatever happens to the strips: the desk runs inside a 60 second function
  // and an upload that hangs must not cost us the story.
  const spare = candidates.filter((c) => c !== picture).slice(0, 9);
  if (spare.length >= GALLERY_MIN) {
    try {
      const shots = [];
      for (const [i, c] of spare.entries()) {
        const media = await uploadMedia(wp, {
          data: c.upload,
          contentType: c.type,
          alt: c.alt || `${sorted.company || "Supplied"} photograph ${i + 1}`,
          filename: `${slug}-${i + 1}`,
        }).catch(() => null);
        if (media?.id && media?.url) shots.push({ id: media.id, url: media.url, alt: c.alt || a.imageAlt || "", caption: "" });
      }
      if (shots.length >= GALLERY_MIN) {
        const before = body;
        body = withGalleries(body, shots);
        if (body !== before) photo = `${photo}; ${shots.length} more in strips`;
      }
    } catch (e) {
      console.warn(`[press] ${site.slug}: gallery skipped, ${e.message?.slice(0, 120)}`);
    }
  }
  if (a.imageCredit) body += `\n<p><em style="font-size:0.85em">${a.imageCredit}</em></p>`;
  const post = await publishOnce(wp, db, a.id, {
    tagIds,
    guestAuthor,
    title: stripEmDashes(a.title),
    body,
    status: goLive ? "future" : "publish",
    dateGmt: goLive ? goLive.toISOString() : undefined,
    featuredMediaId,
    categoryId: await resolveCategory(wp, a.category),
    keyphrase: a.keyphrase,
    metaDesc: a.metaDesc,
    authorId,
  }, { record: { publishedAt: goLive || new Date(), imageUrl } });
  if (post.busy || post.already) return { skipped: "another run is publishing or has published this", subject: title.slice(0, 80), article: a.id };
  await db.feedItem.update({ where: { id: item.id }, data: { status: "drafted" } });
  // Into the supplier pages, like the other two publish routes. The release's
  // company is the feed item's brand (set above), so its page is created if
  // this is its first piece. Never throws.
  const suppliers = await tagSuppliers(wp, db, { article: a, post, title: stripEmDashes(a.title), body });
  if (suppliers.error) console.warn(`[press] ${site.slug}: supplier tagging failed: ${suppliers.error}`);

  if (goLive) {
    await setLabels(token, msg.id, [L("Press/Scheduled")], otherStateLabels(labels, "Press/Scheduled"));
    return { scheduled: post.link, goLive: goLive.toISOString(), photo, subject: title.slice(0, 80), article: a.id };
  }
  await setLabels(token, msg.id, [L("Press/Published")], otherStateLabels(labels, "Press/Published"));
  if (pitch) {
    // Pitch/Published on the piece as well as the pitch: sweepDueReplies reads
    // it off the piece to know this reply waits thirty minutes, not twenty.
    await pitchState(pitchCtx, msg, ["Pitch/Published"]);
    const pitchMsg = await gmail(token, `/messages/${pitch.id}?format=metadata&metadataHeaders=Message-ID`).catch(() => null);
    const messageId = (pitchMsg?.payload?.headers || []).find((h) => h.name.toLowerCase() === "message-id")?.value || "";
    await pitchState(pitchCtx, { id: pitch.id, messageId }, ["Pitch/Published"], ["Pitch/Awaiting content", "Pitch/Ask due"]);
    await db.feedItem.updateMany({ where: { link: `gmail:${pitch.id}` }, data: { status: "drafted" } });
  }
  // Comment/Published also tells sweepDueReplies to wait thirty minutes.
  if (asComment) await pitchState(pitchCtx, msg, ["Comment/Published"]);
  const replied = await replyOnce({ site, token, labels, press, msg, sorted, url: post.link, lines: pitch ? pitchLiveLines : asComment ? commentLiveLines : undefined });
  return { published: post.link, replied, photo, subject: title.slice(0, 80), article: a.id, ...(pitch ? { contributed: true, overGate } : {}), ...(asComment ? { commentPiece: true } : {}) };
}

/**
 * Who a middle-ground piece is about, and the person or place photograph when
 * the email had none. The same steps draftArticle takes for a rewrite, so the
 * picture rules (a named person runs with their own photo or holds; some
 * titles only run the actual place) are unchanged by the middle ground.
 */
async function middleSubject({ site, db, wp, articleId, picture, title, body, sourceUrl }) {
  try {
    const { actualPictureOnly, actualPicture, coversType, heldSubject } = await import("./actual-picture");
    const { pictureForPerson, classifySubject, subjectFields } = await import("./person-image");
    const strict = coversType("pr_rewrite") && (await actualPictureOnly(site));
    let subject = null;
    let image = null;
    if (picture) {
      subject = strict ? await heldSubject(title, body) : await classifySubject(title, body);
    } else {
      const upload = wp && wp.url ? async (data, contentType, filename) => uploadMedia(wp, { data, contentType, filename, lead: true }) : null;
      const got = strict
        ? await actualPicture(site, { title, body, sourceUrl, upload })
        : await pictureForPerson(site, { title, body, sourceUrl, upload });
      subject = got.subject;
      if (got.image) image = got.image;
    }
    await db.article.update({
      where: { id: articleId },
      data: {
        ...(subject ? subjectFields(subject) : {}),
        ...(image ? { imageUrl: image.url || null, imageAlt: image.alt || null, imageCredit: image.credit || null, imageSource: image.source || null } : {}),
      },
    });
  } catch (e) {
    console.warn(`[press] ${site.slug}: middle-ground subject check failed: ${e.message?.slice(0, 160)}`);
  }
}

async function replyOnce({ site, token, labels, press, msg, sorted, url, lines = replyLines }) {
  const mode = await linkAskMode();
  if (mode === "off") return false;
  const to = replyAddress(msg, sorted);
  if (!to) return false;
  try {
    // Always write a draft first, whatever the mode. Under `send` the draft is
    // the queue: it is parked with Press/Reply due and a later tick sends it
    // once the piece has been live long enough (replyDelayMins). Under
    // `draft` it stays put for a human, exactly as before.
    //
    // Doing it this way means a reply that is waiting is a real, readable,
    // editable mail sitting in the thread it belongs to, rather than a row in
    // a table nobody looks at, and a crash between drafting and sending loses
    // nothing: the next sweep finds it.
    const how = await sendReply(token, { site, press, msg, to, url, sorted, mode: "draft", lines: lines({ site, to, url, sorted }) });
    if (mode !== "send") return how;
    await setLabels(token, msg.id, [labels.get("Press/Reply due")]);
    return "queued";
  } catch (e) {
    console.warn(`[press] ${site.slug}: reply failed: ${e.message}`);
    return false;
  }
}

/**
 * Embargoed pieces WordPress has since put live: thank the sender now. The
 * post went out on its own at the embargo minute, so this only has to notice.
 */
async function sweepScheduled({ site, db, wp, token, labels, press }) {
  const L = (n) => labels.get(n);
  const list = await gmail(token, `/messages?labelIds=${L("Press/Scheduled")}&maxResults=25`);
  const out = [];
  for (const { id } of list.messages || []) {
    const item = await db.feedItem.findFirst({
      where: { link: `gmail:${id}` },
      include: { articles: { where: { status: "published" }, select: { publishedAt: true, wpPostId: true } } },
    });
    const art = item?.articles?.[0];
    if (!art || !art.publishedAt || art.publishedAt > new Date()) continue;
    const msg = readMessage(await gmail(token, `/messages/${id}?format=full`));
    const { fetchPost } = await import("./wordpress");
    const post = await fetchPost(wp, art.wpPostId).catch(() => null);
    if (!post || post.status !== "publish") continue;
    await setLabels(token, id, [L("Press/Published")], [L("Press/Scheduled")]);
    await markLive(id, post.link);
    const replied = await replyOnce({ site, token, labels, press, msg, sorted: { company: item.title }, url: post.link });
    out.push({ wentLive: post.link, replied });
  }
  return out;
}

/**
 * Replies that have waited long enough. See replyDelayMins().
 *
 * Label-gated on purpose: only threads this desk parked carry Press/Reply due,
 * so the drafts that piled up before the delay existed, and anything a human
 * is sitting on deliberately, are never touched.
 */
async function sweepDueReplies({ db, token, labels, mailbox = null }) {
  const L = (n) => labels.get(n);
  const dueLabel = L("Press/Reply due");
  if (!dueLabel) return [];
  const list = await gmail(token, `/messages?labelIds=${dueLabel}&maxResults=25`);
  const ids = (list.messages || []).map((m) => m.id);
  if (!ids.length) return [];

  const waitBase = await replyDelayMins();
  // One listing for the mailbox, then matched by thread: a draft knows its own
  // thread, and there is no way to ask Gmail for "the draft in this thread".
  const drafts = (await gmail(token, "/drafts?maxResults=100")).drafts || [];
  const byThread = new Map(drafts.filter((d) => d.message?.threadId).map((d) => [d.message.threadId, d.id]));

  const out = [];
  for (const id of ids) {
    const item = await db.feedItem.findFirst({
      where: { link: `gmail:${id}` },
      include: { articles: { where: { status: "published" }, select: { publishedAt: true } } },
    });
    // A comment added to a piece that was already live has no article of its
    // own: COMMENT_TAG on its summary carries when it went in.
    const added = String(item?.summary || "").match(/^\[comment: \S+ @ ([^\]]+)\]/m)?.[1];
    const liveAt = item?.articles?.[0]?.publishedAt || (added ? new Date(added) : null);
    // No published piece means there is nothing to tell them about. Drop the
    // label rather than rescanning it every quarter of an hour forever.
    if (!liveAt) {
      await setLabels(token, id, [], [dueLabel]);
      out.push({ replyDropped: id, why: "no published article behind it" });
      continue;
    }
    const waited = (Date.now() - new Date(liveAt).getTime()) / 60000;
    const owed = waitBase + replyJitterMins(id);
    if (waited < owed) continue;

    const msg = await gmail(token, `/messages/${id}?format=metadata&metadataHeaders=Message-ID`);
    // A piece we asked for waits longer. Checked here rather than above, since
    // only the message knows it is one, and the shorter wait has passed by now.
    const slow = ["Pitch/Published", ...COMMENT_LABELS].some((n) => (msg.labelIds || []).includes(labels.get(n)));
    if (slow && waited < PITCH_REPLY_DELAY_MINS + replyJitterMins(id)) continue;
    const draftId = byThread.get(msg.threadId);
    if (!draftId) {
      await setLabels(token, id, [], [dueLabel]);
      out.push({ replyDropped: id, why: "the draft is gone, someone sent or binned it" });
      continue;
    }
    if (DRY) {
      out.push({ replyWouldSend: item.title?.slice(0, 60) || id, afterMins: Math.round(waited) });
      continue;
    }
    await gmail(token, "/drafts/send", { method: "POST", body: { id: draftId } });
    // Press/Replied goes on the hub's copy too. The reply leaves from the
    // title's own mailbox, so the hub never sees it, and on 29 Oct JB read four
    // answered comments there as unanswered. The hub's display label reads this.
    const messageId = (msg.payload?.headers || []).find((h) => h.name.toLowerCase() === "message-id")?.value || "";
    await pitchState({ token, labels, mailbox }, { id, messageId }, ["Press/Replied"], ["Press/Reply due"]);
    out.push({ replied: item.title?.slice(0, 60) || id, afterMins: Math.round(waited) });
  }
  return out;
}

// ---------------------------------------------------------------------------
// The tick
// ---------------------------------------------------------------------------

/**
/**
 * Every title at once, each working its own mailbox to the deadline. Titles
 * run in parallel because the promise is an hour from send to live: a busy
 * Fleet morning must not make Dental's one release wait for the next tick.
 *
 * Office hours are deliberately NOT respected. A release sent at 21:00 under
 * an 06:00 embargo is exactly the one to have scheduled before morning.
 */
/**
 * Log every email delivered to this title's press@ address in the window,
 * before any filter (lib/press-log.js). One Gmail listing per tick, and one
 * metadata read per email the log has not seen, so after the first tick this
 * costs a listing and nothing else.
 *
 * Two kinds are logged as turned down on arrival, because the desk below will
 * never read them: older than FRESH_HOURS, and not labelled Topics/Press by the
 * Gmail filter. Everything else is "received" and the desk takes it from there.
 * Emails already carrying a Press/ or Pitch/ state label were handled before
 * the log existed; scripts/press-log-backfill.mjs brings those in.
 */
async function logArrivals({ site, token, labels, mailbox, press }) {
  if (DRY) return 0;
  const q = [`deliveredto:${press}`, `newer_than:${Math.ceil(FRESH_HOURS / 24) + 1}d`, "-from:me"].join(" ");
  const list = await gmail(token, `/messages?q=${encodeURIComponent(q)}&maxResults=50`);
  const ids = (list.messages || []).map((m) => m.id);
  if (!ids.length) return 0;
  const known = new Set(
    (await prisma.pressEmail.findMany({ where: { gmailMessageId: { in: ids } }, select: { gmailMessageId: true } })).map((r) => r.gmailMessageId)
  );
  const topics = labels.get("Topics/Press");
  const handled = new Set([...STATE_LABELS, ...PITCH_LABELS, ...COMMENT_LABELS].map((n) => labels.get(n)).filter(Boolean));
  let n = 0;
  for (const id of ids) {
    if (known.has(id)) continue;
    const m = await gmail(token, `/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject`).catch(() => null);
    if (!m) continue;
    const ids2 = m.labelIds || [];
    if (ids2.some((l) => handled.has(l))) continue;
    const age = Date.now() - Number(m.internalDate || Date.now());
    let stage = "received";
    let reasonCode = null;
    let reasonDetail = null;
    if (age > FRESH_HOURS * 3600000) {
      stage = "rejected";
      reasonCode = "stale";
      reasonDetail = `arrived more than ${FRESH_HOURS} hours before the desk saw it`;
    } else if (topics && !ids2.includes(topics)) {
      stage = "rejected";
      reasonCode = "gmail_filter";
      reasonDetail = "the Gmail filter did not label it Topics/Press, so the desk does not read it";
    }
    if (await logArrival({ site, mailbox, message: m, stage, reasonCode, reasonDetail })) n++;
  }
  return n;
}

export async function runPressIntake({ budgetMs = 230000, perTitle = 8, dryRun = false, only = null } = {}) {
  DRY = dryRun;
  HUB_CTX = null;
  const deadline = Date.now() + budgetMs;
  const { activeSites } = await import("./cron");
  const { titleAddresses } = await import("./inbox-labels");
  const sites = (await activeSites())
    .filter((ctx) => TITLE_LABEL[ctx.site.slug] && ctx.creds.outreach?.fromEmail)
    .filter((ctx) => !only || only.includes(ctx.site.slug));

  // Every address that belongs to some title. The hub is Smart SME's own
  // mailbox, so other titles' forwarded press copies sit in it wearing
  // Topics/Press; those belong to their own title's desk, never to Smart SME.
  const everyAddress = new Set();
  for (const email of (await titleAddresses()).keys()) {
    everyAddress.add(email);
    everyAddress.add(`press@${email.split("@")[1]}`);
    OUR_DOMAINS.add(email.split("@")[1]);
  }

  const client = new Anthropic();
  const results = await Promise.all(
    sites.map(async ({ site, db, creds }) => {
      const wp = creds.wordpress;
      const mailbox = creds.outreach.fromEmail.toLowerCase();
      const press = `press@${mailbox.split("@")[1]}`;
      const out = { site: site.slug, done: [] };
      try {
        if (!isWordPressConfigured(wp)) return { ...out, skipped: "WordPress not configured" };
        const token = await getGoogleAccessToken(SCOPES, mailbox);
        const labels = await labelIds(token);

        out.done.push(...(await sweepScheduled({ site, db, wp, token, labels, press })));
        out.done.push(...(await sweepDueReplies({ db, token, labels, mailbox })));

        const foreign = [...everyAddress].filter((e) => e.split("@")[1] !== mailbox.split("@")[1]);
        // The hub carries copies of other titles' pitches wearing the same
        // Pitch/* labels (pitchState puts them there for JB), so every pitch
        // listing leaves those out exactly as the intake query does.
        const notForeign = foreign.length ? `-deliveredto:(${foreign.join(" OR ")})` : "";
        out.done.push(...(await sweepDueAsks({ db, token, labels, mailbox, notForeign })));
        const awaiting = await awaitingPitches({ db, token, labels, mailbox, notForeign });
        out.done.push(...awaiting.out);

        // The press log, before any filter: every email delivered to press@
        // gets a row, including the ones the desk will never read.
        out.logged = await logArrivals({ site, token, labels, mailbox, press }).catch((e) => {
          console.warn(`[press-log] ${site.slug}: arrivals failed: ${e.message?.slice(0, 160)}`);
          return 0;
        });

        const q = [
          "label:topics-press",
          `newer_than:${Math.ceil(FRESH_HOURS / 24)}d`,
          "-label:press-published -label:press-scheduled -label:press-needs-review -label:press-skipped",
          "-label:pitch-ask-due -label:pitch-awaiting-content -label:pitch-published -label:pitch-declined",
          "-from:me",
          notForeign,
        ].join(" ");
        const list = await gmail(token, `/messages?q=${encodeURIComponent(q)}&maxResults=${perTitle * 2}`);
        // Oldest first: the one closest to missing its hour goes next.
        const listed = (list.messages || []).reverse();
        // The jb@ pitch pass (see CHECKED_LABEL). Delivered-To is how jb@ mail
        // tells itself apart from press@, which is an alias in the same mailbox.
        const jbQ = [
          "in:inbox",
          `after:${Math.floor(Math.max(JB_LANE_SINCE, Date.now() - FRESH_HOURS * 3600000) / 1000)}`,
          `deliveredto:${mailbox}`,
          "-label:topics-press -label:desk-checked",
          "-label:press-published -label:press-scheduled -label:press-needs-review -label:press-skipped",
          "-label:comment-published -label:comment-added",
          "-label:pitch-ask-due -label:pitch-awaiting-content -label:pitch-published -label:pitch-declined",
          "-category:promotions -category:social -category:updates -category:forums",
          "-from:me",
          notForeign,
        ].join(" ");
        const jbList = await gmail(token, `/messages?q=${encodeURIComponent(jbQ)}&maxResults=${perTitle}`);
        const jbListed = (jbList.messages || []).reverse().filter((m) => !listed.some((p) => p.id === m.id));
        const jbIds = new Set(jbListed.map((m) => m.id));
        listed.push(...jbListed);
        const ids = listed.map((m) => m.id);
        const threadOf = new Map(listed.map((m) => [m.id, m.threadId]));
        if (!ids.length) return out;

        const editor = await db.agent.findUnique({ where: { siteId_key: { siteId: site.id, key: "editor" } } });
        if (!editor) await ensureAgents(site.id);
        const authorId = await authorForSite(wp, site);

        for (const id of ids.slice(0, perTitle * 2)) {
          if (Date.now() > deadline - 75000) {
            out.deferred = "out of time this tick";
            break;
          }
          if ((await spendStatus(site.id)).over) {
            out.deferred = "daily spend cap reached";
            break;
          }
          const msg = readMessage(await gmail(token, `/messages/${id}?format=full`));
          if (msg.date < new Date(Date.now() - FRESH_HOURS * 3600000)) continue;
          // Belt and braces for the hub: a copy addressed to another title.
          const addressed = [msg.to, msg.cc, ...msg.deliveredTo].join(" ").toLowerCase();
          if (foreign.some((e) => addressed.includes(e)) && !addressed.includes(press)) continue;

          const meter = meteringBuffer();
          const startedAt = new Date();
          // An email in a thread where we asked for a pitched piece is that
          // piece, whatever it looks like on its own, and whichever address it
          // came in on.
          const pitch = awaiting.byThread.get(threadOf.get(id) || msg.threadId) || null;
          const jb = jbIds.has(id) && !pitch;
          let r;
          let error = null;
          const trace = {};
          try {
            r = await runMetered(meter, () =>
              jb
                ? processJbMail({ site, db, wp, token, labels, press, mailbox, msg, client, authorId })
                : processRelease({ site, db, wp, token, labels, press, msg, client, authorId, mailbox, pitch, trace })
            );
          } catch (e) {
            error = e.message?.slice(0, 500) || String(e);
            r = { error, subject: msg.subject.slice(0, 80) };
            // Labelled so it is not retried every quarter hour at full cost,
            // and so a human can see it. The FeedItem claim already stops a
            // second attempt. A jb@ email gets the hidden mark instead: most
            // of what reaches jb@ is not ours to label at all.
            await setLabels(token, id, [labels.get(jb ? CHECKED_LABEL : "Press/Needs review")]).catch(() => {});
          }
          out.done.push(r);
          if (r?.skipped === "already claimed" || r?.free) continue;
          // Counted as Editor spend, so the title's daily cap, the Finance
          // Manager and cost per article all see the press desk.
          await db.agentRun.create({
            data: {
              agentKey: "editor",
              trigger: "press",
              summary: `Press desk${jb ? " (jb@)" : ""}: ${r.published ? (r.contributed ? "published pitched piece" : "published") : r.scheduled ? "scheduled" : r.pitched ? "pitch accepted" : r.jbChecked ? "checked, left alone" : r.held ? "held" : r.skipped ? "skipped" : r.dryRun ? "dry run" : "failed"}: ${String(r.subject || "").slice(0, 120)}${r.skipped ? ` (${r.skipped})` : r.held ? ` (${r.held})` : r.pitched ? ` (${r.pitched})` : r.jbChecked ? ` (${r.jbChecked})` : r.overGate ? " (over a QA hold, as agreed for pitched pieces)" : ""}${r.photo ? ` [photo: ${r.photo}]` : ""}`,
              ok: !error,
              error,
              model: meter.model,
              inputTokens: meter.input,
              outputTokens: meter.output,
              costUsd: meter.cost,
              articleId: r.article || null,
              startedAt,
              endedAt: new Date(),
            },
          });
          if (r.article) await db.article.update({ where: { id: r.article }, data: { costUsd: meter.cost } });
          r.costUsd = Number(meter.cost.toFixed(4));
          // jb@ mail is not press@ mail and stays out of the log.
          if (!jb && !DRY) await recordRun({ site, mailbox, msg, result: r, trace, costUsd: meter.cost });
        }
      } catch (e) {
        out.error = e.message?.slice(0, 300);
      }
      return out;
    })
  );
  return { titles: results.length, results };
}

// A push in flight. The Press Releases page finds these by the feed item id and
// draws the row as working rather than as a button to press again.
//
// This exists because the first version of the push answered the browser only
// when the whole job was finished, a minute or more later, and that answer
// never arrived: both of JB's first two pushes ran to completion — one
// published, one correctly held again — while the page sat on "Writing it
// up..." for ever. Whatever drops a request held open that long behind the auth
// proxy, waiting on one was the wrong shape. So the work is now started, the
// browser is answered immediately, and the outcome is read back out of the
// database. The open AgentRun IS the progress, and lib/agents/runtime.js
// reapStaleRuns already closes one whose function was killed. PUSH_MARK itself
// lives in press-desk.js, which this module already imports from.
/**
 * Check a release can be pushed, and claim it. Fast: no model calls, no Gmail.
 *
 * Everything that can sensibly be refused is refused HERE, while there is still
 * a person watching, so the reasons a push cannot happen reach them as an
 * answer rather than as a row that silently never changes.
 */
export async function beginPush({ feedItemId = null, pressEmailId = null, targetSlug = null } = {}) {
  // The row in the press log, when there is one. Rows from before the log, and
  // rows the arrival pass has not reached, have only their FeedItem; emails the
  // desk never read (too old, missed by the Gmail filter) have only the log.
  const logged = pressEmailId
    ? await prisma.pressEmail.findUnique({ where: { id: pressEmailId } })
    : feedItemId
      ? await prisma.pressEmail.findUnique({ where: { feedItemId } })
      : null;
  if (pressEmailId && !logged) return { error: "That release is no longer in the press log." };
  if (logged?.stage === "published") return { error: "This release is already published." };

  // findFirst, not findUnique: fleetRead() allows only filter-shaped reads on a
  // tenanted table, because a unique lookup cannot have a siteId folded into
  // its `where` and so cannot be proved to belong to one title. A cuid is
  // unique anyway, so the filter form is the same lookup. The site this row
  // turns out to belong to is what every write below is then scoped to.
  const itemId = feedItemId || logged?.feedItemId || null;
  const item = itemId
    ? await fleetRead().feedItem.findFirst({
        where: { id: itemId },
        include: { site: { select: { slug: true } }, articles: { select: { id: true, status: true, wpPostId: true } } },
      })
    : null;
  if (itemId && !item && !logged) return { error: "That release is no longer in the database." };
  if (item && !item.link.startsWith("gmail:")) return { error: "That row did not come from a press@ mailbox." };
  if (item?.link.startsWith("gmail:dry-")) return { error: "That row is a dry-run leftover, not a real email." };
  if (item?.articles.some((a) => a.status === "published")) return { error: "This release is already published." };

  const { getSiteContext } = await import("./site");
  const homeSlug =
    item?.site.slug || (logged ? (await prisma.site.findUnique({ where: { id: logged.siteId }, select: { slug: true } }))?.slug : null);
  const slug = targetSlug || homeSlug;
  if (!slug) return { error: "Could not tell which title this release belongs to." };
  const ctx = await getSiteContext(slug);
  if (!ctx) return { error: "That title is no longer set up." };
  const { site, db, creds } = ctx;
  if (!isWordPressConfigured(creds.wordpress)) return { error: `${site.name} has no WordPress credentials.` };

  // The email lives in the mailbox it arrived in, whichever title it is now
  // routed to. Reassigning a release does not move it in Gmail.
  let mailbox = logged?.mailbox || null;
  if (!mailbox) {
    const home = homeSlug === slug ? ctx : await getSiteContext(homeSlug);
    mailbox = home?.creds?.outreach?.fromEmail?.toLowerCase() || null;
  }
  if (!mailbox) return { error: `${site.name} has no mailbox configured.` };
  const gmailId = logged?.gmailMessageId || item.link.slice("gmail:".length);

  // Two clicks on one release would pay twice to write it and could publish it
  // twice. An open run is the lock.
  const key = item?.id || `pe:${logged.id}`;
  const running = await db.agentRun.findFirst({
    where: { trigger: "press-push", endedAt: null, summary: { startsWith: `${PUSH_MARK}${key}` }, startedAt: { gte: new Date(Date.now() - 10 * 60000) } },
  });
  if (running) return { error: "This one is already being written. Give it a minute." };

  await ensureAgents(site.id);
  const title = item?.title || logged?.subject || "(untitled release)";
  const run = await db.agentRun.create({
    data: { agentKey: "editor", trigger: "press-push", summary: `${PUSH_MARK}${key} ${title}`.slice(0, 200), ok: false, endedAt: null },
  });
  return {
    runId: run.id,
    key,
    feedItemId: item?.id || null,
    itemSiteId: item?.siteId || null,
    pressEmailId: logged?.id || null,
    slug,
    homeSlug,
    mailbox,
    gmailId,
    title,
  };
}

/**
 * Put a release through the desk again because a person said so.
 *
 * The desk turns down roughly half of what arrives, and that judgement has
 * never been visible to anyone. As the titles go majority PR-fed, a wrong no is
 * a story we simply didn't run, and nobody would ever know. So the Press
 * Releases page lists every decision and this is the way back: it re-reads the
 * original email from Gmail, writes it up, and publishes.
 *
 * What a push overrides: relevance, news value, "not a release", and the
 * duplicate checks. What it does not: the quote and figure checks, and the QA
 * gate. A piece that still fails those comes back held, with the reason, which
 * is the honest answer — the objection was never about whether we wanted it.
 *
 * `force` additionally publishes a release whose embargo could not be read. It
 * is a second, separate click for exactly that case.
 *
 * `override: false` is a reassignment: the release goes through the new
 * title's desk as if it had arrived there, selection and all.
 *
 * Runs AFTER the browser has been answered (see beginPush). Nothing here may
 * assume anyone is still listening: every outcome is written to the row.
 */
export async function runPush(start, force = false, { override = true, actor = "desk", note = null } = {}) {
  DRY = false;
  const { runId, slug, mailbox, gmailId } = start;
  const { getSiteContext } = await import("./site");
  const { titleAddresses } = await import("./inbox-labels");
  const { site, db, creds } = await getSiteContext(slug);
  const wp = creds.wordpress;

  const meter = meteringBuffer();
  let result = {};
  let error = null;
  const trace = {};
  let msg = null;
  try {
    // replyAddress refuses to thank one of our own addresses, and the set that
    // tells it so is filled in by the tick. A push has no tick.
    for (const email of (await titleAddresses()).keys()) OUR_DOMAINS.add(email.split("@")[1]);

    const press = `press@${mailbox.split("@")[1]}`;
    const token = await getGoogleAccessToken(SCOPES, mailbox);
    const labels = await labelIds(token);
    msg = readMessage(await gmail(token, `/messages/${gmailId}?format=full`));
    const authorId = await authorForSite(wp, site);

    // The claim. The row's own FeedItem when it belongs to this title; the
    // title's existing one for this email if it was reassigned here before;
    // otherwise none, and processRelease makes one.
    let claimed = null;
    if (start.feedItemId && start.itemSiteId === site.id) {
      claimed = await db.feedItem.findFirst({ where: { id: start.feedItemId } });
    } else {
      claimed = await db.feedItem.findFirst({ where: { link: `gmail:${gmailId}` } });
      if (start.feedItemId && start.itemSiteId && start.itemSiteId !== site.id) {
        // Reassigned away: the old title's row says where it went, and the
        // Press Releases page stops showing it twice.
        const { forSite } = await import("./prisma");
        await forSite(start.itemSiteId)
          .feedItem.update({ where: { id: start.feedItemId }, data: { status: "dismissed", summary: `[skipped: reassigned to ${site.name}]` } })
          .catch(() => {});
      }
    }

    try {
      result = await runMetered(meter, () =>
        processRelease({ site, db, wp, token, labels, press, msg, client: new Anthropic(), authorId, claimed, override, force, mailbox, trace })
      );
    } catch (e) {
      error = e.message?.slice(0, 500) || String(e);
      result = { error };
      await setLabels(token, gmailId, [labels.get("Press/Needs review")], otherStateLabels(labels, "Press/Needs review")).catch(() => {});
    }
  } catch (e) {
    // Gmail, credentials, the mailbox: anything before the release itself.
    error = e.message?.slice(0, 500) || String(e);
    result = { error };
  }

  // Close the run that beginPush opened. Its own trigger, so a pushed piece is
  // still counted against the title's spend and cost per article but can be
  // told apart from the desk's own work.
  await db.agentRun.update({
    where: { id: runId },
    data: {
      summary: `Press desk (${override ? "pushed" : "reassigned"} by ${actor}): ${result.published ? "published" : result.scheduled ? "scheduled" : result.held ? "held" : result.skipped ? "skipped" : "failed"}: ${String(result.subject || start.title || "").slice(0, 120)}${result.held ? ` (${result.held})` : result.skipped ? ` (${result.skipped})` : ""}${result.photo ? ` [photo: ${result.photo}]` : ""}`,
      ok: !error,
      error,
      model: meter.model,
      inputTokens: meter.input,
      outputTokens: meter.output,
      costUsd: meter.cost,
      articleId: result.article || null,
      endedAt: new Date(),
    },
  });
  if (result.article) await db.article.update({ where: { id: result.article }, data: { costUsd: meter.cost } });
  if (msg) await recordRun({ site, mailbox, msg, result, trace, actor, note, costUsd: meter.cost });
  return { ...result, costUsd: Number(meter.cost.toFixed(4)) };
}

/**
 * Test hook: run one hand-built message through the desk as a dry run. Used by
 * scripts/press-dry-run.mjs --sample to exercise drafting on a real release
 * when nothing relevant has arrived by email yet.
 */
// `pitch` sends the message down the pitch lane's content path, as a reply in
// a thread where we asked for the piece; `token` lets that path read Gmail.
// First used 27 Oct 2026 on Alex Hall's Capra Finance article (QA 86, 19p).
export async function dryRunMessage(slug, msg, { token = null, pitch = null } = {}) {
  DRY = true;
  const { getSiteContext } = await import("./site");
  const { titleAddresses } = await import("./inbox-labels");
  for (const email of (await titleAddresses()).keys()) OUR_DOMAINS.add(email.split("@")[1]);
  const { site, db, creds } = await getSiteContext(slug);
  const meter = meteringBuffer();
  const r = await runMetered(meter, () =>
    processRelease({
      site, db, wp: creds.wordpress, token, labels: new Map(), pitch,
      press: `press@${creds.outreach.fromEmail.split("@")[1]}`,
      msg: { id: `dry-${Date.now()}`, threadId: null, messageId: "", replyTo: "", to: "", cc: "", deliveredTo: [], images: [], pdfs: [], listUnsubscribe: false, ...msg },
      client: new Anthropic(), authorId: null,
    })
  );
  return { ...r, costUsd: Number(meter.cost.toFixed(4)) };
}
