// The interview franchise: "SME Leaders: Joe Bloggs" and its equivalents.
//
// A person-led article promotes itself. The subject shares it, their employer
// links to it from their own news page, and the backlink arrives without
// anyone asking for one. That is the whole reason this exists, and it is why
// `notifiedAt` matters as much as `publishedAt` further down.
//
// The exchange is two steps, not one. A short pre-ask ("may I send you some
// questions?") converts far better than questions up front: it reads personal,
// it is two lines rather than twenty, and a yes is a commitment that roughly
// doubles the odds of the answers actually coming back.

import { sendGmail as rawSendGmail, isGmailConfigured, inboundMatching, imageAttachments } from "./gmail";
import { withGalleries, GALLERY_MIN } from "./gallery";
import { isOptedOut, processUnsubscribes } from "./unsubscribe-mail";

// Every interview mail goes through this, so the fleet-wide opt-out cannot be
// skipped by any of the seven send points below. Until 2 Nov 2026 interview
// mail never checked OutreachOptOut at all. Throwing rather than returning
// means each caller records it through the error handling it already has, and
// nothing that follows a send runs.
async function sendGmail(args) {
  const opted = await isOptedOut(args.to);
  if (opted) throw new Error(`${args.to} has opted out (${opted.domain}${opted.sourceSite ? `, via ${opted.sourceSite}` : ""}). Not sent.`);
  return rawSendGmail(args);
}
import { uploadMedia, findMediaByUrl, resolveCategory } from "./wordpress";
// House rule, already enforced on every article: no em dashes, anywhere. They
// are the clearest tell that a machine wrote the sentence, which is a bad look
// for a franchise whose whole promise is that a person did.
import { stripEmDashes } from "./drafting";

// ---------------------------------------------------------------------------
// Addresses
// ---------------------------------------------------------------------------

// How much to trust an address, worst to best. Provenance decides how the mail
// is written, not just whether to send it: a generic inbox needs a line asking
// whoever opens it to pass it on, and a published personal address does not.
export const EMAIL_SOURCES = {
  verified: "personal mailbox, confirmed live",
  published: "printed in a press release",
  site: "on the company's own website",
  pattern: "inferred from the domain",
  generic: "the company's general inbox",
  hunted: "found on the company's own site by the contact hunter",
};

// Every plausible personal address for a person at a domain, most likely
// first. These are CANDIDATES, not addresses to send to: resolveAddress()
// puts each one through a live mailbox probe and discards all but a
// confirmed hit. Nothing here is ever mailed unverified.
export function addressCandidates(personName, domain) {
  if (!domain) return [];
  const clean = String(domain).replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
  return namePairs(personName).flatMap(({ first, last }) => [
    `${first}@${clean}`,
    `${first}.${last}@${clean}`,
    `${first[0]}${last}@${clean}`,
    `${first[0]}.${last}@${clean}`,
    `${first}${last}@${clean}`,
  ]);
}

// The name has to be cleaned the way greetingName() cleans it, and for the
// same reason. A plain split on whitespace makes "Dr Mark Owen Williams" ask
// for dr@, "Wade Lyn CBE" ask for wade.cbe@, and "Ross Evans and Ashley
// Weight" ask for ross.weight@, who does not exist. All three were in the
// first batch's candidate list, so the probe spent its credits on addresses
// that could never have existed and fell through to the generic inbox looking
// like it had genuinely tried.
//
// A jointly founded business gets candidates for both founders, first named
// first. "Oli and Emily Arnold" leaves the first half no surname of its own,
// so it borrows the one at the end.
function namePairs(personName) {
  const cleaned = String(personName || "").replace(POST_NOMINALS, "").replace(/\s+/g, " ").trim();
  const people = cleaned.split(/\s+and\s+/i).map((p) => p.trim()).filter(Boolean);
  const surnames = people.map(surnameOf);
  const tail = surnames.filter(Boolean).pop() || "";
  return people
    .map((p, i) => ({ first: letters(firstNameOf(p)), last: letters(surnames[i] || tail) }))
    .filter((p) => p.first && p.last);
}

const letters = (s) => String(s || "").toLowerCase().replace(/[^a-z-]/g, "");

function surnameOf(name) {
  const words = String(name).trim().split(/\s+/).filter((w) => !HONORIFICS.has(w.toLowerCase().replace(/\./g, "")));
  return words.length >= 2 ? words[words.length - 1] : "";
}

const splitTried = (t) => String(t || "").split("\n").map((s) => s.trim().toLowerCase()).filter(Boolean);

/**
 * Pick the address to write to.
 *
 * Order of preference:
 *   1. a personal address a human published next to the person's name
 *   2. a personal mailbox `verify` confirms exists, IF a verifier is passed
 *   3. an address a human published (press inbox, then site, then generic)
 *   4. whatever `hunt` reads off the company's own website
 *   5. nothing. A guess is never sent to, at any step.
 *
 * **Neither `verify` nor `hunt` is on by default, and since 1 Sep 2026 the
 * callers pass only `hunt`.** JB's call: stop paying MillionVerifier for the
 * interview pipeline and write to the inbox a company publishes. The evidence
 * behind it is that both of the first two replies came through a shared inbox
 * while the fourteen personal mailboxes produced nothing, and that the shared
 * inbox demonstrably forwards, since Bionema's `info@` passed our mail to
 * Dr Ansari inside the hour and he answered from his own address.
 *
 * The `verify` branch is kept rather than deleted because it is the only way
 * to reach a named person directly and the argument may go the other way once
 * there is more than two replies to judge on. What it must never do is guess:
 * most small business domains are catch-all, so an invented address is
 * accepted, no bounce arrives, and the mail lands in an unread pile. Bouncing
 * proves an address is dead; NOT bouncing proves nothing, which is how the
 * original cascade reported eleven successes having reached nobody.
 */
export async function resolveAddress(target, { verify, hunt } = {}) {
  const tried = new Set(splitTried(target.triedEmails));
  // A no-reply box is never fresh, whichever branch offers it. Putting the
  // test here rather than on the hunt branch alone covers seed data too: a
  // human copying an address off a contact page can paste one just as easily.
  const fresh = (a) => a && !tried.has(a.toLowerCase()) && !NO_REPLY.test(a);

  // A published PERSONAL address outranks everything: a human put it on a
  // website next to the person's name, which is better evidence than a probe.
  if (fresh(target.publishedEmail) && !isGenericAddress(target.publishedEmail)) {
    return { email: target.publishedEmail, source: "published" };
  }

  // Track whether the probe ever actually answered. "No personal mailbox
  // exists" and "the verifier could not tell us" are completely different
  // outcomes that this function used to report identically, by quietly
  // returning the shared inbox. On 1 Sep 2026 the MillionVerifier credits ran
  // out one person into a 31 person run and the remaining thirty all fell back
  // without a word, burning their one chase on an inbox we already knew did
  // not work. Callers need to be able to stop.
  let probed = false;

  if (verify) {
    for (const addr of addressCandidates(target.personName, target.companyDomain)) {
      if (!fresh(addr)) continue;
      // Retry with a pause, because a single dropped call is not evidence of
      // anything. Without this a transient blip at the verifier silently
      // demotes a send from a personal mailbox to a shared inbox, which is the
      // exact failure this function exists to prevent, and it leaves no trace
      // saying so. Measured on batch two: run back to back over twenty people
      // the verifier dropped two or three calls a pass, and it was a different
      // two or three each time, so an immediate retry is not enough. The wait
      // is what fixes it, which points at rate limiting rather than an outage.
      const r = await verifyWithRetry(verify, addr);
      if (!r) continue; // verifier down or out of credits: fall to published
      probed = true;
      if (r.result === "ok") return { email: addr, source: "verified" };
      // invalid, catch_all and unknown all mean "do not send here". catch_all
      // is not a maybe: it is the exact case the probe cannot answer.
    }
  }

  // Asked to probe, had candidates to probe, and never got a single answer:
  // say so rather than passing a fallback off as a decision.
  const blind = Boolean(verify) && !probed && addressCandidates(target.personName, target.companyDomain).some(fresh);

  for (const [addr, source] of [
    [target.publishedEmail, "published"],
    [target.siteEmail, "site"],
    [target.genericEmail, "generic"],
  ]) {
    if (fresh(addr)) return { email: addr, source, verifierBlind: blind };
  }

  // Last resort, and since 1 Sep 2026 the usual one: read the company's own
  // site. Ranked below every hand-checked address above, because a human who
  // put an address in the seed data looked at the page and the hunter only
  // pattern matched it. Costs nothing, which is the point now that the
  // verifier is out of the picture.
  if (hunt && target.companyDomain) {
    let found;
    try {
      found = await hunt(target.companyDomain);
    } catch {
      found = null; // a site that will not load is not a verdict either
    }
    if (fresh(found?.email)) return { email: found.email, source: "hunted", verifierBlind: blind };
  }

  return blind ? { email: null, source: null, verifierBlind: true } : null;
}

/**
 * Three goes at one address, backing off, then give up and say so by returning
 * null rather than by returning a wrong answer.
 *
 * "unknown" is retried alongside a thrown error, because it is the verifier
 * saying it could not reach a conclusion, not saying the mailbox is bad. Under
 * a burst it hands back "unknown" for addresses it calls "ok" when asked
 * calmly, and treating that as a no is what quietly demoted two people to a
 * shared inbox on the 26 Aug send. "invalid" and "catch_all" are real answers
 * and are never retried.
 */
async function verifyWithRetry(verify, addr, attempts = 3) {
  for (let i = 0; i < attempts; i++) {
    try {
      const r = await verify(addr);
      if (r?.result !== "unknown") return r;
    } catch {
      // fall through to the wait
    }
    if (i < attempts - 1) await new Promise((r) => setTimeout(r, 400 * (i + 1)));
  }
  return null;
}

/**
 * Addresses that are published and useless.
 *
 * The hunter reads whatever the page prints, and plenty of sites print a
 * no-reply box in a footer or a schema block. Sending an interview request
 * there is not a long shot, it is a guaranteed nothing, and it burns the row:
 * the send is recorded, the nudge follows three days later, and the person we
 * wanted to reach never sees either. germinalamenity.com is the one that
 * caught this.
 */
export const NO_REPLY =
  /^(no-?reply|do-?not-?reply|donotreply|bounce|mailer-daemon|postmaster|unsubscribe)@/i;

const GENERIC_LOCAL = new Set([
  "info", "hello", "hi", "contact", "enquiries", "enquiry", "sales", "press",
  "pr", "media", "admin", "office", "team", "support", "mail",
]);

export function isGenericAddress(email) {
  return GENERIC_LOCAL.has(String(email || "").split("@")[0].toLowerCase());
}

/** Synchronous fallback, kept for callers with no verifier to hand. */
export function nextAddress(target) {
  const tried = new Set(splitTried(target.triedEmails));
  for (const [addr, source] of [
    [target.publishedEmail, "published"],
    [target.siteEmail, "site"],
    [target.genericEmail, "generic"],
  ]) {
    if (addr && !tried.has(addr.toLowerCase())) return { email: addr, source };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Copy
// ---------------------------------------------------------------------------

// What to put after "Hi".
//
// Naively taking the first word addresses "Dr Mark Owen Williams" as "Hi Dr,"
// and greets only Ross out of "Ross Evans and Ashley Weight". Both went out in
// a dry run before anyone noticed, which is why this is a function with its own
// rules rather than a split on whitespace.
const HONORIFICS = new Set(["dr", "mr", "mrs", "ms", "miss", "prof", "professor", "sir", "dame", "lord", "lady", "rev"]);
const POST_NOMINALS = /\b(obe|mbe|cbe|kbe|dbe|bem|qc|kc|frs|phd|ply)\b/gi;

export function greetingName(personName) {
  const cleaned = String(personName || "").replace(POST_NOMINALS, "").replace(/\s+/g, " ").trim();
  if (!cleaned) return "there";

  // A jointly founded business gets both names, or the unnamed half reads the
  // mail and sees they were an afterthought.
  const pair = cleaned.split(/\s+and\s+/i);
  if (pair.length === 2) {
    const names = pair.map((p) => firstNameOf(p)).filter(Boolean);
    if (names.length === 2) return `${names[0]} and ${names[1]}`;
  }
  return firstNameOf(cleaned) || "there";
}

function firstNameOf(name) {
  const words = String(name).trim().split(/\s+/).filter(Boolean);
  const first = words.find((w) => !HONORIFICS.has(w.toLowerCase().replace(/\./g, "")));
  return first || "";
}

/**
 * Step one. Two short paragraphs, a specific reason, and one question.
 *
 * **This is the copy that failed.** 31 of these went out on 26 Aug 2026 and
 * produced no replies, no declines and not one out-of-office. Do not reach for
 * it for a new batch. Use buildFollowUp() with `firstContact: true`, which is
 * the same approach carrying the three things this one is missing: a subject
 * naming the company, the word free in the opening lines, and the questions
 * themselves so that answering is the action rather than a thing to agree to
 * first. That version drew two replies inside 75 minutes.
 *
 * Kept because it is what 31 people actually received, and sendPreAsk() still
 * references it when reconstructing what was said to whom.
 */
export function buildPreAsk({ personName, company, newsHook, franchise, titleName, siteUrl, senderName, viaGeneric }) {
  const first = greetingName(personName);
  const lines = [
    `Hi ${first},`,
    "",
    `I'm ${senderName}, publisher of ${titleName}. We run a feature called ${franchise}, where we profile the people building Britain's best small businesses, and I'd like the next one to be you. ${newsHook}`,
    "",
    "It's all done by email: seven short questions, answered in your own words whenever suits you, and we publish a full profile with your photo.",
    "",
    "Are you happy for me to send the questions over?",
    "",
    "Best,",
    senderName,
    `Publisher, ${titleName}`,
    siteUrl || "",
  ];

  // Addressed to a shared inbox, so say so plainly at the top rather than
  // hoping whoever opens it works out that it is not for them.
  if (viaGeneric) {
    lines.splice(0, 1, `Hello,`, "", `Could this reach ${personName}? It is about featuring them in our magazine.`, "", `Hi ${first},`);
  }
  return stripEmDashes(lines.filter((l) => l !== null).join("\n"));
}

/** Step two, sent only after a yes. */
export function buildQuestionsEmail({ personName, questions, franchise, titleName, senderName }) {
  const first = greetingName(personName);
  const qs = (Array.isArray(questions) ? questions : String(questions || "").split("\n"))
    .map((q) => String(q).replace(/^\s*\d+[.)]\s*/, "").trim())
    .filter(Boolean);
  return stripEmDashes(
    [
      `Hi ${first},`,
      "",
      "Brilliant, thank you. Here are the questions. Answer them in as much or as little detail as you like, and there is no deadline.",
      "",
      ...qs.map((q, i) => `${i + 1}. ${q}`),
      "",
      "One last thing: please attach a high-res headshot you are happy for us to use. We will send you the live link as soon as it is published.",
      "",
      "Best,",
      senderName,
      `Publisher, ${titleName}`,
    ].join("\n")
  );
}

/**
 * The chase, and the correction.
 *
 * Thirty one pre-asks went out on 26 Aug and produced nothing: no replies, no
 * declines, not one out-of-office. Backlink outreach from the same mailbox in
 * the same week was answered by five companies, so the domain reaches people
 * and gets read. What was different was the mail. Every pre-ask carried the
 * same subject, "Featuring you in Smart SME", which is the exact shape of the
 * paid-feature pitch every managing director already deletes twice a week, and
 * nothing anywhere in it said the feature was free.
 *
 * So this fixes three things at once:
 *   - the subject names their company and says what is inside
 *   - the price is stated in the first two lines, because the reader's default
 *     assumption is that an invoice arrives at step two
 *   - the questions come with it, so replying IS the action rather than a
 *     thing they have to agree to first and then wait for
 *
 * Deliberately NOT sent as a reply on the original thread. Threading reads
 * more human, but it would inherit "Re: Featuring you in Smart SME" and put
 * the new framing behind the one subject line already proven to get nothing.
 *
 * firstContact is for the batch one people whose pre-ask went to a shared
 * inbox because of the name-splitting bug, and who now have a personal mailbox
 * that has never been written to. Apologising to them for an email they never
 * received would just be confusing.
 */
export function buildFollowUp({ personName, newsHook, questions, titleName, titleDescriptor, siteUrl, senderName, viaGeneric, firstContact, since = "last week" }) {
  const first = greetingName(personName);
  const qs = (Array.isArray(questions) ? questions : String(questions || "").split("\n"))
    .map((q) => String(q).replace(/^\s*\d+[.)]\s*/, "").trim())
    .filter(Boolean);

  // The descriptor is per title and MUST NOT be hardcoded. It read "a UK small
  // business title" for every title until Fleet's first batch was about to go
  // out describing The Fleet Magazine that way to nine haulage operators. With
  // nothing supplied the clause is dropped rather than guessed, because a title
  // described wrongly in its own first sentence is worse than one not described
  // at all.
  const who = titleDescriptor ? `${titleName}, ${titleDescriptor}` : titleName;
  const opening = firstContact
    ? `I'm ${senderName}, publisher of ${who}. Before you read any further: this is free, there is nothing to buy, and there is no advertising attached to it.`
    // `since` because this mail is also used to rescue the August pre-asks,
    // where "last week" would be a month out and the first thing they read.
    : `I wrote to you ${since} about featuring you in ${titleName}. I suspect it read like an advert, so let me be plain about it: this is free, there is nothing to buy, and there is no advertising attached to it.`;

  const lines = [
    `Hi ${first},`,
    "",
    opening,
    "",
    newsHook,
    "",
    "So rather than ask your permission first, here are the questions. Answer as many as you like, in your own words, whenever suits you. If you would rather not, just say so and I will not chase you again.",
    "",
    ...qs.map((q, i) => `${i + 1}. ${q}`),
    "",
    "If you have a high resolution headshot you are happy for us to use, send it with your answers. I will send you the live link the day it publishes.",
    "",
    "Best,",
    senderName,
    `Publisher, ${titleName}`,
    siteUrl || "",
  ];

  // The gatekeeper on a shared inbox is the one deciding whether to forward
  // it, so they need the price too, not just the name.
  if (viaGeneric) {
    lines.splice(0, 1, "Hello,", "", `Could this reach ${personName}? It is an invitation to be profiled in our magazine, at no cost.`, "", `Hi ${first},`);
  }
  return stripEmDashes(lines.filter((l) => l !== null).join("\n"));
}

/**
 * The nudge, seven to eight days after the questions went out.
 *
 * NOT buildFollowUp. That one opens "I wrote to you last week about featuring
 * you in X, I suspect it read like an advert", which was written to apologise
 * for the pre-ask and makes no sense to someone who already has the questions
 * sitting in their inbox. Sending it to them would read as though we had lost
 * track of our own correspondence.
 *
 * Short on purpose. The ask has already been made in full; this only has to
 * clear the two things that actually stop a reply, which are forgetting and
 * not wanting to say no.
 */
export function buildNudge({ personName, company, titleName, senderName, siteUrl }) {
  const first = greetingName(personName);
  return stripEmDashes(
    [
      `Hi ${first},`,
      "",
      `I sent some questions over last week about featuring ${company} in ${titleName}, so this is just in case it went astray.`,
      "",
      "There is no deadline and no need to answer all seven. One good answer is worth more to me than seven short ones.",
      "",
      "And if it is simply not for you, say so and I will leave you in peace. No hard feelings either way.",
      "",
      "Best,",
      senderName,
      `Publisher, ${titleName}`,
      siteUrl || "",
    ].join("\n")
  );
}

/**
 * The chase for someone who said yes and then went quiet.
 *
 * buildNudge is written for silence and opens "in case it went astray", which
 * is wrong for a person who already replied to say they were in: it reads as
 * though we had lost track of our own correspondence. These people are the
 * warmest leads in the queue, so they get the questions again and an easy way
 * out. Added 23 Sep 2026, when seven of them turned out to be sitting in the
 * queue getting no chase at all because the nudge excluded agreedAt.
 */
export function buildAgreedChase({ personName, company, questions, titleName, senderName, siteUrl }) {
  const first = greetingName(personName);
  const qs = (Array.isArray(questions) ? questions : String(questions || "").split("\n"))
    .map((q) => String(q).replace(/^\s*\d+[.)]\s*/, "").trim())
    .filter(Boolean);

  return stripEmDashes(
    [
      `Hi ${first},`,
      "",
      `You kindly said yes to an interview about ${company} for ${titleName}, and I have not heard since, which is usually a sign I have not made it easy enough. So here are the questions again, all in one place.`,
      "",
      ...qs.map((q, i) => `${i + 1}. ${q}`),
      "",
      "There is no deadline and no need to answer all of them. One good answer is worth more to me than seven short ones, and a photo of you is all we need alongside it.",
      "",
      "If it is no longer for you, just say so and I will leave you in peace. No hard feelings either way.",
      "",
      "Best,",
      senderName,
      `Publisher, ${titleName}`,
      siteUrl || "",
    ].join("\n")
  );
}

/** Names the company and says what is inside, instead of flattering them. */
export function followUpSubject(company) {
  return stripEmDashes(`Seven questions for ${company}`);
}

/**
 * Everything above the quoted original.
 *
 * Worth doing properly rather than eyeballing it, because what follows the cut
 * is our own email coming back, questions and all. Pet Remedy's answers came
 * back from Outlook with the original bolted underneath and no ">" anywhere,
 * so a naive split left 1,477 characters of our own copy in replyBody, where
 * the drafting step would have read the questions as part of the answers.
 *
 * Take the EARLIEST marker, not the first one that matches: a reply can carry
 * more than one style at once when it has been forwarded on the way.
 */
export function stripQuotedReply(text) {
  const s = String(text || "").replace(/\r\n/g, "\n");
  const markers = [
    /\n_{10,}\s*\n/,                          // Outlook's horizontal rule
    /\n-{2,}\s*Original Message\s*-{2,}/i,
    /\nOn .{0,160}\bwrote:\s*\n/,             // Gmail and Apple Mail
    /\nFrom: .+\n\s*Sent: /,                  // Outlook header block
    /\nFrom: .+\n\s*Date: /,
    /\n>{1,}\s/,                              // plain text quoting
  ];
  let cut = s.length;
  for (const m of markers) {
    const at = s.search(m);
    if (at !== -1 && at < cut) cut = at;
  }
  return s.slice(0, cut).trim();
}

export const htmlise = (text) =>
  text
    .split("\n\n")
    .map(
      (p) =>
        `<p style="margin:0 0 1em 0;font-family:Arial,sans-serif;font-size:14px;line-height:1.5;color:#111;">${p
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/\n/g, "<br>")}</p>`
    )
    .join("");

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

/** Send one pre-ask. Records the address tried whether or not it lands, so the
 *  cascade can never offer the same dead address twice. */
export async function sendPreAsk(db, target, { outreach, titleName, titleDescriptor, franchise, siteUrl, senderName, verify, hunt }) {
  const pick = await resolveAddress(target, { verify, hunt });
  // A blind probe is not a verdict. Holding the row leaves it re-runnable;
  // marking it exhausted would record "nobody to write to" as a fact when all
  // we actually know is that the verifier never answered.
  if (pick?.verifierBlind) {
    await db.interviewTarget.update({
      where: { id: target.id },
      data: { error: "Verifier gave no answer, so the address was never checked. Held." },
    });
    return { sent: false, reason: "verifier-blind" };
  }
  if (!pick?.email) {
    await db.interviewTarget.update({
      where: { id: target.id },
      data: { status: "exhausted", error: "No verified mailbox and no published address." },
    });
    return { sent: false, reason: "exhausted" };
  }

  const body = buildPreAsk({
    personName: target.personName,
    company: target.company,
    newsHook: target.newsHook,
    franchise,
    titleName,
    titleDescriptor,
    siteUrl,
    senderName,
    viaGeneric: pick.source === "generic" || pick.source === "hunted" || isGenericAddress(pick.email),
  });
  const subject = stripEmDashes(`Featuring you in ${titleName}`);

  const tried = [...splitTried(target.triedEmails), pick.email].join("\n");

  try {
    await sendGmail({ outreach, to: pick.email, toName: target.personName, subject, text: body, html: htmlise(body) });
  } catch (e) {
    await db.interviewTarget.update({
      where: { id: target.id },
      data: { status: "failed", error: String(e.message).slice(0, 400), triedEmails: tried, attempts: { increment: 1 } },
    });
    return { sent: false, reason: "send-failed", error: e.message };
  }

  await db.interviewTarget.update({
    where: { id: target.id },
    data: {
      status: "asked",
      email: pick.email,
      emailSource: pick.source,
      triedEmails: tried,
      askSubject: subject,
      askBody: body,
      askedAt: new Date(),
      error: null,
      attempts: { increment: 1 },
    },
  });
  return { sent: true, email: pick.email, source: pick.source };
}

/**
 * First contact on a NEW batch, questions and all.
 *
 * This is the shape that worked. sendPreAsk's two-step scored 0 from 31 over
 * six days; the same people, written to with the company named in the subject,
 * the price stated in the opening lines and the questions in the body, produced
 * three replies inside a day. So a new batch skips the pre-ask entirely and
 * opens where the old flow took two emails and a week to arrive.
 *
 * Uses buildFollowUp with firstContact, because that copy is already the
 * corrected version and forking a near-identical second template is how the two
 * drift apart.
 */
export async function sendQuestionsUpFront(db, target, { outreach, titleName, titleDescriptor, siteUrl, senderName, verify, hunt }) {
  const pick = await resolveAddress(target, { verify, hunt });
  if (pick?.verifierBlind) {
    await db.interviewTarget.update({
      where: { id: target.id },
      data: { error: "Verifier gave no answer, so the address was never checked. Held." },
    });
    return { sent: false, reason: "verifier-blind" };
  }
  if (!pick?.email) {
    await db.interviewTarget.update({
      where: { id: target.id },
      data: { status: "exhausted", error: "No published address found." },
    });
    return { sent: false, reason: "exhausted" };
  }

  const body = buildFollowUp({
    personName: target.personName,
    newsHook: target.newsHook,
    questions: target.questions,
    titleName,
    titleDescriptor,
    siteUrl,
    senderName,
    viaGeneric: pick.source === "generic" || pick.source === "hunted" || isGenericAddress(pick.email),
    firstContact: true,
  });
  const subject = followUpSubject(target.company);
  const tried = [...splitTried(target.triedEmails), pick.email].join("\n");

  try {
    await sendGmail({ outreach, to: pick.email, toName: target.personName, subject, text: body, html: htmlise(body) });
  } catch (e) {
    await db.interviewTarget.update({
      where: { id: target.id },
      data: { status: "failed", error: String(e.message).slice(0, 400), triedEmails: tried, attempts: { increment: 1 } },
    });
    return { sent: false, reason: "send-failed", error: e.message };
  }

  await db.interviewTarget.update({
    where: { id: target.id },
    data: {
      // "questioned", not "asked": they have the questions, so the only things
      // left to wait for are the answers or a no. The sweep's transition guard
      // reads this, and calling it "asked" would let a polite acknowledgement
      // be mistaken for a fresh yes.
      status: "questioned",
      email: pick.email,
      emailSource: pick.source,
      triedEmails: tried,
      askSubject: subject,
      askBody: body,
      askedAt: new Date(),
      questionsSentAt: new Date(),
      error: null,
      attempts: { increment: 1 },
    },
  });
  return { sent: true, email: pick.email, source: pick.source };
}

/**
 * One chase per person, ever, guarded by followUpSentAt.
 *
 * It re-resolves the address first, because the eleven people in batch one
 * were written to at a shared inbox only because addressCandidates() was
 * splitting their names wrongly. Where that now turns up a personal mailbox
 * nobody has ever written to, the mail goes there and goes as a first
 * approach, since from that person's side it is one.
 */
export async function sendFollowUp(db, target, { outreach, titleName, titleDescriptor, siteUrl, senderName, verify, hunt }) {
  if (target.followUpSentAt) return { sent: false, reason: "already-chased" };

  // Only go looking for a better address if the first one was a shared inbox.
  // resolveAddress() skips anything already in triedEmails, so on someone who
  // was reached personally it happily returns a SECOND personal address at the
  // same domain (mitchell@ after mitchell.barnes@), and we would mail one human
  // twice while telling them it was a first approach. The address of record is
  // not a reliable test on its own, because batch one recorded a generic inbox
  // as "published": ask what the address actually is instead.
  const fresh = isGenericAddress(target.email) ? await resolveAddress(target, { verify, hunt }) : null;

  // The whole point of chasing someone who only ever got the shared inbox is
  // to reach them personally this time. If the verifier could not answer, the
  // chase is worth nothing and there is exactly one of them per person, so
  // stop rather than spend it on the inbox that already failed.
  if (fresh?.verifierBlind) return { sent: false, reason: "verifier-blind" };

  const isPersonal = fresh && (fresh.source === "verified" || fresh.source === "published");
  const to = isPersonal ? fresh.email : target.email;
  if (!to) return { sent: false, reason: "no-address" };

  const viaGeneric = isGenericAddress(to);
  const body = buildFollowUp({
    personName: target.personName,
    newsHook: target.newsHook,
    questions: target.questions,
    titleName,
    titleDescriptor,
    siteUrl,
    senderName,
    viaGeneric,
    firstContact: isPersonal,
  });
  const subject = followUpSubject(target.company);

  try {
    await sendGmail({ outreach, to, toName: target.personName, subject, text: body, html: htmlise(body) });
  } catch (e) {
    await db.interviewTarget.update({
      where: { id: target.id },
      data: { error: String(e.message).slice(0, 400), attempts: { increment: 1 } },
    });
    return { sent: false, reason: "send-failed", error: e.message };
  }

  await db.interviewTarget.update({
    where: { id: target.id },
    data: {
      followUpSentAt: new Date(),
      // Only move the address of record when we actually reached somewhere
      // better. A chase to the same inbox changes nothing about provenance.
      ...(isPersonal
        ? {
            email: to,
            emailSource: fresh.source,
            triedEmails: [...splitTried(target.triedEmails), to].join("\n"),
          }
        : {}),
      error: null,
      attempts: { increment: 1 },
    },
  });
  return { sent: true, email: to, source: isPersonal ? fresh.source : target.emailSource, firstContact: isPersonal };
}

// The title's LinkedIn company page, per title, e.g.
// https://www.linkedin.com/company/gym-business-news. Only ever a URL checked
// against LinkedIn's own lookup, same rule as the theme's linkedin_url.
const LINKEDIN_PAGE_KEY = "linkedin_page_url";
// How long the "piece is live" mail waits on a queued LinkedIn post.
const LINKEDIN_WAIT_MS = 4 * 86400000;

/**
 * Where to send someone to see our LinkedIn post of their piece.
 *
 * A post published with our own token carries its real URN, which links to
 * the post itself. One sent through Make carries only a placeholder
 * (make:linkedin:<ms>), because Make answers before LinkedIn has published,
 * so the best we can give is the page's posts tab, where it sits at the top
 * on the day. Null when we have neither.
 */
export function linkedInPostLink(post, pageUrl) {
  if (/^urn:li:(share|ugcPost|activity):/.test(post?.linkedinUrn || "")) {
    return `https://www.linkedin.com/feed/update/${post.linkedinUrn}/`;
  }
  const page = String(pageUrl || "").trim().replace(/\/+$/, "");
  return /^https:\/\/www\.linkedin\.com\/company\/[^/]+$/.test(page) ? `${page}/posts/` : null;
}

/**
 * The mail that closes the loop, and the only reason the franchise pays.
 *
 * The subject and their employer are the two parties with a real motive to
 * share the piece, and neither will do it if nobody tells them it exists.
 * "Please link to us" converts near zero; a finished thing with the link and a
 * ready-made line to post converts, because it hands someone their own win
 * already written up.
 *
 * Deliberately does not chase. One ask, then silence: they gave us an hour of
 * their time for nothing and a nagging follow-up would be a poor way to repay
 * that.
 *
 * linkedInUrl, when the title's LinkedIn post of the piece is out, leads the
 * mail (JB, 23 Oct 2026): resharing our post is the easiest share there is,
 * and every reshare puts the page in front of the subject's own network.
 */
export function buildBacklinkAsk({ personName, company, titleName, url, senderName, siteUrl, linkedInUrl }) {
  const first = greetingName(personName);
  const opening = linkedInUrl
    ? [`Your interview is live, and we've just shared it on our LinkedIn page: ${linkedInUrl}`, "", `You can read it on the site here: ${url}`]
    : [`Your ${titleName} piece is live: ${url}`];
  return stripEmDashes(
    [
      `Hi ${first},`,
      "",
      ...opening,
      "",
      "Thank you for the answers. They made it an easy one to write, and it is the detail people remember rather than anything I could have written about you from the outside.",
      "",
      "Two things that would help, both of them thirty seconds:",
      "",
      `1. Share it. If it is useful, here is a line you are welcome to lift: "We spoke to ${titleName} about how we built ${company}. ${url}"`,
      `2. If you keep a news or press page, a link to it from there is genuinely valuable to us, and it is the only thing I will ask you for.`,
      "",
      "Either way, thank you for taking part.",
      "",
      "Best,",
      senderName,
      `Publisher, ${titleName}`,
      siteUrl || "",
    ].join("\n")
  );
}

/**
 * What did they actually say?
 *
 * Three outcomes look similar in an inbox and need completely different
 * handling: a yes waiting on questions, the answers themselves, and a no. The
 * franchise has already seen a fourth, an agency writing on the subject's
 * behalf, which reads as a yes and changes the address to write to.
 *
 * Haiku, because this is a short classification and the fleet's usage pool is
 * shared. Returns null when it cannot tell, and null must leave the row alone
 * rather than guess: a wrongly classified "no" would send seven questions to
 * someone who has just declined.
 */
export async function classifyReply(text, { anthropic, personName, company }) {
  if (!anthropic || !text?.trim()) return null;
  const res = await anthropic.messages.create({
    model: "claude-haiku-4-5",
    max_tokens: 200,
    system:
      "You classify replies to a magazine interview invitation. Answer with JSON only: " +
      '{"verdict":"agreed"|"answers"|"declined"|"unclear","viaAgent":true|false,"note":"<8 words"}. ' +
      '"agreed" means they are willing but have not answered the questions yet. ' +
      '"answers" means the reply itself contains their answers to the questions. ' +
      '"declined" means no, not interested, or asking to be removed. ' +
      '"unclear" for out of office, a holding reply, or anything you are not sure about. ' +
      'viaAgent is true when the writer is a PR agency or assistant acting for the subject.',
    messages: [
      {
        role: "user",
        content: `Subject of the article: ${personName} of ${company}.\n\nReply:\n${String(text).slice(0, 4000)}`,
      },
    ],
  });
  try {
    const raw = res.content.map((c) => c.text || "").join("");
    const parsed = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1));
    return ["agreed", "answers", "declined", "unclear"].includes(parsed.verdict) ? parsed : null;
  } catch {
    return null;
  }
}

// A yes answered inside a minute reads as a robot, so the questions wait.
// Randomised rather than a flat hour for the same reason: an interval that is
// always identical is itself a pattern.
export function questionDelayMinutes() {
  return 45 + Math.floor(Math.random() * 46); // 45-90
}

/** Business hours in UK local time. A yes at 11pm gets its questions at 9am. */
export function nextSendableTime(from = new Date()) {
  const uk = new Date(from.toLocaleString("en-US", { timeZone: "Europe/London" }));
  const h = uk.getHours();
  const day = uk.getDay();
  const at = new Date(from);
  if (day === 0 || day === 6) {
    at.setDate(at.getDate() + (day === 0 ? 1 : 2));
    at.setHours(9, 0, 0, 0);
    return at;
  }
  if (h < 8) { at.setHours(9, 0, 0, 0); return at; }
  if (h >= 18) { at.setDate(at.getDate() + 1); at.setHours(9, 0, 0, 0); return at; }
  return at;
}

// ---------------------------------------------------------------------------
// Reporting
// ---------------------------------------------------------------------------

export const STATUS_LABEL = {
  pending: "Ready to send",
  asked: "Asked",
  agreed: "Said yes",
  questioned: "Questions sent",
  answered: "Answers in",
  drafted: "Drafted",
  published: "Published",
  declined: "Declined",
  exhausted: "No address found",
  bounced: "Bounced",
  failed: "Held back",
};

// Counted apart from replies on purpose. "Exhausted" is not a no: nobody ever
// saw the email, and rolling it into declines would flatter the reply rate
// with people who were never actually asked.
export async function interviewStats(db, siteId) {
  const where = siteId ? { siteId } : undefined;
  const rows = await db.interviewTarget.groupBy({
    by: ["status"],
    where,
    _count: { _all: true },
  });
  const by = Object.fromEntries(rows.map((r) => [r.status, r._count._all]));
  const n = (k) => by[k] || 0;
  const asked = n("asked") + n("agreed") + n("questioned") + n("answered") + n("drafted") + n("published") + n("declined") + n("bounced");

  /*
   * "Said yes" is counted from agreedAt, NOT from status.
   *
   * It used to be `agreed + questioned + answered + drafted + published`, which
   * was right for exactly as long as the flow was two steps: under the pre-ask,
   * "questioned" could only be reached by someone who had already said yes.
   *
   * sendQuestionsUpFront() broke that on 2 Sep 2026. A new batch now lands on
   * "questioned" from the very first cold email, because they have the
   * questions, and nobody has agreed to anything. The dashboard duly reported
   * fourteen yeses across Fleet and Golf from people who had not replied at
   * all, and a reply rate to match.
   *
   * agreedAt is set only when a human actually engaged: by the sweep when it
   * classifies a reply as a yes or as answers, and never by an outbound send.
   * So it is the honest signal, and it needs no schema change.
   */
  const agreed = await db.interviewTarget.count({
    where: { ...(where || {}), OR: [{ agreedAt: { not: null } }, { status: { in: ["answered", "drafted", "published"] } }] },
  });

  return {
    total: Object.values(by).reduce((a, b) => a + b, 0),
    pending: n("pending"),
    asked,
    agreed,
    answered: n("answered") + n("drafted") + n("published"),
    published: n("published"),
    declined: n("declined"),
    unreachable: n("exhausted") + n("bounced"),
    replyRate: asked ? Math.round(((agreed + n("declined")) / asked) * 100) : null,
    winRate: asked ? Math.round((n("published") / asked) * 100) : null,
  };
}

// ---------------------------------------------------------------------------
// Drafting
// ---------------------------------------------------------------------------

/**
 * Every quote in the piece has to be something the subject actually typed.
 *
 * This is the guard that matters most in the whole file. The rest of the
 * pipeline can be wrong and cost us a reply; a fabricated quote attributed to a
 * named real person under the masthead is a different category of mistake.
 * Whitespace and smart quotes are normalised because a model will tidy those
 * without being asked, and that is not the same as inventing words.
 */
const normalise = (s) =>
  String(s || "")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

export function quoteIsVerbatim(quote, source) {
  const q = normalise(quote).replace(/[.,;:!?]+$/, "");
  if (q.length < 15) return false;
  return normalise(source).includes(q);
}

/**
 * Turn seven answers into the locked article format, as a WordPress DRAFT.
 *
 * Deliberately stops at draft. Publishing an unread, machine-written article
 * about a named real person is the one step in this chain that cannot be taken
 * back, so a human keeps it. Everything up to that point is now automatic.
 */
export async function draftInterviewArticle(site, target, { db, anthropic, wp, franchise, siteUrl, houseStyle, publish, makeArticle }) {
  if (!target.replyBody) return { drafted: false, reason: "no answers" };
  if (target.articleId) return { drafted: false, reason: "already drafted" };

  const asked = String(target.questions || "").split("\n").filter(Boolean);
  const res = await anthropic.messages.create({
    model: "claude-sonnet-5",
    // The answers are copied out in full now, not summarised, so the reply is
    // several times longer than the old feature format; 4000 truncated it.
    max_tokens: 12000,
    system:
      `${houseStyle || ""}\n\n` +
      // A Q&A, not a feature with a bubble per answer. Until 5 Oct 2026 every
      // quote was a speech bubble, and team feedback found a piece with a dozen
      // of them harder to read than a plain Q&A: bold questions, the answers in
      // the subject's words, and two or three bubbles for the lines worth
      // pulling out. The answers are theirs, so they are copied, not written.
      "You are laying out one instalment of a recurring interview franchise as a Q&A. The subject answered questions by email and those answers are the only original material on the page.\n\n" +
      "Rules that are not negotiable:\n" +
      "- Every string in `answer` and `pullQuotes` MUST be copied character for character from the subject's answers. You may leave out sentences, and split a long answer into paragraphs at sentence boundaries, but never tidy, reword, merge two answers or write anything they did not type.\n" +
      "- `question` is the question as asked. You may tighten its wording for print but not change what it asks.\n" +
      "- Leave out a question whose answer is thin or repeats another. Five to seven questions is right.\n" +
      "- `pullQuotes`: the two or three most striking single lines in the answers, each 10 to 35 words, each also present in its answer.\n" +
      "- Never state a fact that is not in the answers or the brief. No founding years, no turnover, no employee counts, no awards you were not told about.\n" +
      "- `standfirst`: one or two flowing sentences, 25 to 45 words, that tease the piece and make the reader want it. Never a run of short clipped sentences.\n" +
      "- `intro`: one or two short paragraphs introducing the person and why they are worth hearing from.\n" +
      "- No em dashes or en dashes anywhere.\n" +
      "- UK spelling.\n" +
      "- The headline names the person and says what the piece is about. Do not include the franchise name; it is added separately.\n\n" +
      "Reply with JSON only:\n" +
      '{"headline":"","standfirst":"","metaDesc":"","keyphrase":"","sector":"two or three words",' +
      '"based":"the town and county the company operates from, ONLY if the answers or their signature say so, otherwise an empty string",' +
      '"companyBlurb":"40 to 60 words on what the company does and who buys from it",' +
      '"intro":[""],"qa":[{"question":"","answer":["",""]}],"pullQuotes":["",""]}',
    messages: [
      {
        role: "user",
        content:
          `Franchise: ${franchise}\nSubject: ${target.personName}, ${target.personRole || ""}\n` +
          `Company: ${target.company}\nWhy we approached them: ${target.newsHook}\n\n` +
          `Questions asked:\n${asked.map((q, i) => `${i + 1}. ${q}`).join("\n")}\n\n` +
          `Their answers, verbatim:\n${String(target.replyBody).slice(0, 30000)}`,
      },
    ],
  });

  let plan;
  try {
    const raw = res.content.map((c) => c.text || "").join("");
    plan = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1));
  } catch {
    return { drafted: false, reason: "model did not return usable JSON" };
  }

  // Drop any answer paragraph or pull quote that is not actually theirs, and
  // say how many went. A question left with no answer goes with it.
  let dropped = 0;
  const theirs = (t) => {
    const n = normalise(t).replace(/[.,;:!?]+$/, "");
    return n.length > 0 && normalise(target.replyBody).includes(n);
  };
  const qa = (plan.qa || [])
    .map((item) => {
      const answer = (item.answer || []).filter((p) => {
        if (theirs(p)) return true;
        dropped++;
        return false;
      });
      return { question: item.question, answer };
    })
    .filter((item) => item.question && item.answer.length);
  const pulls = (plan.pullQuotes || []).filter((q) => {
    if (quoteIsVerbatim(q, target.replyBody)) return true;
    dropped++;
    return false;
  }).slice(0, 3);
  if (!qa.length) return { drafted: false, reason: "no answer survived the verbatim check" };

  // No standalone pull-quote block. Every pull line has to be verbatim from an
  // answer, and now that the answers themselves are bubbles a second bubble
  // repeating one of their sentences printed the same words twice, sometimes on
  // the wrong side of the next question. Tim May's piece had three of them.
  // `pulls` is still read, below, to pick which answer leads the page.
  const normalised = (t) => normalise(t).replace(/[.,;:!?]+$/, "");
  const leads = new Set(pulls.map(normalised));

  const esc = (t) => String(t || "").replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const body = stripEmDashes(
    [
      `<section class="interview-company">`,
      `<div class="interview-company-head"><h2>Who are ${esc(target.company)}?</h2></div>`,
      `<p>${esc(plan.companyBlurb)}</p>`,
      `<dl>` +
        [
          ["Company", esc(target.company)],
          ["Website", target.companyDomain ? `<a href="https://${target.companyDomain}/">${esc(target.companyDomain)}</a>` : ""],
          ["Sector", esc(plan.sector)],
          ["Based", esc(plan.based)],
        ]
          .filter(([, v]) => v)
          .map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`)
          .join("") +
        `</dl>`,
      `</section>`,
      `<p><strong>${esc(plan.standfirst)}</strong></p>`,
      ...(plan.intro || []).map((p) => `<p>${esc(p)}</p>`),
      ...qa.flatMap((item) => {
        // Every answer in a speech bubble, however short it is. A plain
        // paragraph is indistinguishable from the intro we wrote ourselves, so
        // a reader cannot tell whose words they are reading, and the one-line
        // answers suffer worst. The theme moved the bubble onto the base
        // .interview-quote class fleet wide on 13 Oct 2026; this was the half
        // that never followed, so the markup kept asking for the thin rule JB
        // had already rejected. One bubble per answer rather than one per
        // paragraph, so a long answer still reads as one thing said.
        //
        // --pull is now what its CSS says it is, the same bubble in display
        // type, used where a whole short answer is one of the striking lines.
        const lead = item.answer.length === 1 && leads.has(normalised(item.answer[0]));
        return [
          `<p class="interview-q"><strong>${esc(item.question)}</strong></p>`,
          `<blockquote class="wp-block-quote interview-quote${lead ? " interview-quote--pull" : ""}">` +
            item.answer.map((p) => `<p>${esc(p)}</p>`).join("") +
            `</blockquote>`,
        ];
      }),
      `<p><em>${esc(franchise)} profiles the people behind the businesses we cover. Answers have been lightly edited for punctuation only.</em></p>`,
    ]
      .filter(Boolean)
      .join("\n\n")
  );

  // Any pictures that came with the answers, as strips of three above the
  // questions, and the key is cleared so a redraft cannot double them up.
  // Headshot excluded: it is the lead image, set further down.
  let withPictures = body;
  try {
    const picsRow = await db.engineSetting.findUnique({ where: { key: picsKey(target.id) } });
    const pics = picsRow ? JSON.parse(picsRow.value || "[]") : [];
    if (pics.length >= GALLERY_MIN) {
      withPictures = withGalleries(body, pics, { credit: `Images: ${target.company}` });
      await db.engineSetting.delete({ where: { key: picsKey(target.id) } }).catch(() => {});
    }
  } catch (e) {
    console.warn(`[interviews] picture strips skipped: ${String(e.message).slice(0, 120)}`);
  }

  // An optional per-title glyph on the franchise eyebrow.
  //
  // Deliberately NOT part of the franchise name, because that same string
  // opens every approach email this franchise sends. An emoji in a cold
  // subject line reads as marketing rather than as an editor writing to you,
  // and the franchise depends on the opposite impression.
  const emojiRow = await db.engineSetting.findUnique({ where: { key: EMOJI_KEY } });
  const eyebrow = [String(emojiRow?.value || "").trim(), franchise].filter(Boolean).join(" ");

  const title = stripEmDashes(`<span class="franchise-eyebrow">${eyebrow}${/ with$/i.test(franchise) ? "" : ":"}</span> ${plan.headline}`);
  const plainTitle = stripEmDashes(`${eyebrow}${/ with$/i.test(franchise) ? "" : ":"} ${plan.headline}`);

  // The permalink, built from the words rather than the decorated title.
  //
  // WordPress derives the slug from post_title, and post_title carries the
  // eyebrow markup and, on titles that set one, an emoji. The first piece
  // published this way landed on a percent-encoded truck at the front of
  // its URL, which is unshareable and looks broken in a search result.
  // Deriving it here lets the title stay as decorated as the franchise likes.
  const slug = plainTitle
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 90)
    .replace(/-+$/g, "");

  // The photograph they were asked for.
  //
  // The pre-ask promises "we publish a full profile with your photo" and asks
  // for a high-res headshot. Subjects send one, the sweep now files it, and
  // until this existed nothing read it back: every instalment published with
  // no picture of the person it is about, against a promise made in writing.
  let featuredMediaId = null;
  if (target.headshotUrl) {
    try {
      featuredMediaId = await findMediaByUrl(wp, target.headshotUrl);
    } catch {
      featuredMediaId = null;
    }
  }

  // Without this the post lands in Uncategorised. The category was written to
  // the Article row and never to WordPress, so the app and the site disagreed
  // about where every interview lived. That is the same taxonomy split that put
  // a whole batch of Fleet's launch articles in Uncategorised.
  let categoryId = null;
  try {
    categoryId = await resolveCategory(wp, "Case Studies");
  } catch {
    categoryId = null;
  }

  const post = await publish(wp, {
    title,
    slug,
    body: withPictures,
    status: "draft",
    featuredMediaId,
    categoryId,
    keyphrase: plan.keyphrase,
    metaDesc: plan.metaDesc,
  });

  const article = await makeArticle({
    siteId: site.id,
    title: plainTitle,
    type: "case_study",
    status: "review",
    body: withPictures,
    wpPostId: post.id,
    keyphrase: plan.keyphrase,
    metaDesc: plan.metaDesc,
    category: "Case Studies",
  });

  await db.interviewTarget.update({
    where: { id: target.id },
    data: {
      status: "drafted",
      articleId: article.id,
      // No publishedUrl and no publishedAt: it is not published, and the
      // backlink ask keys off publishedAt so setting it here would email the
      // subject a link to something nobody can read.
      error: dropped ? `${dropped} quote(s) dropped as not verbatim` : null,
    },
  });

  return { drafted: true, wpPostId: post.id, quotesDropped: dropped, title: plainTitle };
}

// ---------------------------------------------------------------------------
// The sweep
// ---------------------------------------------------------------------------

// Opens `error` on an answered row the drafter could not use. Such a row is
// left for a person and never tried again: on 17 Dec 2026 four of them, the
// oldest from October, were being sent to the model on every turn. Clear the
// field to have it tried again.
const NEEDS_PERSON = "Needs a person: ";

/** Why an answered interview is waiting on somebody, or null if it is not. */
export function needsPerson(target) {
  if (target?.status !== "answered" || target.articleId) return null;
  return target.error?.startsWith(NEEDS_PERSON) ? target.error.slice(NEEDS_PERSON.length) : null;
}

const FRANCHISE_KEY = "interview_franchise";
const EMOJI_KEY = "interview_franchise_emoji";
const DESCRIPTOR_KEY = "interview_title_descriptor";
const HANDLED_KEY = "interview_handled_ids";
// Pictures that came with the answers, waiting for the drafter. One row per
// target, cleared the moment the strips are built.
const picsKey = (targetId) => `interview_pics:${targetId}`;

/** What a reply is allowed to do to a row, given where the row already is. */
const ALLOWED_TRANSITIONS = {
  asked: new Set(["agreed", "answers", "declined"]),
  questioned: new Set(["answers", "declined"]),
};

/** Stable per row, so the same person always waits the same time and a retried
 *  tick does not reshuffle the queue. 45 to 90 minutes, as before. */
function hashOf(id) {
  let h = 0;
  for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h;
}

function delayMinutesFor(id) {
  return 45 + (hashOf(id) % 46);
}

/** Lowercase words separated by single spaces, so names compare whole words. */
const nameWords = (s) =>
  String(s || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Which target is this reply about? Subject first, because "Seven questions
 *  for Pet Remedy" names the company outright. Then the address, then the
 *  domain, which is what catches a colleague answering from the same company.
 *
 *  The company has to appear in the subject as whole words, and the longest
 *  name wins. Until 22 Dec 2026 this was a plain substring test, so "Re: Seven
 *  questions for AbFabFit Club" matched the Fit Club row: Jaine Alderson's
 *  answers were drafted as an article about Puneet Walia. */
export function matchTarget(msg, rows) {
  const subject = ` ${nameWords(msg.subject)} `;
  const byCompany = rows
    .filter((r) => nameWords(r.company) && subject.includes(` ${nameWords(r.company)} `))
    .sort((a, b) => nameWords(b.company).length - nameWords(a.company).length)[0];
  if (byCompany) return byCompany;
  const byAddress = rows.find((r) => r.email && r.email.toLowerCase() === msg.fromEmail);
  if (byAddress) return byAddress;
  const domain = msg.fromEmail.split("@")[1];
  if (!domain) return null;
  return rows.find((r) => r.companyDomain && r.companyDomain.replace(/^www\./, "") === domain) || null;
}

/**
 * One tick of the interview franchise for one title.
 *
 * Reads the inbox, moves rows to match what people actually said, sends the
 * questions to anyone who has said yes and waited long enough, and asks for the
 * backlink a day after a piece goes live.
 *
 * **It does not publish.** Everything here is a templated mail to someone who
 * has already opted in, or a database status. Putting an unread, machine
 * written article about a named real person live under the masthead is the one
 * step in this chain that cannot be taken back, and it stays with a human.
 */
export async function runInterviewSweep(
  site,
  { db, creds, anthropic, siteUrl, draft, now = new Date(), maxSends = 5, foreignAddresses = [] }
) {
  const outreach = creds?.outreach;
  if (!isGmailConfigured(outreach)) return { skipped: "gmail not configured" };

  const franchiseRow = await db.engineSetting.findUnique({ where: { key: FRANCHISE_KEY } });
  const franchise = franchiseRow?.value || "SME Leaders";
  const descriptorRow = await db.engineSetting.findUnique({ where: { key: DESCRIPTOR_KEY } });
  const titleDescriptor = descriptorRow?.value || null;
  const titleName = site.name;
  const senderName = outreach?.fromName || "";
  const opts = { outreach, titleName, titleDescriptor, franchise, siteUrl, senderName };
  const out = { franchise, agreed: 0, answered: 0, declined: 0, unclear: 0, questionsSent: 0, drafted: 0, nudges: 0, backlinkAsks: 0, notes: [] };

  // siteId on every query in this sweep, spelled out, even though forSite() now
  // scopes InterviewTarget too (lib/prisma.js). It did not until 14 Sep 2026, and a
  // second guard costs nothing here. Without either, each title's
  // sweep worked the whole fleet's queue under its own name: on 14 Sep 2026
  // Airport Business Magazine chased two Smart SME founders and a golf club, and
  // Smart SME chased a Barbering Business interviewee.
  const mine = { siteId: site.id };

  // ---- 0. mailto unsubscribes ----
  // Before anything else, so a person who unsubscribed since the last tick is
  // declined before this tick can chase them. Isolated: a Gmail hiccup here
  // must not cost the rest of the sweep.
  try {
    const unsub = await processUnsubscribes(site, { db, outreach, foreignAddresses });
    const fresh = (unsub.found || []).filter((f) => !f.alreadyOptedOut);
    out.unsubscribed = fresh.length;
    for (const f of fresh) out.notes.push(`unsubscribed: ${f.from}${f.declines.length ? ` (declined ${f.declines.length})` : ""}`);
  } catch (e) {
    out.notes.push(`unsubscribe check failed: ${String(e.message).slice(0, 80)}`);
  }

  // ---- 1. what came back ----
  const open = await db.interviewTarget.findMany({ where: { ...mine, status: { in: ["asked", "questioned"] } } });
  if (open.length) {
    const handledRow = await db.engineSetting.findUnique({ where: { key: HANDLED_KEY } });
    const handled = new Set(JSON.parse(handledRow?.value || "[]"));

    // Since 8 Sep 2026 the other four titles forward a copy of everything into
    // jb@smartsme.co.uk, which is not some third mailbox but Smart SME's own.
    // So SME's sweep now sees Golf's and Barbering's interview replies sitting
    // in its inbox, reads them by subject like any other, and reports them as
    // unmatched. Harmless while no two titles chase the same company, and a
    // Golf interview drafted into Smart SME the day they do.
    //
    // Both directions, and the second one is not obvious. A reply is addressed
    // to the title that wrote to it, so `-to:` covers the inbound copies. But
    // `-from:me` only means this mailbox's own address, so the four other
    // titles' SENT asks — every one of them now sitting in here after the
    // history import — sail straight through it. Hence `-from:` as well.
    const notForUs = foreignAddresses
      .filter((a) => a && a.toLowerCase() !== outreach?.fromEmail?.toLowerCase())
      .map((a) => `-to:${a} -from:${a}`)
      .join(" ");

    const mail = await inboundMatching(
      outreach,
      `-from:me newer_than:21d (subject:"Seven questions for" OR subject:"Featuring you in") ${notForUs}`.trim(),
      25
    );

    for (const msg of mail) {
      if (handled.has(msg.id)) continue;
      const target = matchTarget(msg, open);
      if (!target) { out.notes.push(`unmatched: ${msg.subject.slice(0, 40)}`); continue; }

      const verdict = await classifyReply(stripQuotedReply(msg.body), {
        anthropic, personName: target.personName, company: target.company,
      });
      handled.add(msg.id);
      // Only a confident read moves anyone. An out of office or a holding
      // reply must not be mistaken for a yes, and a misread "no" would send
      // seven questions to someone who has just declined.
      if (!verdict || verdict.verdict === "unclear") { out.unclear++; continue; }

      // The queue only ever moves forwards. Caught on the first live run: the
      // sweep read the yes that had ALREADY been acted on and walked two people
      // who were waiting to answer back to "agreed", which is a queue that
      // re-asks people questions they are in the middle of answering. Once the
      // questions are out, the only things that can move a row are the answers
      // themselves or a no.
      if (!ALLOWED_TRANSITIONS[target.status]?.has(verdict.verdict)) {
        out.notes.push(`${target.company}: ${verdict.verdict} ignored, already ${target.status}`);
        continue;
      }

      // Stored whole. This was cut at 8,000 characters while the drafter reads
      // up to 30,000, and Penny Joyner-Platt's answers ran to about 9,700, so
      // her draft was written without the end of her last answer. Worse, the
      // quote check verifies against this field, so a genuine quote from the
      // cut-off part is discarded as unverifiable. The cap is only a backstop
      // against a pasted document, not a budget.
      const data = { replyBody: stripQuotedReply(msg.body).slice(0, 60000) };
      if (verdict.verdict === "declined") {
        Object.assign(data, { status: "declined", declinedAt: msg.date || now });
        out.declined++;
      } else if (verdict.verdict === "answers") {
        Object.assign(data, { status: "answered", answeredAt: msg.date || now, agreedAt: target.agreedAt || msg.date || now });
        out.answered++;
        // File the headshot they were asked for.
        //
        // This is the only point in the pipeline that still knows which
        // message the answers arrived in, and the attachment is reachable
        // only from that message, so it cannot wait until drafting. Failure
        // is swallowed on purpose: a missing picture must never cost us the
        // answers themselves.
        try {
          const wpCred = creds?.wordpress;
          const shots = wpCred ? await imageAttachments(outreach, msg.id) : [];
          if (shots[0]) {
            const credit = target.personName + ", " + (target.personRole || target.company);
            const media = await uploadMedia(wpCred, {
              data: shots[0].data,
              contentType: shots[0].contentType,
              filename: shots[0].filename,
              alt: credit,
              caption: credit + ". Picture: supplied",
              lead: true,
            });
            if (media?.url) {
              data.headshotUrl = media.url;
              out.notes.push(target.company + ": headshot saved");
            }
          }

          // Everything else they attached, if there is enough of it to run as
          // strips of three through the piece (JB, 11 November 2026, in
          // docs/article-galleries.md). Uploaded here for the same reason the
          // headshot is: this is the last point that knows which message the
          // pictures came in on. The ids wait in EngineSetting until the
          // drafter builds the body, because InterviewTarget has one picture
          // field and this is a set.
          const rest = shots.slice(1, 1 + 9);
          if (wpCred && rest.length >= GALLERY_MIN) {
            const saved = [];
            for (const [i, shot] of rest.entries()) {
              const alt = `${target.company} photograph ${i + 1}, supplied`;
              const m = await uploadMedia(wpCred, {
                data: shot.data,
                contentType: shot.contentType,
                filename: shot.filename,
                alt,
              }).catch(() => null);
              if (m?.id && m?.url) saved.push({ id: m.id, url: m.url, alt, caption: "" });
            }
            if (saved.length >= GALLERY_MIN) {
              await db.engineSetting.upsert({
                where: { key: picsKey(target.id) },
                create: { key: picsKey(target.id), value: JSON.stringify(saved) },
                update: { value: JSON.stringify(saved) },
              });
              out.notes.push(`${target.company}: ${saved.length} pictures saved for the strips`);
            }
          }
        } catch (e) {
          out.notes.push(target.company + ": headshot not saved, " + String(e.message).slice(0, 60));
        }
      } else {
        Object.assign(data, { status: "agreed", agreedAt: msg.date || now });
        out.agreed++;
      }
      // An agency or an assistant answering changes who we write to next.
      if (verdict.viaAgent && msg.fromEmail && msg.fromEmail !== target.email) {
        Object.assign(data, {
          email: msg.fromEmail,
          emailSource: "published",
          triedEmails: [target.triedEmails, msg.fromEmail].filter(Boolean).join("\n"),
        });
        out.notes.push(`${target.company} via ${msg.fromEmail}`);
      }
      await db.interviewTarget.update({ where: { id: target.id }, data });
    }

    await db.engineSetting.upsert({
      where: { key: HANDLED_KEY },
      create: { key: HANDLED_KEY, value: JSON.stringify([...handled].slice(-200)) },
      update: { value: JSON.stringify([...handled].slice(-200)) },
    });
  }

  // ---- 2. questions, to anyone who said yes and has waited ----
  const agreed = await db.interviewTarget.findMany({ where: { ...mine, status: "agreed", questionsSentAt: null } });
  for (const t of agreed) {
    if (out.questionsSent >= maxSends) break;
    const due = new Date((t.agreedAt || now).getTime() + delayMinutesFor(t.id) * 60000);
    if (now < due || now < nextSendableTime(due)) continue;
    const body = buildQuestionsEmail({ personName: t.personName, questions: t.questions, franchise, titleName, senderName });
    try {
      await sendGmail({ outreach, to: t.email, toName: t.personName, subject: stripEmDashes(`Re: Seven questions for ${t.company}`), text: body, html: htmlise(body) });
      await db.interviewTarget.update({ where: { id: t.id }, data: { status: "questioned", questionsSentAt: now } });
      out.questionsSent++;
    } catch (e) {
      await db.interviewTarget.update({ where: { id: t.id }, data: { error: String(e.message).slice(0, 300) } });
    }
  }

  // ---- 2b. the nudge, for anyone sitting on the questions ----
  //
  // JB's timing, 23 Sep 2026: seven days, up from the three to four it ran at
  // until then. Randomised per row off the id so the whole batch does not chase
  // on the same morning, which is the pattern that made the first send read as
  // a mailshot. followUpSentAt guards it to exactly one.
  //
  // People who said yes and then went quiet are chased too, in their own words
  // (buildAgreedChase), not with the silence nudge. They used to be excluded
  // altogether, on the reasoning that the nudge copy would read wrongly to
  // them, and the consequence was that the warmest leads in the whole queue
  // were the only ones nobody ever chased: on 23 Sep 2026 seven were sitting
  // there, two of them three weeks silent after saying yes.
  const waiting = await db.interviewTarget.findMany({
    where: { ...mine, status: "questioned", followUpSentAt: null, questionsSentAt: { not: null } },
  });
  for (const t of waiting) {
    if (out.nudges >= maxSends) break;
    const days = 7 + (hashOf(t.id) % 2); // 7 or 8
    const due = new Date(t.questionsSentAt.getTime() + days * 86400000);
    if (now < due || now < nextSendableTime(due)) continue;
    const body = t.agreedAt
      ? buildAgreedChase({ personName: t.personName, company: t.company, questions: t.questions, titleName, senderName, siteUrl })
      : buildNudge({ personName: t.personName, company: t.company, titleName, senderName, siteUrl });
    try {
      await sendGmail({
        outreach, to: t.email, toName: t.personName,
        subject: stripEmDashes(`Re: ${followUpSubject(t.company)}`),
        text: body, html: htmlise(body),
      });
      await db.interviewTarget.update({ where: { id: t.id }, data: { followUpSentAt: now } });
      out.nudges++;
    } catch (e) {
      await db.interviewTarget.update({ where: { id: t.id }, data: { error: String(e.message).slice(0, 300) } });
    }
  }

  // ---- 2c. old pre-asks that never got the questions ----
  //
  // The August batch asked permission first and 31 people ignored it. Sending
  // the questions up front is what has worked since, and these rows already
  // carry their seven questions and a checked address, so they get that mail
  // rather than sitting at "asked" forever. Until 23 Sep 2026 nothing in the
  // sweep touched them: 28 rows, one of them a month old.
  const preAsked = await db.interviewTarget.findMany({
    where: { ...mine, status: "asked", questionsSentAt: null, askedAt: { not: null }, email: { not: null } },
  });
  for (const t of preAsked) {
    if (out.questionsSent >= maxSends) break;
    const age = (now - t.askedAt) / 86400000;
    if (age < 7 || !String(t.questions || "").trim()) continue;
    const body = buildFollowUp({
      personName: t.personName,
      newsHook: t.newsHook,
      questions: t.questions,
      titleName,
      titleDescriptor,
      siteUrl,
      senderName,
      viaGeneric: isGenericAddress(t.email),
      firstContact: false,
      since: age > 13 ? "a few weeks ago" : "last week",
    });
    try {
      await sendGmail({ outreach, to: t.email, toName: t.personName, subject: followUpSubject(t.company), text: body, html: htmlise(body) });
      await db.interviewTarget.update({
        where: { id: t.id },
        data: { status: "questioned", askBody: body, questionsSentAt: now, error: null },
      });
      out.questionsSent++;
    } catch (e) {
      await db.interviewTarget.update({ where: { id: t.id }, data: { error: String(e.message).slice(0, 300) } });
    }
  }

  // ---- 3. draft anyone whose answers have arrived ----
  if (draft) {
    const answered = await db.interviewTarget.findMany({ where: { ...mine, status: "answered", articleId: null } });
    for (const t of answered.filter((a) => !needsPerson(a)).slice(0, 2)) {
      try {
        const r = await draft(t, { franchise });
        if (r.deferred) {
          // Another title has had this run's write-up. Nothing was tried.
          out.notes.push(`${t.company} waits for a later run`);
        } else if (r.drafted) {
          out.drafted++;
          out.notes.push(`drafted ${t.company}${r.quotesDropped ? `, ${r.quotesDropped} quote(s) dropped` : ""}`);
        } else {
          // Anything already noted on the row is kept after the reason.
          await db.interviewTarget.update({
            where: { id: t.id },
            data: { error: `${NEEDS_PERSON}${r.reason}${t.error ? `. ${t.error}` : ""}`.slice(0, 300) },
          });
          out.notes.push(`draft skipped for ${t.company}: ${r.reason}`);
        }
      } catch (e) {
        await db.interviewTarget.update({ where: { id: t.id }, data: { error: String(e.message).slice(0, 300) } });
        out.notes.push(`draft failed for ${t.company}`);
      }
    }
  }

  // ---- 4. the backlink ask, a day after it went live ----
  const live = await db.interviewTarget.findMany({
    where: { ...mine, status: "published", notifiedAt: null, publishedUrl: { not: null } },
  });
  const pageRow = live.length ? await db.engineSetting.findUnique({ where: { key: LINKEDIN_PAGE_KEY } }) : null;
  for (const t of live) {
    if (out.backlinkAsks >= maxSends) break;
    if (!t.publishedAt || now - t.publishedAt < 86400000) continue;
    if (now < nextSendableTime(now)) continue;
    // Hold the mail for the piece's LinkedIn post, so it can lead with it.
    // A post still queued gets LINKEDIN_WAIT_MS; after that the mail goes
    // without the line rather than not at all.
    const liPost = await db.linkedInPost.findFirst({
      where: { ...mine, OR: [...(t.articleId ? [{ articleId: t.articleId }] : []), { sourceUrl: t.publishedUrl }] },
      orderBy: { createdAt: "desc" },
    });
    if (liPost && liPost.status !== "posted" && now - t.publishedAt < LINKEDIN_WAIT_MS) continue;
    const linkedInUrl = liPost?.status === "posted" ? linkedInPostLink(liPost, pageRow?.value) : null;
    const body = buildBacklinkAsk({ personName: t.personName, company: t.company, titleName, url: t.publishedUrl, senderName, siteUrl, linkedInUrl });
    try {
      await sendGmail({ outreach, to: t.email, toName: t.personName, subject: stripEmDashes(`Your ${titleName} piece is live`), text: body, html: htmlise(body) });
      await db.interviewTarget.update({ where: { id: t.id }, data: { notifiedAt: now } });
      out.backlinkAsks++;
    } catch (e) {
      await db.interviewTarget.update({ where: { id: t.id }, data: { error: String(e.message).slice(0, 300) } });
    }
  }

  return out;
}

export function interviewSetupHint(creds) {
  if (!isGmailConfigured(creds?.outreach)) return "Sending is not configured for this title yet.";
  return null;
}
