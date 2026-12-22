// The press log's fixed vocabulary: stages and reason codes, and how the desk's
// own words map onto them. Pure, no imports, so the page, the desk, the
// backfill script and the tests all read the same table.
//
// The desk has always written its reasons as free text ("off-topic (3/10):
// a consumer car launch"). That text is kept, as the detail; the code is what
// the PR tab filters and counts on, and what a weekly digest will total.
// docs/pr-pipeline-spec.md, section B3.

export const STAGES = [
  { key: "received", label: "Received" },
  { key: "parsed", label: "Parsed" },
  { key: "triaged", label: "Triaged" },
  { key: "rejected", label: "Rejected" },
  { key: "pitch_lead", label: "Pitch lead" },
  { key: "queued", label: "Queued" },
  { key: "published", label: "Published" },
];
export const STAGE_LABEL = Object.fromEntries(STAGES.map((s) => [s.key, s.label]));

export const REASONS = [
  { key: "off_topic", label: "Off-topic for this title" },
  { key: "too_salesy", label: "Too salesy / advertising" },
  { key: "not_a_release", label: "Not a release" },
  { key: "no_news", label: "No news, not useful enough" },
  { key: "duplicate", label: "Duplicate of another copy" },
  { key: "already_covered", label: "Already covered" },
  { key: "too_thin", label: "Too thin" },
  { key: "unreadable", label: "Attachment unreadable" },
  { key: "no_usable_image", label: "No usable image" },
  { key: "not_uk", label: "Not UK relevant" },
  { key: "embargo_problem", label: "Embargo problem" },
  { key: "stale", label: "Arrived too late" },
  { key: "internal", label: "From our own staff" },
  { key: "gmail_filter", label: "Not picked up by the press filter" },
  { key: "other", label: "Other" },
];
export const REASON_LABEL = Object.fromEntries(REASONS.map((r) => [r.key, r.label]));
export const REASON_KEYS = new Set(REASONS.map((r) => r.key));

// Hold codes: a queued release waiting on something.
export const HOLD_LABEL = {
  embargo: "Waiting on the embargo",
  embargo_unclear: "Embargo time unclear",
  qa: "Held by the checks",
  image: "Needs an image",
  pitch: "Pitched piece needs a look",
  error: "The desk hit an error",
};

/**
 * The reason code for one of the desk's skip lines. Order matters: the first
 * match wins, and "comment with advertising intent" must read as salesy
 * before "comment off-topic" could read as off-topic.
 */
export function reasonCodeFor(text) {
  const s = String(text || "").toLowerCase().trim();
  if (!s) return "other";
  const rules = [
    [/advertising|commercial|sponsor|paid|media pack|salesy|promotional/, "too_salesy"],
    [/earlier copy of this release|already covered by |another run is publishing|duplicate|already waiting on a piece/, "duplicate"],
    [/already covered on /, "already_covered"],
    [/attached document could not be read|unreadable|behind a google link/, "unreadable"],
    [/too little text/, "too_thin"],
    [/embargo/, "embargo_problem"],
    [/off-topic|off topic|too far off-topic/, "off_topic"],
    [/no news in it|not useful enough/, "no_news"],
    [/not a release|not the piece|a question, not the piece|bulk mailing|nobody to ask/, "not_a_release"],
    [/no usable picture|no photo of|no usable image/, "no_usable_image"],
    [/not uk|outside the uk/, "not_uk"],
    [/over 72|too old|stale|arrived too late/, "stale"],
    [/our own|colleague|internal/, "internal"],
    [/press filter|topics\/press/, "gmail_filter"],
  ];
  for (const [re, code] of rules) if (re.test(s)) return code;
  return "other";
}

/** Which hold a "held: ..." line from the desk is. */
export function holdCodeFor(text) {
  const s = String(text || "").toLowerCase();
  if (/embargo/.test(s)) return "embargo_unclear";
  if (/picture|photo|image/.test(s)) return "image";
  if (/pitched piece|now want something commercial|not the piece|a question|to be the piece|behind a google link|replied in this thread by hand/.test(s)) return "pitch";
  return "qa";
}

/**
 * Where a processRelease result leaves the release. Returns null for results
 * that say nothing new about it ("already claimed").
 *
 *   { stage, reasonCode?, reasonDetail?, holdCode?, liveUrl?, articleId? }
 */
export function outcomeFromResult(r) {
  if (!r) return null;
  if (r.skipped === "already claimed" || r.free) return null;
  if (r.error) return { stage: null, holdCode: "error", reasonDetail: String(r.error).slice(0, 300) };
  if (r.published) return { stage: "published", liveUrl: r.published, articleId: r.article || null, holdCode: null, reasonCode: null };
  if (r.scheduled) return { stage: "queued", holdCode: "embargo", liveUrl: r.scheduled, articleId: r.article || null, reasonCode: null, embargoUntil: r.goLive ? new Date(r.goLive) : null };
  if (r.pitched) return { stage: "pitch_lead", reasonDetail: String(r.pitched).slice(0, 300), reasonCode: null };
  if (r.held) return { stage: "queued", holdCode: holdCodeFor(r.held), reasonDetail: String(r.held).slice(0, 300), articleId: r.article || null, reasonCode: null };
  if (r.dryRun) return { stage: "triaged" };
  if (r.skipped) {
    if (/another run is publishing/.test(r.skipped)) return null;
    return { stage: "rejected", reasonCode: reasonCodeFor(r.skipped), reasonDetail: String(r.skipped).slice(0, 300), holdCode: null };
  }
  return null;
}

/**
 * A stage for a FeedItem row that predates the log, from the outcome the
 * existing board derives (lib/press-desk.js OUTCOMES). Used by the backfill
 * and by the page when a row has no PressEmail yet.
 */
export function stageFromOutcome(outcome) {
  return (
    { live: "published", scheduled: "queued", held: "queued", rejected: "rejected", pending: "triaged", pitch: "pitch_lead" }[outcome] ||
    "triaged"
  );
}

/** Lower-cased domain of an email address, or null. */
export function domainOf(email) {
  const m = String(email || "").toLowerCase().match(/@([a-z0-9.-]+\.[a-z]{2,})$/);
  return m ? m[1] : null;
}

// PR agencies and wire services: a sender on one of these is writing on a
// client's behalf, so its domain is the agency, not the company. Grown by hand;
// the acceptance-rate follow-up is what will tell us which ones matter.
// Matched against the parts of the domain name split on hyphens, never as a
// prefix: "prolific" and "pressure-washers" are companies, "acme-pr" and
// "brandpr" are agencies.
const AGENCY_WORDS = new Set(["pr", "comms", "communications", "media", "agency", "press", "publicrelations"]);
const AGENCY_NAMES = /^(cision|prnewswire|businesswire|realwire|responsesource|famouspr|fourcommunications|hotwireglobal|wcommunications|brands2life|mhpgroup|kaizo|cognitomedia)$/;
const AGENCY_ENDS = /.(pr|comms|communications)$/;

/** The sender's domain, and the agency domain when it looks like an agency. */
export function senderDomains(email) {
  const senderDomain = domainOf(email);
  const name = senderDomain ? senderDomain.split(".")[0] : "";
  const parts = name.split("-");
  const joined = parts.join("");
  const agency = parts.some((p) => AGENCY_WORDS.has(p)) || AGENCY_NAMES.test(joined) || AGENCY_ENDS.test(joined);
  const agencyDomain = senderDomain && agency ? senderDomain : null;
  return { senderDomain, agencyDomain };
}

/**
 * A fingerprint of a release's words, for grouping the same release arriving
 * at several titles. Whitespace, case and punctuation are ignored, and only the
 * first 1,500 characters count, so a different covering note above the same
 * release still mostly matches on the subject instead (see dupKey).
 */
export function bodyFingerprint(text) {
  const t = String(text || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().slice(0, 1500);
  let h = 2166136261;
  for (let i = 0; i < t.length; i++) {
    h ^= t.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

/** The duplicate-group key: the cleaned subject, which is what the desk's own dup check uses. */
export function dupKey(subject) {
  return String(subject || "")
    .toLowerCase()
    .replace(/^(\s*(re|fw|fwd)\s*:\s*)+/i, "")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .slice(0, 120);
}
