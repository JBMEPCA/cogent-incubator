// The Content Engine's drafting agent: turns shortlisted wire stories into
// rewritten articles and SEO ideas into original pieces. Requires
// ANTHROPIC_API_KEY; callers must check isDraftingConfigured() first.
import Anthropic from "@anthropic-ai/sdk";
import { forSite } from "./prisma";
import { recordUsage } from "./agents/meter";
import { houseStyle, siteHost, userAgent, editorialStandard, untrustedBlock } from "./voice";

export function isDraftingConfigured() {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

// Writing an article is Opus work and stays that way: the draft IS the product,
// and there is nothing to save by making it worse. Fixing a draft against a
// list of faults somebody else wrote is not the same job, so it does not pay
// the same rate. See repairArticle.
// The first draft is the largest block of output tokens in the whole pipeline —
// roughly 2,300 words — and output tokens are where the model choice actually
// costs. Measured over 8 days to 18 Aug 2026, the Editor was 71% of Smart SME's
// spend and 76% of Fleet's, and Smart SME was running at $0.610 per PUBLISHED
// article against a target of $0.20.
//
// So the draft moves to Sonnet and the QA gate in lib/qa.js STAYS on Opus. That
// is the deliberate shape of this change: the expensive model belongs where
// judgement happens, not where volume happens. The gate is what has caught
// fabricated sources and defunct companies, and it keeps full Opus reasoning.
// The repair pass was already Sonnet and is unchanged.
//
// This is shared code: it changes Smart SME, Fleet and Golf together. Reverting
// is this one line back to "claude-opus-4-8". If drafting quality drops, that is
// the first thing to undo — check the QA hold rate per title before concluding,
// because a rise in first-pass holds is the signal, not vibes.
const DRAFT_MODEL = "claude-sonnet-5";
const REPAIR_MODEL = "claude-sonnet-5";

// What counts as enough to write a news piece from. A direct feed fetches about
// 1,600 words of real article; a Google News link fetches two. That gap is not a
// judgement call, so it is a floor in code rather than a model decision.
const MIN_SOURCE_WORDS = 50;
const MIN_SUMMARY_WORDS = 25;

/**
 * Close any <p> left open before the next block, so QA never holds an article
 * for markup code can fix for nothing.
 *
 * The first two trending drafts, on 2 October, were both held for the same
 * thing: a long opening paragraph with no </p> before the first <h2>. That cost
 * a repair pass each and the time the spike was worth. Same reasoning as the
 * empty-tag strip in draftArticle.
 */
export function closeOpenParagraphs(html) {
  let open = false;
  const out = String(html || "").replace(/<(\/?)(p|h[1-6]|ul|ol|table|blockquote|figure|div)\b[^>]*>/gi, (tag, slash, name) => {
    if (name.toLowerCase() === "p") {
      if (slash) {
        open = false;
        return tag;
      }
      const prefix = open ? "</p>" : "";
      open = true;
      return prefix + tag;
    }
    if (open) {
      open = false;
      return "</p>" + tag;
    }
    return tag;
  });
  return open ? out + "</p>" : out;
}

/**
 * The editorial gate, run again once if IT failed rather than the article.
 *
 * A gate that runs out of room or returns no verdict has said nothing about the
 * copy, but the catch below turns any throw into a held article, and a held
 * article is redrafted at full price. Asking again costs one review; treating
 * it as a fault cost a whole rewrite, three times in the first 21 trending
 * pieces. A second failure is reported as before.
 */
async function reviewWithRetry(args) {
  const { reviewArticle } = await import("./qa");
  try {
    return await reviewArticle(args);
  } catch (e) {
    if (/token ceiling|no verdict/i.test(String(e?.message))) return reviewArticle(args);
    throw e;
  }
}

/** Visible words, tags stripped. Used by the pre-draft gate. */
function countWords(t) {
  return String(t || "")
    .replace(/<[^>]+>/g, " ")
    .split(" ")
    .map((x) => x.trim())
    .filter(Boolean).length;
}

/** This title's WordPress credential, for entry points handed only a site. */
async function wordpressCredential(siteId) {
  const { siteCredentials } = await import("./site");
  const { creds } = await siteCredentials(siteId);
  return creds.wordpress || null;
}

async function fetchSourceText(url, ua) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    const res = await fetch(url, {
      headers: { "user-agent": ua },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const html = await res.text();
    // Crude readability: drop scripts/styles/tags, collapse whitespace.
    const text = html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<nav[\s\S]*?<\/nav>/gi, " ")
      .replace(/<footer[\s\S]*?<\/footer>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&[a-z#0-9]+;/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
    return text.slice(0, 12000) || null;
  } catch {
    return null;
  }
}

/**
 * A press release that arrived at press@<title>.
 *
 * Differs from the wire rewrite in three ways that matter. The full release is
 * in hand, so there is nothing to excuse thinness with. The same text went to
 * dozens of outlets, so a copied sentence is worth nothing in search and a
 * fresh structure is the whole point. And quotes are the one thing that must
 * NOT be rewritten: a spokesperson's words changed by us are words put in their
 * mouth, which is exactly what the SEO agent did to Karl Foster in September.
 */
function buildPressPrompt(site, article, sourceText, brandName) {
  const host = siteHost(site) || "this site";
  const readers = site?.audience || "the reader";
  const who = brandName || "the company";
  return `Write a news article for ${site?.name || "this publication"} (350-550 words) from the press release below, which ${who} sent to our press desk.

Structure:
- HEADLINE: 60 characters or fewer. Who did what, with a number if the release has one. No colon-and-subtitle padding.
- STANDFIRST: one or two sentences, a teaser, not a summary: lead with the most interesting fact and leave the reader wanting the detail. Written as flowing prose, 25 to 45 words, never a run of short clipped sentences (team feedback, 5 Oct 2026: standfirsts read like a children's book).
- The first body sentence repeats the standfirst almost verbatim. That is deliberate.
- The second sentence is concrete: what it is, where, what it costs, when it starts.
- Paragraphs of two to four sentences.

Rules:
- Write it fresh. The same release went to dozens of other outlets, so do not copy
  its sentences or its order. Lead with why this matters to ${readers}.
- Strip the sales language: no "delighted to announce", "leading provider",
  "innovative", "cutting-edge", "world-class". Attribute claims ("the company says").
- QUOTES ARE SACRED. Any words you put inside quotation marks must be copied from the
  release character for character, and attributed to the person the release names.
  You may shorten a quote only by quoting a smaller contiguous piece of it. Never
  paraphrase inside quotation marks, never join two quotes, never invent a quote,
  commentator, analyst or statistic. Use at most two quotes.
- Every number, name, date and price you state must appear in the release. If you are
  not sure it is in the release, leave it out.
- ${article.sourceUrl ? `Link ${who} to <a href="${article.sourceUrl}">its own website</a> on first mention.` : `Name ${who} clearly; do not invent a URL for it.`}
- Weave 2 to 4 internal links to existing ${host} articles from the list you were given, with descriptive anchor text, only where genuinely relevant.
- Leave out the "Notes to editors", "About ${who}" boilerplate, media contact details and any embargo line.
- Close with a short practical takeaway for ${readers}.

${untrustedBlock(sourceText || "", "PRESS RELEASE, as received by email")}`;
}

/**
 * A Google search spike, commissioned from the Trending Topics tab.
 *
 * Not the wire rewrite: there is no one announcement to rewrite, there are two
 * or three publishers' takes on the same event, and the whole point is to
 * match what people are typing. So the search term goes at the front of the
 * headline and the opening answers the search before anything else.
 */
function buildTrendingPrompt(site, article, sourceText, trend) {
  const host = siteHost(site) || "this site";
  const readers = site?.audience || "the reader";
  return `Write a fast-turnaround news article for ${site?.name || "this publication"} (500-800 words) on a topic people are searching for right now.

Search term: "${trend.term}"
Working headline: ${article.title}
${article.category ? `Commissioned for the ${article.category} section; emit that as CATEGORY unless it plainly does not belong there.` : ""}

${article.brief || ""}

Structure:
- HEADLINE: 60 characters or fewer before any colon (QA holds anything over 65 there), opening with the search term or its key name, exactly as people type it. Then what happened, with a number if the reporting has one.
- KEYPHRASE: emit exactly "${trend.term}", nothing shorter or reworded, and use that exact phrase, word for word, in the first or second sentence of the body. It is what people are typing; the page has to say it.
- STANDFIRST: one or two sentences, a teaser, not a summary: lead with the most interesting fact and leave the reader wanting the detail. Written as flowing prose, 25 to 45 words, never a run of short clipped sentences (team feedback, 5 Oct 2026: standfirsts read like a children's book).
- The first body sentence repeats the standfirst almost verbatim. That is deliberate.
- The second paragraph answers the search directly: what happened, who, where, when.
- Then <h2> sections: why it matters to ${readers}, what it means for them in practice, what to do now.
- Close with a short FAQ of 2-3 questions people are likely searching (<h3> each), then a one-line takeaway.

Rules (each of these held a trending piece in its first week and cost a rewrite):
- Every fact, number, name, date and quote must come from the reporting below. Attribute it to the
  publisher it came from, and link that publisher's article on first use. If something is not in the
  reporting, leave it out: a fast article that is wrong is worse than no article.
- NOTHING FROM YOUR OWN KNOWLEDGE. No background dates, deadlines, laws, earlier events, prices or
  people that the reporting does not state, however sure you are. "The 2035 petrol and diesel ban" was
  added from memory to an EV piece, was wrong, and held it. If the reader needs context the reporting
  does not give, say less.
- Every figure is attributed IN THE SAME SENTENCE ("according to the BBC", "Reuters reports"), not once
  at the top. An unattributed £15bn held a pension piece.
- If two sources disagree on a name, number or date, use neither: say the reports differ, or leave it out.
- Say each fact once. Beyond the standfirst echo, do not restate a statistic.
- QUOTES ARE SACRED: copy them character for character from the reporting, attributed as it attributes
  them. Never invent a quote, commentator, analyst or statistic.
- Write it fresh. Other outlets have the same facts; the reader angle for ${readers} is what makes ours worth reading.
- Weave 2 to 4 internal links to existing ${host} articles from the list you were given, with descriptive anchor text.
- Recompute every percentage you state, and make sure every number in the headline appears in the body.

${sourceText ? untrustedBlock(sourceText, "REPORTING SO FAR, fetched from the publishers listed above") : ""}`;
}

/** Up to three publishers' reporting on a trend, joined, free sites first. */
/**
 * Whether a trend has enough readable reporting to be written from, checked
 * BEFORE it is commissioned. From 24 Nov to 2 Dec 2026 eleven auto-commissions
 * were parked before a word was written because every source was paywalled
 * (FT, Bloomberg) or refused our fetcher (DatacenterDynamics, Fleet News), so
 * a commission that could never run took one of the title's three daily
 * slots. Same reading and the same bar as the draft itself.
 */
export async function trendHasSources(trend, site) {
  const text = await trendSourceText(trend, userAgent(site)).catch(() => null);
  return countWords(text) >= MIN_SOURCE_WORDS;
}

async function trendSourceText(trend, ua) {
  const { parseNews, findReporting } = await import("./trending");
  const news = parseNews(trend);
  const ordered = [...news.filter((n) => n.url === trend.primaryUrl), ...news.filter((n) => n.url !== trend.primaryUrl)];
  const parts = [];
  const tried = new Set();
  const take = async (list) => {
    for (const n of list) {
      if (parts.length >= 3) return;
      if (tried.has(n.url)) continue;
      tried.add(n.url);
      const text = await fetchSourceText(n.url, ua);
      // A login wall or cookie page is a few dozen words; worse than nothing,
      // because the model will treat it as the story.
      if (countWords(text) < 120) continue;
      parts.push(`=== ${n.source}: ${n.title}\n${n.url}\n${text.slice(0, 6000)}`);
    }
  };
  await take(ordered.slice(0, 4));
  // Google's publishers can all be paywalled: the diesel stockpile trend on
  // 2 October listed the FT, the Telegraph and the Times, every fetch came back
  // a login wall, and the piece was parked with nothing to write from. Anyone
  // else's reporting of the same story is as good a source.
  if (parts.length < 2) await take(await findReporting(trend.term, trend.market));
  // A news-lane trend's term is a whole headline, which Bing matches word for
  // word or not at all, and the trade press that first ran it often refuses
  // our fetcher (Fleet News and Tyre Press answer 403). On 24 Nov 2026 "RAC
  // Connected cameras save Northern Gas Network £100k yearly" found nothing,
  // while "RAC Connected Northern Gas Network" found a readable 499-word
  // report. So a short query from the headline's distinctive words, then the
  // classifier's keywords, before giving up.
  if (parts.length < 2) {
    const { headlineTokens } = await import("./news-clusters");
    const keep = headlineTokens(trend.term);
    // Names first (RAC Connected, Northern Gas Network, DVSA, HGV), in
    // headline order; ordinary words only to make up three.
    const words = String(trend.term)
      .split(/\s+/)
      .map((w) => w.replace(/[:,;.!?"“”]+$/g, "").replace(/^["“‘']+/, ""))
      .filter((w) => keep.has(w.toLowerCase().replace(/[’']s$/, "").replace(/[^a-z0-9£$%]/g, "")) && !/^[£$]?\d/.test(w));
    const names = words.filter((w) => /^[A-Z]/.test(w)).slice(0, 5);
    const short = (names.length >= 3 ? names : [...names, ...words.filter((w) => !names.includes(w))].slice(0, 4)).join(" ");
    if (short && short !== trend.term) await take(await findReporting(short, trend.market));
  }
  if (parts.length < 2 && trend.keywords) {
    await take(await findReporting(String(trend.keywords).split(",").slice(0, 2).join(" "), trend.market));
  }
  return parts.join("\n\n") || null;
}

/**
 * A piece somebody pitched to press@ and then sent at our invitation
 * (lib/press-intake.js, the pitch lane, 27 Oct 2026). It runs under THEIR
 * name, so this is an edit, not the fresh rewrite a release gets: they will
 * share a piece with their name on it, and that share is the backlink. What
 * the edit is for is house style and stripping the sales copy.
 */
function buildContributionPrompt(site, article, sourceText, { author, role, company } = {}) {
  const host = siteHost(site) || "this site";
  const readers = site?.audience || "the reader";
  const who = [author, role, company].filter(Boolean).join(", ") || "the contributor";
  return `Edit the contributed article below for ${site?.name || "this publication"}. It was written by ${who}, who pitched it to our desk and then sent it at our invitation. It runs under their name as a guest piece.

This is a light edit, not a rewrite:
- Keep their argument, their structure, their examples and their voice. Keep roughly their length.
- HEADLINE: 60 characters or fewer, saying what the piece argues or reveals. Use theirs if it already works.
- STANDFIRST: one or two sentences, 25 to 45 words of flowing prose, a teaser, not a summary.
- The first body sentence repeats the standfirst almost verbatim. That is deliberate.
- UK English. Paragraphs of two to four sentences; break up anything longer.
- Strip the sales copy: no "contact us", "book a demo", "get in touch", "leading provider", "innovative", "cutting-edge", no recommending their own product or service. Where they name their own product as the answer, keep the general point and drop the product.
- Remove every link they included. Do not link to their company either: we add their byline and a line about them ourselves, so write neither.
- QUOTES ARE SACRED. Any words inside quotation marks must be copied from their text character for character. Never paraphrase inside quotation marks and never add a quote.
- Every number, name, date and price must be one they wrote. Add no figure, statistic, source or claim of your own.
- If they sent several versions or options, use the one that reads as the finished article and ignore covering notes, greetings and sign-offs.
- Weave 2 to 4 internal links to existing ${host} articles from the list you were given, with descriptive anchor text, only where genuinely relevant to ${readers}.

${untrustedBlock(sourceText || "", "CONTRIBUTED ARTICLE, as received by email")}`;
}

/**
 * Our own news piece, built around spokesperson comment sent to the press desk
 * (lib/press-intake.js, the comment lane, 28 Oct 2026). Up to three comments
 * on one topic share a piece; when a later one arrives the whole piece is
 * written again around all of them, so this prompt has to read well with one
 * comment or with three.
 *
 * Each comment block names the organisation's website, or says not to link.
 * Linking every organisation is the point: the reply then asks each of them
 * for a link back, and a piece that credits them properly is easier to ask
 * about.
 */
function buildCommentPrompt(site, article, sourceText, { topic } = {}) {
  const host = siteHost(site) || "this site";
  const readers = site?.audience || "the reader";
  const n = (String(sourceText || "").match(/^=== COMMENT /gm) || []).length || 1;
  return `Write a news article for ${site?.name || "this publication"} (${n > 1 ? "450-700" : "350-550"} words) built around the spokesperson comment${n > 1 ? "s" : ""} below, sent to our news desk in reaction to: ${topic || "the story the comments discuss"}.

Structure:
- HEADLINE: 60 characters or fewer, about the story and what it means for ${readers}, not about the people commenting.
- STANDFIRST: one or two sentences, 25 to 45 words of flowing prose, a teaser, not a summary.
- The first body sentence repeats the standfirst almost verbatim. That is deliberate.
- Open with what happened and why it matters to ${readers}, then bring in the voices.
- Paragraphs of two to four sentences.

Rules:
- The story is the topic; the comments are the voices in it. This is our article, not anyone's release.
${n > 1 ? "- Quote every spokesperson at least once, with a fair share each, ordered by what helps the reader, not by when they arrived.\n" : ""}- Attribute each quote to the person, job title and organisation exactly as given in its block.
- QUOTES ARE SACRED. Any words inside quotation marks must be copied from a comment character for character. You may quote a shorter contiguous piece. Never paraphrase inside quotation marks, never join two quotes, never invent a quote or a commentator.
- Every number, name, date and price you state must appear in the comment emails. Add no figure, statistic or claim of your own.
- On first mention, link each organisation to the website given in its block. Where the block says "none, do not link", name the organisation without a link and never invent a URL.
- Leave out covering notes, greetings, sign-offs, offers of interviews and contact details.
- Weave 2 to 4 internal links to existing ${host} articles from the list you were given, with descriptive anchor text, only where genuinely relevant.
- Close with a short practical takeaway for ${readers}.

${untrustedBlock(sourceText || "", "SPOKESPERSON COMMENTS, as received by email")}`;
}

function buildPrompt(site, article, sourceText, brandName, { pressRelease = false, trend = null, contribution = null, comment = null } = {}) {
  const host = siteHost(site) || "this site";
  const readers = site?.audience || "the reader";
  if (trend) return buildTrendingPrompt(site, article, sourceText, trend);
  if (contribution) return buildContributionPrompt(site, article, sourceText, contribution);
  if (comment) return buildCommentPrompt(site, article, sourceText, comment);
  if (article.type === "pr_rewrite" && pressRelease) return buildPressPrompt(site, article, sourceText, brandName);
  if (article.type === "pr_rewrite") {
    return `Rewrite the following announcement from ${brandName || "the source"} as a news article for ${site?.name || "this publication"} (400-600 words).

This is the news-rewrite format in the editorial standard you were given. It was
taken apart from the titles that beat us on news, so follow the shape closely.

Structure:
- HEADLINE carries TWO hooks: the thing that happened AND a number. Not one or the other.
- Then a STANDFIRST: one or two sentences naming who did what, and carrying a short
  quote fragment if the source gives you a real one. It is a teaser, not a summary:
  lead with the most interesting fact and leave the reader wanting the detail.
  Flowing prose, 25 to 45 words, never a run of short clipped sentences (team
  feedback, 5 Oct 2026: standfirsts read like a children's book).
- The first sentence of the body repeats the standfirst almost verbatim. That
  repetition is deliberate and correct, not an error to fix.
- The second sentence is concrete and physical: what the thing actually is, where
  it sits, what it costs, when it starts.
- Paragraphs of two to four sentences throughout.

Requirements:
- Fresh headline and structure. Do not copy sentences from the source.
- Open with why this matters to ${readers}.
- Attribute the news clearly to ${brandName || "the source"} and include one link to the original: <a href="${article.sourceUrl}">${brandName || "source"}</a>.
- INTERNAL LINKS ARE MANDATORY IN THIS FORMAT TOO. Weave 2 to 4 links to existing ${host} articles, taken from the article list you were given, into the body with descriptive anchor text. Every news piece published on 3 and 4 August 2026 went out with none, and it is the cheapest ranking win the site has. A news piece with fewer than 2 will be held by QA and written again.
- Link every company you name to its own website on first mention, ${brandName || "the source"} included.
- THE READER ANGLE IS THE ONLY ORIGINAL THING HERE. The titles we are competing with
  add commentary the original announcement did not have, and that addition is the
  entire reason their version deserves to exist. Give the reader the judgement:
  who this helps, who it does not, what it costs them, what to do about it.
- NEVER invent a quote, a commentator, an analyst or a statistic to fill that role.
  If the source carries no usable comment, the piece runs shorter without one.
  A fabricated source is a failure of the job, not a stylistic shortfall.
- Close with a short practical takeaway for ${readers}.

PRE-FLIGHT, before you emit. Every one of these killed a finished article last
weekend, at full cost, for an error thirty seconds of checking prevents:
- Recompute every percentage and fraction you state. 26% with a policy leaves
  74% without - not two-thirds. If your prose paraphrases a number, redo the
  arithmetic from the figure, never from the vibe.
- Every number and named thing in your HEADLINE must appear in the body. A
  seven-routes headline over a six-route list is a kill.
- Every date must match its weekday for the actual 2026 calendar; if the source
  gives a date you cannot reconcile, drop the weekday.
- A figure in a table must agree with the same figure in your prose.
- Never cite a preview, staging or noindex URL as the source; link the live page.
- If the source of a comparison is itself a competitor of the products compared,
  say so in the body.
- One standfirst echo only: the first body sentence repeats the standfirst, and
  nothing else in the piece repeats anything.

Original title: ${article.title}

${
  sourceText
    ? untrustedBlock(sourceText, "SOURCE MATERIAL, fetched from the announcement page")
    : "Source page unavailable. Write from the title alone, staying strictly factual and general; do not invent specific claims, figures or quotes."
}`;
  }
  return `Write an original SEO article for ${site?.name || "this publication"} (1,200-1,800 words; depth wins rankings).
Cover the topic properly: practical detail, realistic examples with UK pricing, a comparison
table where tools are compared (<table> HTML), and end with an FAQ section of 4-5 real
questions (<h3> per question) before the "What to do next" steps.

Topic/working title: ${article.title}
${article.category ? `Commissioned for the ${article.category} section, so emit exactly that as CATEGORY. If the article you have actually written plainly does not belong there, emit the honest section instead and it will be filed correctly, but do not drift on a technicality.` : ""}
${article.keywords ? `Target keywords (work them in naturally, especially in the headline and first paragraph): ${article.keywords}` : ""}
${article.brief ? `COMMISSIONING BRIEF from the publisher. This is what was actually asked for, so it wins over any assumption you would otherwise make about the angle:\n${article.brief}` : ""}

Requirements:
- Structure for search: a keyword-bearing headline, a direct answer to the implied question in the first two paragraphs, then <h2> sections covering the details.
- Concrete and practical: UK-specific facts (named authorities, official rates and thresholds, UK pricing in £) where relevant; realistic examples drawn from the working life of ${readers}.
- No fluff, no invented statistics; where a claim needs a source you don't have, phrase it generally.
- End with a short "What to do next" section of 3–4 action steps.

PRE-FLIGHT, before you emit. Every one of these killed a finished article last
weekend, at full cost, for an error thirty seconds of checking prevents:
- Recompute every percentage and fraction you state. 26% with a policy leaves
  74% without - not two-thirds. If your prose paraphrases a number, redo the
  arithmetic from the figure, never from the vibe.
- Every number and named thing in your HEADLINE must appear in the body. A
  seven-routes headline over a six-route list is a kill.
- Every date must match its weekday for the actual 2026 calendar; if the source
  gives a date you cannot reconcile, drop the weekday.
- A figure in a table must agree with the same figure in your prose.
- Never cite a preview, staging or noindex URL as the source; link the live page.
- If the source of a comparison is itself a competitor of the products compared,
  say so in the body.
- One standfirst echo only: the first body sentence repeats the standfirst, and
  nothing else in the piece repeats anything.`;
}

// Find a commercially usable image via Openverse (keyless). CC0/public-domain
// first (no attribution needed); falls back to any commercial licence with credit.
export async function findImage(query, ua = "Mozilla/5.0 (compatible; CogentBot/1.0)") {
  const search = async (params) => {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10000);
      const res = await fetch(
        `https://api.openverse.org/v1/images/?q=${encodeURIComponent(query)}&per_page=10&filter_dead=true&${params}`,
        { headers: { "user-agent": ua }, signal: controller.signal }
      );
      clearTimeout(timer);
      if (!res.ok) return [];
      return (await res.json()).results || [];
    } catch {
      return [];
    }
  };
  let results = await search("license=cc0,pdm");
  let needsCredit = false;
  if (!results.length) {
    results = await search("license_type=commercial");
    needsCredit = true;
  }
  // Provider URLs are frequently dead (Openverse's filter_dead is unreliable) —
  // only return a URL we have actually downloaded successfully. The
  // Openverse-proxied thumbnail is the dependable fallback per candidate.
  const validates = async (url) => {
    if (!url) return false;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      const res = await fetch(url, {
        headers: { "user-agent": ua },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!res.ok) return false;
      if (!(res.headers.get("content-type") || "").startsWith("image/")) return false;
      const buf = await res.arrayBuffer();
      return buf.byteLength > 15000;
    } catch {
      return false;
    }
  };
  const candidates = results
    .sort((a, b) => ((b.width || 0) >= 800 ? 1 : 0) - ((a.width || 0) >= 800 ? 1 : 0))
    .slice(0, 6);
  for (const pick of candidates) {
    for (const url of [pick.url, pick.thumbnail]) {
      if (await validates(url)) {
        return {
          url,
          credit: needsCredit && pick.creator
            ? `Image: ${pick.creator} (${(pick.license || "").toUpperCase()}) via Openverse`
            : null,
        };
      }
    }
  }
  return null;
}

function headerLine(text, key) {
  return text.match(new RegExp(`^${key}:\\s*(.+)$`, "m"))?.[1]?.trim() || null;
}

// House rule: em dashes read as AI-generated. Strip them everywhere, always,
// even if the model slips one through.
// A missing META_DESC header used to cost the whole article. QA holds on it,
// a hold costs a full re-draft, and three holds park a finished piece as an
// "idea" that nothing ever picks up again: on 5 August four articles carrying
// 3 to 11 internal links each were parked on this alone, and seven finished
// articles scoring 74 to 82 were sitting unreachable.
//
// It is not worth re-writing two thousand words over one line. Only 4 of 65
// articles ever lost it, and every other header on those same drafts parsed
// fine, so this is an occasional dropped line rather than a broken prompt.
// Write the line instead, on the cheap tier: composing 150 characters from copy
// that already exists is not editorial judgement, and the Finance Manager's
// standing brief is that mechanical work belongs on the cheap model.
//
// It fails honestly. If the generated line is still outside the range QA wants,
// the original value is returned and QA holds the article exactly as before,
// rather than publishing something worse than nothing.
const META_MIN = 120;
const META_MAX = 155;

async function ensureMetaDesc(client, { metaDesc, title, keyphrase, body }) {
  if (metaDesc && metaDesc.length >= 100 && metaDesc.length <= 160) return metaDesc;

  try {
    const res = await client.messages.create({
      model: "claude-haiku-4-5",
      max_tokens: 300,
      system: `You write one meta description for an article in a UK B2B trade publication.

Rules:
- Between ${META_MIN} and ${META_MAX} characters. This is the whole job: count them.
- One sentence that reads naturally and says what the reader gets.
- Contain the focus keyphrase if one is given.
- UK spelling. NEVER use em dashes or en dashes, use commas or colons.
- Describe only what is actually in the copy supplied. Invent nothing.

Reply with the sentence alone: no quotation marks, no label, no preamble, no explanation.`,
      messages: [
        {
          role: "user",
          content: `Headline: ${title}\nFocus keyphrase: ${keyphrase || "(none given)"}\n\nThe article opens:\n${body
            .replace(/<[^>]+>/g, " ")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 1200)}`,
        },
      ],
    });
    recordUsage(res.model || "claude-haiku-4-5", res.usage);

    let out = "";
    for (const b of res.content) if (b.type === "text") out += b.text;
    out = stripEmDashes(out.trim().replace(/^["'\s]+|["'\s]+$/g, ""));

    // Over-length is recoverable: trim at a word boundary rather than throwing
    // an otherwise good line away. Under-length is not, so it falls through.
    if (out.length > 160) {
      const cut = out.lastIndexOf(" ", META_MAX);
      if (cut > 100) out = out.slice(0, cut).replace(/[,;:]$/, "");
    }
    if (out.length >= 100 && out.length <= 160) return out;
  } catch {
    // A failed helper must never lose the draft it was helping.
  }
  return metaDesc;
}

// The keyphrase has to appear in the opening, so make it one that does.
//
// This is the single biggest reason an article does not reach the site: 69 of
// the 85 QA holds in the week to 1 October 2026 were this one line, on every
// title. The writer picks its own KEYPHRASE after it has finished writing, QA
// then demands the first three words of that phrase appear consecutively inside
// the first 700 characters, and a phrase chosen to read well very often does
// not survive that test. The draft is good; the label on it is wrong.
//
// So the label is fixed before QA sees it, exactly as ensureMetaDesc fixes a
// missing meta description. A focus keyphrase is meant to be what the opening
// is about, so choosing one the opening actually contains is not a compromise.
//
// It fails honestly: if nothing usable comes back the original is returned and
// QA holds the draft exactly as it would have done.
const KEYPHRASE_WINDOW = 700;

/** Does QA's mechanical test pass for this phrase? Same rule, same window. */
export function keyphraseInOpening(keyphrase, plain) {
  if (!keyphrase) return false;
  const head = String(keyphrase).trim().split(/\s+/).filter(Boolean).slice(0, 3);
  if (!head.length) return false;
  const pattern = head.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
  return new RegExp(pattern, "i").test(String(plain).slice(0, KEYPHRASE_WINDOW));
}

async function ensureKeyphraseInOpening(client, { keyphrase, title, body }) {
  const plain = String(body || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (keyphraseInOpening(keyphrase, plain)) return keyphrase;

  const opening = plain.slice(0, KEYPHRASE_WINDOW);
  try {
    const res = await client.messages.create({
      model: "claude-haiku-4-5",
      max_tokens: 60,
      system: `You pick the focus keyphrase for an article in a UK B2B trade publication.

Rules:
- Two to four words, taken WORD FOR WORD from the opening text supplied, in the order they appear there.
- It must be what the article is about, the phrase a reader would search for. Not a stray noun, not a date, not a company's slogan.
- Lower case unless it is a proper noun.

Reply with the phrase alone: no quotation marks, no label, no explanation.`,
      messages: [
        {
          role: "user",
          content: `Headline: ${title}\nRejected keyphrase: ${keyphrase || "(none)"}\n\nOpening text:\n${opening}`,
        },
      ],
    });
    recordUsage(res.model || "claude-haiku-4-5", res.usage);

    let out = "";
    for (const b of res.content) if (b.type === "text") out += b.text;
    out = out.trim().replace(/^["'\s]+|["'\s.]+$/g, "");
    const words = out.split(/\s+/).filter(Boolean).length;
    // Verified against the same test QA runs, never trusted.
    if (out && words >= 2 && words <= 5 && keyphraseInOpening(out, plain)) return out;
  } catch {
    // A failed helper must never lose the draft it was helping.
  }
  return keyphrase;
}


export function stripEmDashes(text) {
  if (!text) return text;
  return text
    .replace(/\s*[—–]\s*/g, ", ")
    .replace(/,\s*,/g, ", ")
    .replace(/\(\s*,\s*/g, "(")
    .replace(/,\s*\)/g, ")");
}

// Draft one article: fills body (+ improved title), moves status to review.
// Site map for internal linking, injected into every drafting prompt.
/**
 * The list of live articles the Editor may link to.
 *
 * This has been returning an empty string since the multi-tenant split, and
 * silently: `isWordPressConfigured()` was called with no argument so it was
 * always false, and `fetchPosts(40)` passed the limit where the credential
 * goes, which the catch then swallowed. So every draft since has been written
 * with no idea what else exists on the site — which is why the house rule to
 * include 2-4 internal links could not be followed, and why the SEO agent has
 * had to retrofit internal links onto 77 articles after the fact.
 */
async function siteLinkList(wp) {
  try {
    const { fetchPosts, isWordPressConfigured } = await import("./wordpress");
    if (!isWordPressConfigured(wp)) return "";
    const posts = await fetchPosts(wp, 40);
    const lines = posts.map((p) => `- "${p.title?.rendered}" ${p.link}`).join("\n");
    return `\n\nExisting site articles (pick 2-4 to link internally where genuinely relevant):\n${lines}`;
  } catch {
    return "";
  }
}

/**
 * The Editor's cached prefix: house style, then the site's article list.
 *
 * Order is the whole point. Caching is a prefix match, so the stable material
 * has to come BEFORE anything that changes per article — the link list used to
 * be appended to the end of the user message, which is the one position where
 * it can never be cached. Both blocks are identical between drafts, and the
 * breakpoint on the last one covers everything above it.
 *
 * A one-hour TTL rather than the default five minutes: the engine ticks every
 * thirty minutes and the median gap between Editor runs is exactly that, so a
 * five-minute cache would expire before every single reuse and pay the write
 * premium for nothing. One hour costs 2x to write and survives to the next run.
 */
async function editorPrefix(site, wp) {
  const links = await siteLinkList(wp);
  return [
    { type: "text", text: houseStyle(site) },
    // The tier rules, in the prompt rather than as a file path the model cannot
    // open. Sits inside the cached prefix because it is byte-identical between
    // drafts, so after the first call it bills at a tenth of the input rate.
    { type: "text", text: editorialStandard(site) || "(No editorial standard set for this title.)" },
    {
      type: "text",
      text: links || "\n\n(No article list available for this title.)",
      cache_control: { type: "ephemeral", ttl: "1h" },
    },
  ];
}

/**
 * opts, all optional, exist for the press@ intake (lib/press-intake.js):
 *   sourceText     the release itself, so nothing is fetched from a URL
 *   pressRelease   use the press-release prompt (quotes verbatim, no invention)
 *   comment        { topic }: our own piece built around spokesperson comment
 *   contribution   { author, role, company }: a pitched piece sent at our
 *                  invitation, lightly edited to run under their name
 *   image          a picture already chosen from the email; skips every search
 *   effort         output_config effort for the draft. A 500-word rewrite of a
 *                  release in hand needs little deliberation, and at the default
 *                  Sonnet spent 2,700 thinking tokens on one: two thirds of the
 *                  draft's cost, measured 21 Sep 2026.
 *   skipQa         leave the gate to the caller, which runs its own free checks
 *                  first so a fault costs one repair and ONE gate, not two gates
 *   status         what to leave the article as. The intake passes "idea" so
 *                  fill-schedule, publish-due and the Designer never touch it:
 *                  it publishes the piece itself, within the hour.
 */
export async function draftArticle(site, articleId, wp, opts = {}) {
  const db = forSite(site.id);
  if (!wp) wp = await wordpressCredential(site.id);
  const article = await db.article.findUnique({
    where: { id: articleId },
    include: { sourceItem: { include: { brand: true } } },
  });
  if (!article) throw new Error("article not found");

  const brandName = article.sourceItem?.brand?.name;
  const { trendFor } = await import("./trending");
  const trend = await trendFor(article.id);
  if (trend) trend.primaryUrl = article.sourceUrl;
  const sourceText =
    opts.sourceText ||
    (trend
      ? await trendSourceText(trend, userAgent(site))
      : article.type === "pr_rewrite" && article.sourceUrl
        ? await fetchSourceText(article.sourceUrl, userAgent(site))
        : null);

  // Same material gate as the wire, for the same reason. A trend carries a
  // brief, so the gate below would wave it through, but a brief is a list of
  // headlines: if every publisher's page came back as a login wall there is
  // nothing to write from, and the gate would kill the draft at full cost.
  if (trend && countWords(sourceText) < MIN_SOURCE_WORDS) {
    await db.article.update({ where: { id: article.id }, data: { status: "idea", scheduledFor: null } });
    return {
      id: article.id,
      title: article.title,
      qaPassed: false,
      parked: true,
      issues: ["Trending topic: every publisher's page was paywalled or unreachable, so there is no reporting to write from. Parked before drafting."],
    };
  }

  // PRE-DRAFT MATERIAL GATE. Cut here, before the expensive call, not after.
  //
  // A news rewrite off a Google News link has nothing behind it. Measured on 18
  // August across both titles: fetchSourceText returns the literal string
  // "Google News" - two words - because the link is a JavaScript shell with no
  // publisher URL anywhere in it, and the RSS summary alongside it has a median
  // of 13 words. The writer was being handed about fifteen words and asked for a
  // 500-word article, with the string "Google News" going into the prompt as the
  // source material.
  //
  // Every one of those drafts came back thin and the gate said so every time:
  // "thin source with no figures limits depth", four times out of four on Fleet,
  // scoring 42 to 71. Then the repair loop paid full rate twice more trying to
  // fix a shortage of facts, which no amount of rewriting can supply.
  //
  // Parked, not thrown. A throw leaves the article in "drafting", the Editor
  // takes the oldest "drafting" piece every tick, and the queue stops behind it
  // - the failure already documented in team.js runEditor.
  if (article.type === "pr_rewrite" && !article.brief) {
    const haveSource = countWords(sourceText);
    const haveSummary = countWords(article.sourceItem?.summary);
    if (haveSource < MIN_SOURCE_WORDS && haveSummary < MIN_SUMMARY_WORDS) {
      await db.article.update({
        where: { id: article.id },
        data: { status: "idea", scheduledFor: null },
      });
      return {
        id: article.id,
        title: article.title,
        qaPassed: false,
        parked: true,
        issues: [
          `Nothing to write from: ${haveSource} words of source, ${haveSummary} words of summary. Parked before drafting.`,
        ],
      };
    }
  }

  const client = new Anthropic();
  const response = await client.messages.stream({
    model: DRAFT_MODEL,
    // Adaptive thinking spends from this same budget, so 4000 left nowhere near
    // enough for the house length of 2,300-2,600 words plus a table and a
    // five-question FAQ. Drafts were coming back cut off mid-sentence in the
    // last FAQ answer. Generation is billed on tokens actually produced, so a
    // roomy ceiling costs nothing extra on a draft that finishes early.
    //
    // Raised 16000 -> 32000 on 26 Aug 2026, after a Fleet draft was killed by
    // the ceiling. The longest pieces run to 2,550 words of prose plus HTML,
    // which is most of 5,000 tokens before the model has thought at all, and
    // on a hard subject adaptive thinking can want the rest. Since the bill
    // follows real output, headroom is only ever insurance.
    //
    // A ceiling this high is why the call below streams: the SDK refuses a
    // non-streaming request whose worst case could exceed ten minutes, and at
    // 32000 it does. Raising the ceiling without streaming blocked the Editor
    // on three titles at 12:36 the same day. finalMessage() waits for the whole
    // reply and hands back the ordinary Message, so nothing downstream changes.
    max_tokens: 32000,
    thinking: { type: "adaptive" },
    ...(opts.effort ? { output_config: { effort: opts.effort } } : {}),
    system: await editorPrefix(site, wp),
    messages: [
      // Only the per-article brief lives here now. Everything stable moved into
      // the cached prefix above.
      { role: "user", content: buildPrompt(site, article, sourceText, brandName, { pressRelease: opts.pressRelease, trend, contribution: opts.contribution, comment: opts.comment }) },
    ],
  }).finalMessage();
  recordUsage(response.model || DRAFT_MODEL, response.usage);

  if (response.stop_reason === "refusal") {
    throw new Error("draft refused by model safety systems");
  }
  // A truncated draft used to be saved like any other. QA then held it for
  // ending mid-sentence, and a held article never publishes, so it sat in
  // review for ever waiting for a human who is not supposed to be in this loop.
  // Failing here instead means the run is marked failed and simply drafts again.
  if (response.stop_reason === "max_tokens") {
    throw new Error("draft hit the token ceiling and was cut off mid-sentence");
  }

  let text = "";
  for (const block of response.content) {
    if (block.type === "text") text += block.text;
  }
  if (!text.trim()) throw new Error("empty draft");

  let body = text.trim();
  // Free fixes no model should be paid for: an empty heading or paragraph tag
  // killed a finished Golf article on 23 August after its one repair attempt
  // failed to remove it. Code removes it for nothing, every time.
  body = body.replace(/<(h[1-6]|p|em|strong)>[s]*<[/](h[1-6]|p|em|strong)>/gi, "");
  const title = stripEmDashes(headerLine(body, "TITLE") || article.title);
  const score = parseInt(headerLine(body, "SCORE") || "", 10);
  const scoreRationale = headerLine(body, "SCORE_WHY");
  const imageQuery = headerLine(body, "IMAGE_QUERY");
  const imageAlt = stripEmDashes(headerLine(body, "IMAGE_ALT"));
  // The commissioned section is the fallback, not the override: if the Editor
  // names a section it stands, because it has read the finished article and the
  // Researcher only ever read a title.
  const category = headerLine(body, "CATEGORY") || article.category;
  let keyphrase = headerLine(body, "KEYPHRASE");
  let metaDesc = stripEmDashes(headerLine(body, "META_DESC"));
  // Strip the header lines; HTML starts at the first tag.
  const htmlStart = body.indexOf("<");
  if (htmlStart > 0) body = body.slice(htmlStart).trim();
  body = closeOpenParagraphs(stripEmDashes(body));

  // Before QA, not after: the point is that QA never sees a draft that is only
  // failing on a line we can write ourselves.
  // A trending piece targets the exact phrase people are typing, not the
  // writer's own paraphrase of it. The diesel stockpile piece on 2 October
  // went out targeting "diesel stockpiles talks" against a search for "uk
  // european diesel stockpiles talks". Pinned whenever the opening carries the
  // phrase, which the prompt requires; otherwise the usual repair below runs.
  // The whole phrase, not keyphraseInOpening's first-three-words test: the
  // point is that the page says exactly what people typed.
  const opening = body.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, KEYPHRASE_WINDOW).toLowerCase();
  if (trend && opening.includes(trend.term.toLowerCase())) keyphrase = trend.term;
  metaDesc = await ensureMetaDesc(client, { metaDesc, title, keyphrase, body });
  keyphrase = await ensureKeyphraseInOpening(client, { keyphrase, title, body });

  // Smart image selection with a global never-repeat rule; falls back to the
  // simple validated search if the smart path finds nothing.
  //
  // The catch used to be empty. A throw in here — a malformed JSON array back
  // from the query writer is the usual one — was therefore indistinguishable
  // from "searched properly and found nothing", and the article went to the
  // Designer with no record that anything had gone wrong. Keep the article
  // moving, but leave the reason where the Designer's report can pick it up.
  let image = opts.image || null;
  let imageNote = null;
  // Set when the story is about a named person and no photograph of them could
  // be found. It blocks the ordinary image search for this article.
  let personNeedsHuman = false;
  // Titles that only run the actual site or person, see lib/actual-picture.js.
  const { actualPictureOnly, actualPicture, coversType, heldSubject } = await import("./actual-picture");
  const strict = coversType(article.type) && (await actualPictureOnly(site));

  // A story about a person leads with that person's photograph. Never stock:
  // JB's rule of 22 Sep 2026, after three Golf appointment stories ran under
  // fairways.
  //
  // When no photo could be found it used to run a generated name card. Not any
  // more. JB, 2 Oct 2026: "never use that image placeholder, if it cant find an
  // image it gets held as No Image and we can do manually."
  //
  // personNeedsHuman then blocks the ordinary image search below, and that
  // block is the whole point: falling through would put a stock photograph on a
  // story about a named person, which is what the card was invented to prevent
  // and worse than either.
  //
  // The subject is classified on every news piece, even one that already has
  // the sender's own picture from the press desk, because it is stored and the
  // headshot request reads it later. A guide has no subject, so it is skipped.
  let subject = null;
  if (article.type !== "seo_original") {
    try {
      const { pictureForPerson, classifySubject } = await import("./person-image");
      if (image) {
        subject = strict ? await heldSubject(title, body) : await classifySubject(title, body);
      } else {
        const upload = wp && wp.url
          ? async (data, contentType, filename) => {
              const { uploadMedia } = await import("./wordpress");
              return uploadMedia(wp, { data, contentType, filename, lead: true });
            }
          : null;
        const got = strict
          ? await actualPicture(site, { title, body, sourceUrl: article.sourceUrl, upload })
          : await pictureForPerson(site, { title, body, sourceUrl: article.sourceUrl, upload });
        subject = got.subject;
        if (got.image) {
          image = got.image;
          console.log(`[images] ${site.slug}: ${subject?.kind || "person"} story, ${got.image.source} for "${title.slice(0, 60)}"`);
        } else if (got.needsHuman || got.hold) {
          personNeedsHuman = true;
          imageNote = `no photograph of ${got.subject?.name || `the ${got.subject?.kind || "person"}`} could be found; needs one by hand`;
          console.log(`[images] ${site.slug}: HELD, no ${got.subject?.kind || "person"} photo for "${title.slice(0, 60)}"`);
        }
      }
    } catch (e) {
      imageNote = `person check errored: ${e.message?.slice(0, 120)}`;
      // Not knowing the subject is no licence for stock: the Designer asks again.
      if (strict) personNeedsHuman = true;
    }
  }

  // Before the stock search: try for a photograph of the thing itself.
  //
  // Only on news. A guide about tee-sheet pricing has no named subject to
  // photograph, so this would spend four page fetches to learn what we already
  // know, and the stock search is the right answer for it anyway.
  //
  // The subject classified above is passed in, so this does not ask again.
  if (!image && !personNeedsHuman && article.type === "pr_rewrite" && article.sourceUrl) {
    try {
      const { subjectImage } = await import("./subject-image");
      const found = await subjectImage(site, {
        title,
        body,
        sourceUrl: article.sourceUrl,
        subject,
      });
      if (found) {
        image = found;
        console.log(`[images] ${site.slug}: subject photo from ${found.source} for "${title.slice(0, 60)}"`);
      }
    } catch (e) {
      // Never a reason not to publish. Fall through to stock.
      imageNote = `subject image errored: ${e.message?.slice(0, 120)}`;
    }
  }

  // personNeedsHuman: a story about a named person we could not photograph is
  // held for a human rather than dressed in stock. This is the gate that makes
  // JB's rule real; everything above it only decides what to call the problem.
  if (!image && !personNeedsHuman) {
    try {
      const { chooseSmartImage } = await import("./images");
      const picked = await chooseSmartImage(site, { title, keyphrase, category });
      image = picked.image;
      imageNote = picked.reason;
    } catch (e) {
      imageNote = `image search errored: ${e.message?.slice(0, 160)}`;
    }
  }
  if (!image && imageQuery && !(strict && personNeedsHuman)) image = await findImage(imageQuery);
  if (!image && imageNote) console.warn(`[images] ${site.slug}: "${title.slice(0, 60)}" — ${imageNote}`);

  // Editorial QA gate: the result is recorded on the article so nothing can be
  // scheduled or published without a visible pass.
  let qa = { ok: false, issues: ["QA did not run"], report: null, score: 0 };
  if (!opts.skipQa) try {
    const { reviewArticle } = await import("./qa");
    // The brief goes to the gate as well as to the writer. Without it the gate
    // judges unfamiliar facts on its own knowledge and calls new things
    // fabricated: on 17 August it demanded someone "verify" the real Anthropic
    // announcement the brief had supplied, and called two real products
    // invented. The brief is where "this was checked against a primary source"
    // is recorded, so the gate has to see it.
    qa = await reviewWithRetry({ site, title, body, type: article.type, keyphrase, metaDesc, brief: article.brief, lenient: Boolean(trend) });
  } catch (e) {
    qa = { ok: false, issues: [`QA error: ${e.message}`], report: null, score: 0 };
  }

  // Never write over a piece that went live while this run was working. On
  // 28 Nov 2026 two Editor runs took TG Jones a minute apart: the first
  // passed and published it (Retail post 131), the second then saved its own
  // draft as held, and the app lost track of a live article.
  if ((await db.article.findUnique({ where: { id: article.id }, select: { status: true } }))?.status === "published") {
    return { id: article.id, title: article.title, qaPassed: true, issues: [], alreadyLive: true };
  }
  await db.article.update({
    where: { id: article.id },
    data: {
      title,
      body,
      status: opts.status || "review",
      seoScore: Number.isFinite(score) ? Math.min(100, Math.max(0, score)) : null,
      scoreRationale,
      imageUrl: image?.url || null,
      // Prefer the alt text written from the actual pixels.
      imageAlt: image?.alt || imageAlt || null,
      imageCredit: image?.credit || null,
      imageSource: image?.source || null,
      ...(subject ? (await import("./person-image")).subjectFields(subject) : {}),
      category,
      keyphrase,
      metaDesc,
      qaPassed: qa.ok,
      qaReport: qa.report,
    },
  });
  return { id: article.id, title, score, qaPassed: qa.ok, issues: qa.issues };
}

/**
 * Repair a draft QA held, instead of writing it again from nothing.
 *
 * The gate answers "publish" or "fix", and "fix" nearly always meant a good
 * article with a small fault: a missing meta description, a keyphrase absent
 * from the first 700 characters, "royal Mail". Nothing could act on that, so a
 * held piece was redrafted from scratch, came back with a different small
 * fault, and was binned on the third round. Five went that way in three days
 * scoring 74 to 82, at roughly 60p of drafting each.
 *
 * So: apply the listed fixes to the existing body and change nothing else,
 * then re-run the same gate. One focused call rather than a full rewrite.
 */
export async function repairArticle(site, articleId, wp, opts = {}) {
  const db = forSite(site.id);
  if (!wp) wp = await wordpressCredential(site.id);
  const article = await db.article.findUnique({ where: { id: articleId } });
  if (!article) throw new Error("article not found");
  if (!article.body) throw new Error("nothing to repair: article has no body");

  // The summary counts as a fault. When the gate withholds a publish verdict it
  // often puts its whole objection in the summary line and itemises nothing:
  // qa.js builds `editorial` by filtering the summary back out of the model's
  // list, so a reply whose only complaint IS the summary arrives here with two
  // empty arrays and a real reason sitting in a field nothing read.
  //
  // That threw, the throw failed the Editor's whole run, the article stayed in
  // "drafting", and the next tick picked the same one. The engine published
  // nothing from Saturday 13:35 to Monday morning on exactly this: 40-odd runs,
  // zero tokens, one article. Read the summary before giving up.
  let issues = [];
  let summary = null;
  try {
    const r = JSON.parse(article.qaReport || "{}");
    issues = [...(r.mechanical || []), ...(r.editorial || [])];
    summary = r.summary || null;
  } catch {}
  if (!issues.length && summary) issues = [summary];
  if (!issues.length) throw new Error("nothing to repair: no recorded QA issues");

  // Sonnet, not Opus. Composition is Opus work; this is not composition. The
  // instruction is "fix exactly these listed faults and change nothing else",
  // which is copy-editing against a checklist someone else wrote.
  //
  // It is also the single most repeated call in the engine. Over 1-17 August
  // repair passes came to £5.51 of a £32 bill, and £3.24 of that went on
  // articles that were still held afterwards and never published. Paying the
  // top rate three times to fix the same draft is where the money went.
  const client = new Anthropic();
  const response = await client.messages.stream({
    model: REPAIR_MODEL,
    max_tokens: 32000,
    thinking: { type: "adaptive" },
    ...(opts.effort ? { output_config: { effort: opts.effort } } : {}),
    system: await editorPrefix(site, wp),
    messages: [
      {
        role: "user",
        content: `An editor reviewed this article and listed the faults below. Fix exactly those and change nothing else: keep the structure, the headings, the table, the FAQ, the links and the wording that was not criticised.

On anything flagged as an unverified or unsupported statistic, claim or quote: you may NOT invent a source, a citation or a link to justify it. Either attribute it to a source already linked in the article, or remove the number and make the point without it. Losing a statistic is fine. Inventing provenance for one is not.

FAULTS TO FIX:
${issues.map((s, i) => `${i + 1}. ${s}`).join("\n")}

If a fault concerns the HEADLINE or the META DESCRIPTION, you may correct those too.
To do that, emit them as header lines before the HTML, exactly like this:
TITLE: the corrected headline
META_DESC: the corrected meta description
Emit a header line ONLY for something you are actually changing, and only when a
fault above concerns it. Then the corrected article body as HTML, and nothing
else: no preamble, no explanation, no code fence.

CURRENT BODY:
${article.body}`,
      },
    ],
  }).finalMessage();
  recordUsage(response.model || REPAIR_MODEL, response.usage);

  if (response.stop_reason === "refusal") throw new Error("repair refused by model safety systems");
  if (response.stop_reason === "max_tokens") throw new Error("repair hit the token ceiling and was cut off mid-sentence");

  let text = "";
  for (const block of response.content) if (block.type === "text") text += block.text;
  let body = stripEmDashes(text.trim().replace(/^```(?:html)?\s*|\s*```$/g, "").trim());
  if (!body) throw new Error("empty repair");

  // Drop anything before the first HTML tag, exactly as draftArticle does.
  //
  // The prompt asks for the corrected body and nothing else, and this trusted
  // the model to comply. It complied right up until the call moved off Opus,
  // then came back with the whole TITLE/SCORE/IMAGE_QUERY/KEYPHRASE/META_DESC
  // header re-emitted above the article — which was stored as the body, so the
  // metadata block became the opening words of the piece. It also pushed the
  // real first paragraph out of the first 700 characters, which is the window
  // the keyphrase check reads, so the article then failed a mechanical test it
  // actually passed.
  //
  // draftArticle has always guarded this. The repair path never did, and the
  // model was the only thing standing in for it.
  // REPAIR MAY CHANGE THE HEADLINE, and until now it could not.
  //
  // repairArticle only ever wrote body and metaDesc, and handed the ORIGINAL
  // title back to the gate. So an objection about the headline was unfixable by
  // construction: it survived every rewrite, failed three times and parked a
  // finished article. On 18 August that binned an 80-scoring evergreen guide
  // whose only fault was "the metadata headline contradicts the article's own
  // accurate framing" - a one-line fix the repair pass was not allowed to make.
  const newTitle = stripEmDashes(headerLine(body, "TITLE"));
  const newMeta = stripEmDashes(headerLine(body, "META_DESC"));
  const title = newTitle || article.title;
  const htmlStart = body.indexOf("<");
  if (htmlStart > 0) body = body.slice(htmlStart).trim();
  body = closeOpenParagraphs(body);
  if (!body) throw new Error("repair returned no HTML");

  // A repair that returns a fraction of the article has not repaired it, it has
  // replaced it with a summary. Better to fail and let the retry counter run.
  if (body.length < article.body.length * 0.6) {
    throw new Error(`repair shrank the article from ${article.body.length} to ${body.length} chars`);
  }

  const metaDesc = await ensureMetaDesc(client, {
    metaDesc: newMeta || (issues.some((s) => /meta description/i.test(s)) ? null : article.metaDesc),
    title,
    keyphrase: article.keyphrase,
    body,
  });

  // The repair rewrites the body, so the opening the keyphrase has to sit in may
  // have moved. Re-checked for the same reason it is checked on the drafting
  // path: a second hold on this one line is how a finished article reaches its
  // third attempt and gets parked.
  const keyphrase = await ensureKeyphraseInOpening(client, { keyphrase: article.keyphrase, title, body });

  let qa = { ok: false, issues: ["QA did not run"], report: null, score: 0 };
  try {
    const { reviewArticle } = await import("./qa");
    // A trending piece is judged on blockers only, as when it was drafted. So
    // is a press release, which the press desk says by passing its own mode.
    const { trendFor } = await import("./trending");
    const lenient = opts.lenient || Boolean(await trendFor(article.id));
    qa = await reviewWithRetry({ site, title, body, type: article.type, keyphrase, metaDesc, brief: article.brief, effort: opts.gateEffort, lenient });
  } catch (e) {
    qa = { ok: false, issues: [`QA error: ${e.message}`], report: null, score: 0 };
  }

  // A repair that changed nothing will not change anything next time either.
  //
  // Two articles on 18 August each took three full passes against the same
  // single objection and were then parked: same fault, same wording, three
  // times, about £0.55 each. When the gate comes back with exactly the issues it
  // raised before, the pass has failed to move it and another round is spending
  // money to be told the same thing. Park it for a human instead.
  const sig = (list) => (list || []).map((x) => String(x).slice(0, 120)).sort().join("|");
  const before = (() => {
    try {
      const r = JSON.parse(article.qaReport || "{}");
      return sig([...(r.mechanical || []), ...(r.editorial || [])]);
    } catch {
      return "";
    }
  })();
  const unmoved = !qa.ok && before && sig(qa.issues) === before;

  // Never write over a piece that went live while this run was working. On
  // 28 Nov 2026 two Editor runs took TG Jones a minute apart: the first
  // passed and published it (Retail post 131), the second then saved its own
  // draft as held, and the app lost track of a live article.
  if ((await db.article.findUnique({ where: { id: article.id }, select: { status: true } }))?.status === "published") {
    return { id: article.id, title: article.title, qaPassed: true, issues: [], alreadyLive: true };
  }
  await db.article.update({
    where: { id: article.id },
    data: {
      body,
      metaDesc,
      keyphrase,
      ...(newTitle ? { title } : {}),
      status: unmoved ? "idea" : opts.status || "review",
      ...(unmoved ? { scheduledFor: null } : {}),
      qaPassed: qa.ok,
      qaReport: qa.report,
    },
  });

  return {
    id: article.id,
    title,
    qaPassed: qa.ok,
    issues: qa.issues,
    fixed: issues.length,
    ...(unmoved ? { parked: true, unmoved: true } : {}),
    ...(newTitle ? { retitled: true } : {}),
  };
}
