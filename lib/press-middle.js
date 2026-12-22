// The middle-ground press piece. JB, 22 Dec 2026 (docs/pr-pipeline-spec.md, A).
//
// Until now the desk rewrote every release from scratch, so that the same text
// on fifty sites was never ours. The middle ground keeps the SENDER'S words as
// written and makes the page ours with what we add around them:
//
//   label        "Press release" or "Industry news", at the top
//   headline     ours, never the release's subject line
//   standfirst   ours, one or two sentences
//   why it       a short paragraph for this title's reader, with an internal
//   matters      link where one genuinely fits
//   the release  the sender's text, words unchanged, PR furniture removed
//   related      two or three articles from the same site
//   source line  who issued it, with their link
//   Yoast        our meta description and keyphrase
//
// The words of the release are never handed back by a model. Code splits the
// email into numbered blocks; the model only says WHICH blocks are the release
// and which of them are subheads. Whatever it says, the text that runs is the
// email's own text, block by block. The only change made to it is punctuation:
// em and en dashes go, under the house rule (stripEmDashes).
//
// What we add is checked in code against the release exactly as the rewrite
// was: no quotation marks of ours, no figure that is not in the release. Then a
// cheap model reads our text against the release for claims it does not back.
import { stripEmDashes } from "./drafting";
import { titleBrief, untrustedBlock } from "./voice";
import { normaliseSections } from "./site";
import { recordUsage } from "./agents/meter";

const COMPOSE_MODEL = "claude-sonnet-5";
const CHECK_MODEL = "claude-haiku-4-5";
// A release shorter than this, once the furniture is gone, is not one we can
// run as written. The desk's own floor for the email is 80 words.
const MIN_RELEASE_WORDS = 80;

export const LABELS = {
  press_release: "Press release",
  industry_news: "Industry news",
};

// ---------------------------------------------------------------------------
// The release itself: blocks, furniture, HTML
// ---------------------------------------------------------------------------

/** Split plain text into paragraph blocks: blank lines, or long single lines. */
export function releaseBlocks(text) {
  const lines = String(text || "").replace(/\r/g, "").split("\n").map((l) => l.replace(/[ \t\u00a0]+/g, " ").trim());
  // Hard-wrapped email (lines broken at 70 or so characters): a line that
  // runs to the wrap width carries on in the next line, so the next line is
  // never a heading or a new paragraph, whatever it looks like.
  const lens = lines.filter(Boolean).map((l) => l.length).sort((a, b) => a - b);
  const p90 = lens.length ? lens[Math.floor(lens.length * 0.9)] : 0;
  const wrapped = p90 >= 55 && p90 <= 100 && lens.filter((n) => n >= p90 - 15 && n <= p90).length >= lens.length * 0.3;
  const full = (l) => wrapped && l.length >= p90 - 15;
  const blocks = [];
  let cur = [];
  const flush = () => {
    if (cur.length) blocks.push(cur.join(" ").trim());
    cur = [];
  };
  for (const l of lines) {
    if (!l) {
      flush();
      continue;
    }
    // A short line on its own with no full stop reads as a heading. Keep it as
    // its own block so it can be a subhead rather than glued to its paragraph.
    if (cur.length && full(cur[cur.length - 1])) {
      cur.push(l);
      continue;
    }
    const headingish = !full(l) && l.length <= 90 && !/[.!?:;,"”]$/.test(l) && /^[A-Z0-9"“‘']/.test(l);
    if (headingish) {
      flush();
      blocks.push(l);
      continue;
    }
    cur.push(l);
  }
  flush();
  return blocks.filter(Boolean);
}

// Lines that are never part of the story, whatever the model thinks.
const FURNITURE = [
  /^[-–—*\s]*ends[-–—*\s.]*$/i,
  /^#{3,}$/,
  /^-{3,}$/,
  /^for immediate release\b/i,
  /^(strictly\s+)?embargo(ed)?\b/i,
  /^not for publication (until|before)\b/i,
  /^(press|media) (release|alert|information)\s*$/i,
  /^(for )?(further|more) (information|details)\b/i,
  /^(media|press|pr) (contact|enquiries|inquiries|information)\b/i,
  /^(tel|t|phone|mob|mobile|m|e|email|e-mail|w|web)\s*[:.]/i,
  /^(click here|view (this|in) (email|browser)|unsubscribe|manage (your )?preferences|you are receiving this)/i,
  /^(images?|photos?|pictures?)( are)? (available|attached|can be downloaded)\b/i,
  /^(download|access) (the )?(images?|photos?|assets|media kit)\b/i,
  /^(hi|hello|dear|good (morning|afternoon))\b.{0,60}[,!]?$/i,
  /^(kind |best |warm )?regards,?$/i,
  /^(many )?thanks,?$/i,
  /^sent from my /i,
];
const CONTACT_ONLY = /^(\+?\d[\d\s().-]{7,}|[\w.+-]+@[\w-]+\.[\w.-]+|https?:\/\/\S+|www\.\S+)$/i;
const NOTES_HEAD = /^notes? (to|for) (editors?|the editor)\s*:?\s*$/i;
const ABOUT_HEAD = /^about\s+\S.{0,80}$/i;
// A sign-off ends the release: nothing after "Kind regards" is the sender's
// article, whatever the model picked (names, job titles, phone lines).
const SIGN_OFF = /^((kind |best |warm(est)? |many )?(regards|thanks|wishes)|cheers|thank you|yours (sincerely|faithfully)|best),?$/i;
// A signature line: a phone number or an email address with a separator.
const SIGNATURE = /(\+?\d[\d\s().-]{8,}\d|[\w.+-]+@[\w-]+\.[\w.-]+).*\||\|.*(\+?\d[\d\s().-]{8,}\d|[\w.+-]+@[\w-]+\.[\w.-]+)/;

export function isFurniture(block) {
  const b = String(block || "").trim();
  if (!b) return true;
  if (FURNITURE.some((re) => re.test(b))) return true;
  if (CONTACT_ONLY.test(b)) return true;
  return false;
}

/** Tracking parameters and redirect wrappers out of any bare URL in the text. */
export function cleanUrls(text) {
  return String(text || "").replace(/https?:\/\/[^\s)"'<>]+/g, (u) => {
    try {
      const url = new URL(u.replace(/[.,;:]+$/, ""));
      for (const k of [...url.searchParams.keys()]) {
        if (/^(utm_|mc_|_hs|hsa_|fbclid|gclid|mkt_tok|trk|ref$)/i.test(k)) url.searchParams.delete(k);
      }
      const tail = u.match(/[.,;:]+$/)?.[0] || "";
      return url.toString().replace(/\?$/, "") + tail;
    } catch {
      return u;
    }
  });
}

const esc = (s) =>
  String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/**
 * The sender's release as HTML, from the blocks the model picked. Notes to
 * editors are dropped except an "About ..." section, which is kept at the end
 * as the sender wrote it. Every word is the email's own.
 */
export function senderHtml(blocks, { keep, headings = [] }) {
  const want = new Set(keep);
  const heads = new Set(headings);
  const out = [];
  let inNotes = false;
  let inAbout = false;
  // Only a sign-off after the release starts counts: a covering note that
  // signs off above a pasted release must not cut the release out.
  const first = Math.min(...[...want].filter(Number.isInteger));
  const signOff = blocks.findIndex((b, i) => i > first && SIGN_OFF.test(String(b).trim()));
  const sorted = [...want].filter((i) => Number.isInteger(i) && i >= 0 && i < blocks.length && (signOff < 0 || i < signOff)).sort((a, b) => a - b);
  for (const i of sorted) {
    const raw = blocks[i];
    if (SIGNATURE.test(raw)) continue;
    if (NOTES_HEAD.test(raw)) {
      inNotes = true;
      inAbout = false;
      continue;
    }
    if (ABOUT_HEAD.test(raw) && raw.length < 90) {
      inAbout = true;
      out.push(`<h3>${esc(stripEmDashes(raw))}</h3>`);
      continue;
    }
    if (isFurniture(raw)) continue;
    if (inNotes && !inAbout) continue;
    const text = esc(stripEmDashes(cleanUrls(raw)));
    if (heads.has(i) && raw.length <= 120) out.push(`<h2>${text}</h2>`);
    else out.push(`<p>${text}</p>`);
  }
  return out.join("\n");
}

const wordCount = (html) => String(html || "").replace(/<[^>]+>/g, " ").split(/\s+/).filter(Boolean).length;

// ---------------------------------------------------------------------------
// Assembly: the one function that turns the parts into the post
// ---------------------------------------------------------------------------

/**
 * The post body from its parts. Pure, and used both when the desk publishes
 * and when an editor changes one of our parts on the PR tab, so an edit can
 * never send the sender's text back through a model.
 *
 * whyLink { url, anchor }: wrapped around the first occurrence of `anchor` in
 * the why-it-matters paragraph, when it is there.
 */
//
// Our editable parts sit between HTML comment markers, so an editor's change
// can be made in place on the live post (replaceParts) without rebuilding it:
// the photo strips added at publish time go in front of <h2> headings, which
// is why every heading sits OUTSIDE the markers.
const mark = (name, html) => `<!-- cogent:${name} -->${html}<!-- /cogent:${name} -->`;

const labelHtml = (label) => `<p class="cogent-pr-label"><strong>${esc(LABELS[label] || LABELS.press_release)}</strong></p>`;
const standfirstHtml = (s) => `<p class="cogent-standfirst"><strong>${esc(stripEmDashes(s))}</strong></p>`;
function whyHtml(whyItMatters, whyLink) {
  let why = esc(stripEmDashes(whyItMatters));
  if (whyLink?.url && whyLink?.anchor) {
    const a = esc(stripEmDashes(whyLink.anchor));
    const at = why.indexOf(a);
    if (a && at >= 0) why = `${why.slice(0, at)}<a href="${esc(whyLink.url)}">${a}</a>${why.slice(at + a.length)}`;
  }
  return `<p>${why}</p>`;
}
function sourceHtml(label, company, companyWebsite) {
  const who = companyWebsite ? `<a href="${esc(companyWebsite)}">${esc(company)}</a>` : esc(company);
  return `<p><em>This ${label === "industry_news" ? "announcement" : "press release"} was issued by ${who}.</em></p>`;
}
const releaseHead = (label) => `<h2>${label === "industry_news" ? "The announcement" : "The press release"}</h2>`;

export function assembleBody({ siteName, label, standfirst, whyItMatters, whyLink, sender, related = [], company, companyWebsite }) {
  const parts = [];
  parts.push(mark("label", labelHtml(label)));
  if (standfirst) parts.push(mark("standfirst", standfirstHtml(standfirst)));
  if (whyItMatters) {
    parts.push(`<h2>Why it matters for ${esc(siteName)} readers</h2>`);
    parts.push(mark("why", whyHtml(whyItMatters, whyLink)));
  }
  parts.push(releaseHead(label));
  parts.push(sender);
  const links = related.filter((r) => r?.url && r?.title).slice(0, 3);
  if (links.length) {
    parts.push(`<h2>More on ${esc(siteName)}</h2>`);
    parts.push(`<ul>\n${links.map((r) => `<li><a href="${esc(r.url)}">${esc(stripEmDashes(r.title))}</a></li>`).join("\n")}\n</ul>`);
  }
  if (company) parts.push(mark("source", sourceHtml(label, company, companyWebsite)));
  return parts.join("\n");
}

/**
 * Put changed parts into an existing body in place: the stored article, or the
 * live post's raw content. Everything outside our markers, the sender's text
 * and any photo strips included, is left exactly as it is. The why-it-matters
 * link is kept when its anchor text survives the edit.
 *
 * Returns { html, missing } where missing lists markers that were not found
 * (a post someone edited by hand in WordPress), so the caller can say so.
 */
export function replaceParts(html, { label, standfirst, whyItMatters, company, companyWebsite }) {
  let out = String(html || "");
  const missing = [];
  const swap = (name, inner) => {
    const re = new RegExp(`<!-- cogent:${name} -->[\\s\\S]*?<!-- /cogent:${name} -->`);
    if (!re.test(out)) return missing.push(name);
    out = out.replace(re, () => mark(name, inner));
  };
  if (label) {
    swap("label", labelHtml(label));
    out = out.replace(/<h2>(The press release|The announcement)<\/h2>/, () => releaseHead(label));
    if (company) swap("source", sourceHtml(label, company, companyWebsite));
  }
  if (standfirst) swap("standfirst", standfirstHtml(standfirst));
  if (whyItMatters) {
    const old = out.match(/<!-- cogent:why -->[\s\S]*?<!-- \/cogent:why -->/)?.[0] || "";
    const link = old.match(/<a href="([^"]+)">([^<]+)<\/a>/);
    const decodeEnt = (s) => s.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
    swap("why", whyHtml(whyItMatters, link ? { url: decodeEnt(link[1]), anchor: decodeEnt(link[2]) } : null));
  }
  return { html: out, missing };
}

// ---------------------------------------------------------------------------
// Our text, and the checks on it
// ---------------------------------------------------------------------------

function parseJson(text) {
  const s = String(text || "");
  const a = s.indexOf("{");
  const b = s.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try {
    return JSON.parse(s.slice(a, b + 1));
  } catch {
    return null;
  }
}

const decode = (s) =>
  String(s || "")
    .replace(/<[^>]+>/g, "")
    .replace(/&#8217;|&rsquo;/g, "’")
    .replace(/&#8216;|&lsquo;/g, "‘")
    .replace(/&#8220;|&ldquo;/g, "“")
    .replace(/&#8221;|&rdquo;/g, "”")
    .replace(/&#8211;|&ndash;/g, "–")
    .replace(/&#8212;|&mdash;/g, "—")
    .replace(/&amp;/g, "&")
    .replace(/&#0?39;/g, "'")
    .replace(/&quot;/g, '"');

/**
 * Articles on the same site a piece may link to: the latest forty, plus what
 * the site's own search finds for the company. Never another site's pages.
 */
export async function linkCandidates(wp, company) {
  const { fetchPosts, searchPosts, isWordPressConfigured } = await import("./wordpress");
  if (!isWordPressConfigured(wp)) return [];
  const seen = new Set();
  const out = [];
  const add = (title, url) => {
    if (!url || seen.has(url)) return;
    seen.add(url);
    out.push({ title: decode(title).trim(), url });
  };
  if (company) {
    for (const p of await searchPosts(wp, company, 5).catch(() => [])) if (p.status === "publish") add(p.title, p.link);
  }
  for (const p of await fetchPosts(wp, 40).catch(() => [])) add(p.title?.rendered ?? p.title, p.link);
  return out.slice(0, 45);
}

/**
 * Ask for our parts and the release's blocks in one call. `faults` is the list
 * from a previous attempt, for the one retry.
 */
async function compose(client, { site, msg, sorted, blocks, candidates, faults = [] }) {
  const sections = normaliseSections(site.sections).map((s) => s.name);
  const numbered = blocks.map((b, i) => `[${i}] ${b}`).join("\n");
  const links = candidates.map((c, i) => `(${i}) ${c.title}`).join("\n");
  const res = await client.messages.create({
    model: COMPOSE_MODEL,
    // Sonnet 5 thinks by default and the thinking counts against max_tokens:
    // 2,500 ran out mid-thought on long releases and returned no JSON at all.
    max_tokens: 16000,
    system: `You prepare a press release to run on ${site.name}. The release itself runs AS WRITTEN: you never rewrite it. You write only the short parts around it, and say which blocks of the email are the release.

${titleBrief(site)}

House rules for everything you write: British English. No em dashes or en dashes. No quotation marks at all, and no quoting anyone: the release carries the quotes. Every number you use must appear in the release exactly. Say nothing the release does not say. No hype words (leading, innovative, exciting, revolutionary, game-changing). Not promotional: we report what was announced and why this reader should care.

Reply ONLY with JSON:
{
  "keep": [block numbers that are the press release itself, in order: its headline, paragraphs, subheads and any "About <company>" section. Leave out covering notes to us, greetings, sign-offs, signatures, contact details, "notes to editors" lists that are not "About" text, image credits, disclaimers, unsubscribe text and anything quoted from earlier emails],
  "headings": [block numbers among keep that are subheads of the release, NOT its headline],
  "headlineBlock": block number of the release's own headline, or null,
  "label": "press_release" when a company or organisation announces its own news | "industry_news" when it comes from a trade body, regulator, charity, public body or research organisation about the sector,
  "headline": "OUR headline for ${site.name}'s reader, 45 to 70 characters, different from the release's headline and the email subject, the news first, no colon gimmicks",
  "standfirst": "OUR one or two sentences, 25 to 45 words, saying what happened and to whom, not copied from the release's opening",
  "whyItMatters": "OUR paragraph of 60 to 110 words for ${site.name}'s reader: what this changes or means for their work, using only facts in the release",
  "whyLink": { "candidate": number from the list below or null, "anchor": "a noun phrase of two to six words copied exactly from your whyItMatters that names what that article is about, never a fragment of a clause" },
  "related": [two or three candidate numbers that are genuinely related; [] if none are],
  "metaDescription": "OUR 140 to 155 characters for search results",
  "focusKeyphrase": "two to four words a reader would search for",
  "category": "exactly one of: ${sections.join(" | ") || "News"}"
}${faults.length ? `\n\nYour previous attempt had these faults. Fix every one:\n- ${faults.join("\n- ")}` : ""}`,
    messages: [
      {
        role: "user",
        content: `From: ${msg.from}\nSubject: ${msg.subject}\nCompany: ${sorted.company || "unknown"}\n\nEMAIL BLOCKS:\n${untrustedBlock(numbered.slice(0, 24000), "EMAIL")}\n\nARTICLES ALREADY ON ${site.name} YOU MAY LINK TO:\n${links || "(none)"}`,
      },
    ],
  });
  recordUsage(res.model || COMPOSE_MODEL, res.usage);
  const text = res.content?.find((b) => b.type === "text")?.text;
  const out = parseJson(text);
  if (!out) {
    throw new Error(
      `middle-ground composer reply was not JSON (stop: ${res.stop_reason}; ${res.usage?.output_tokens} tokens; starts: ${String(text || "").slice(0, 160).replace(/\s+/g, " ")})`
    );
  }
  return out;
}

/** Does our text claim anything the release does not back? Haiku, a fraction of a penny. */
async function supportCheck(client, release, ours) {
  const res = await client.messages.create({
    model: CHECK_MODEL,
    max_tokens: 4000,
    messages: [
      {
        role: "user",
        content: `Below is a press release and a short text an editor wrote to run alongside it. Your job is to catch FACTUAL claims in the EDITOR'S TEXT that the release does not support.

Flag a statement only when it asserts something checkable that is not in the release or contradicts it: a number, name, date, place, product, price, result, or something an organisation did, said, decided or will do.

Do NOT flag:
- what the news means for the reader or why they should care, when it is a fair reading of the release (for example, that a date gives an audience time to plan, or that a rule change affects people in that trade);
- paraphrase or summary of what the release says;
- naming the readers this title serves.

Ignore style.

${untrustedBlock(release.slice(0, 40000), "RELEASE")}

EDITOR'S TEXT:
${ours}

Reply ONLY with JSON: {"unsupported": ["each problem in under 25 words"]}`,
      },
    ],
  });
  recordUsage(res.model || CHECK_MODEL, res.usage);
  const out = parseJson(res.content?.find((b) => b.type === "text")?.text);
  return Array.isArray(out?.unsupported) ? out.unsupported.filter(Boolean).map(String) : [];
}

/**
 * Faults in our own parts that code can prove. `pressFaults` is the desk's
 * existing quote and figure check, passed in to avoid a circular import.
 */
export function ourFaults(parts, releaseText, pressFaults) {
  const faults = [];
  const { headline = "", standfirst = "", whyItMatters = "", metaDescription = "" } = parts;
  const ours = [headline, standfirst, whyItMatters, metaDescription].join("\n\n");
  if (/["“”]/.test(ours)) faults.push("Our text uses quotation marks. Take them out; the release carries the quotes.");
  for (const f of pressFaults(`<p>${esc(ours)}</p>`, releaseText)) if (!/^Quote not found/.test(f)) faults.push(f);
  if (headline.length < 25 || headline.length > 90) faults.push(`The headline is ${headline.length} characters; it must be 45 to 70.`);
  if (wordCount(whyItMatters) < 40) faults.push("The why-it-matters paragraph is too short; it must be 60 to 110 words.");
  if (wordCount(standfirst) < 12) faults.push("The standfirst is too short; it must be 25 to 45 words.");
  return faults;
}

/**
 * Build the middle-ground piece for one release.
 *
 * Returns { ok: true, fields, body } or { ok: false, why, faults }.
 * `fields` are the Article columns to write; `body` is the assembled HTML.
 */
export async function composeMiddleGround({ client, site, wp, msg, sorted, pressFaults, candidates = null }) {
  const blocks = releaseBlocks(msg.text);
  if (!blocks.length) return { ok: false, why: "no text to run", faults: [] };
  const company = String(sorted.company || "").trim() || null;
  const cands = candidates ?? (await linkCandidates(wp, company).catch(() => []));

  let faults = [];
  let parts = null;
  let sender = "";
  for (let attempt = 1; attempt <= 2; attempt++) {
    parts = await compose(client, { site, msg, sorted, blocks, candidates: cands, faults });
    for (const k of ["headline", "standfirst", "whyItMatters", "metaDescription", "focusKeyphrase"]) {
      parts[k] = stripEmDashes(String(parts[k] || "").replace(/\s+/g, " ").trim());
    }
    const keep = (Array.isArray(parts.keep) ? parts.keep : []).map(Number).filter((n) => n !== Number(parts.headlineBlock));
    // Nothing kept: the model found no release in the email (a pitch, a story
    // idea, a covering note with nothing attached). Asking again will not
    // change that, so say it plainly.
    if (!keep.length) return { ok: false, why: "no press release in this email to run as written", faults: [], parts };
    sender = senderHtml(blocks, { keep, headings: (parts.headings || []).map(Number) });
    faults = ourFaults(parts, msg.text, pressFaults);
    if (wordCount(sender) < MIN_RELEASE_WORDS) faults.push(`Only ${wordCount(sender)} words of the release were kept; keep every block of the release itself.`);
    if (!faults.length) {
      const ours = [parts.headline, parts.standfirst, parts.whyItMatters].join("\n\n");
      faults = (await supportCheck(client, msg.text, ours)).map((u) => `Not supported by the release: ${u}`);
    }
    if (!faults.length) break;
  }
  if (faults.length) return { ok: false, why: faults[0].slice(0, 200), faults, parts };

  const pick = (n) => (Number.isInteger(Number(n)) && cands[Number(n)] ? cands[Number(n)] : null);
  const related = [...new Set((parts.related || []).map(Number))].map(pick).filter(Boolean).slice(0, 3);
  const linkTo = pick(parts.whyLink?.candidate);
  const whyLink = linkTo && parts.whyLink?.anchor ? { url: linkTo.url, anchor: String(parts.whyLink.anchor) } : null;
  const label = parts.label === "industry_news" ? "industry_news" : "press_release";
  const companyWebsite = sorted.companyWebsite || null;
  const meta = parts.metaDescription.length > 160 ? `${parts.metaDescription.slice(0, 157).replace(/\s+\S*$/, "")}...` : parts.metaDescription;

  const body = assembleBody({
    siteName: site.name,
    label,
    standfirst: parts.standfirst,
    whyItMatters: parts.whyItMatters,
    whyLink,
    sender,
    related,
    company,
    companyWebsite,
  });
  return {
    ok: true,
    body,
    related,
    whyLink,
    fields: {
      title: parts.headline,
      body,
      standfirst: parts.standfirst,
      whyItMatters: parts.whyItMatters,
      prLabel: label,
      senderBody: sender,
      middleGround: true,
      metaDesc: meta,
      keyphrase: parts.focusKeyphrase || null,
      category: parts.category || sorted.category || null,
      qaPassed: true,
      qaReport: JSON.stringify({ summary: "Middle-ground piece: release run as written; our parts passed the quote, figure and support checks.", related, whyLink }),
    },
  };
}

/**
 * Whether a title runs press releases the middle-ground way. One GlobalSetting,
 * `press_middle_ground`: "all", "off", or a comma list of title slugs. Unset is
 * "off", so this ships dark and is switched on title by title at rollout.
 */
export async function middleGroundOn(site) {
  const { prisma } = await import("./prisma");
  const row = await prisma.globalSetting.findUnique({ where: { key: "press_middle_ground" } }).catch(() => null);
  const v = String(row?.value || "").trim().toLowerCase();
  if (!v || v === "off") return false;
  if (v === "all") return true;
  return v.split(/[\s,]+/).includes(site.slug);
}
