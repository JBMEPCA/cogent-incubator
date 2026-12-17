// Editor, Graphic Designer, SEO Expert, Finance Manager and Director.
// The first three wrap logic already proven in lib/ rather than reimplementing
// it; the value here is that each now has a goal, a state and an audit trail.
import { forSite, prisma } from "../prisma";
import { runAgent, say } from "./runtime";
import { titleBrief, editorialStandard } from "../voice";
import { buildCostReport, FINANCE_REPORT_KEY } from "./costs";
import { linkArticle } from "../keyword-registry";

/* ------------------------------------------------- held articles, swept */

// QA holding a draft used to be the end of it. A held article sits at review
// with qaPassed false, publish-due will not touch it, nothing re-drafts it, and
// it waits for a human who is deliberately not in this loop: "SIC Codes" sat
// like that overnight purely because the draft had been cut off mid-sentence.
//
// So a held article goes back to the queue and is written again. Three attempts
// and no more, because a topic that fails QA three times is not a flaky draft,
// it is a bad topic, and retrying for ever would just bill for the same
// rejection every hour. The attempt count is the number of Editor runs against
// the article: those are recorded whether the draft passed or was held, so
// nothing extra needs storing.
//
// No model call here. It is a sweep, and it runs before the Director so a
// recovered article is back in the queue in time for the same tick to write it.
// Was 3. Dropped to 2 on 18 Aug 2026 on cost evidence, not taste.
//
// Over the previous 8 days, passes beyond the first cost $7.23 on Smart SME —
// 30% of everything that title spent — and 24 of its 53 drafted articles went
// round more than once. Fleet, which re-edits less, ran at half the cost per
// published article on the same code.
//
// 2 means one draft plus one repair. The repair pass is where nearly all the
// value is: an article that is still held after being told once what is wrong
// is usually wrong at the brief, not the prose, and a third pass mostly buys a
// more expensive way of reaching the same hold.
//
// Articles are parked as "idea", not deleted, so nothing is lost and the
// research survives for a recommission.
const MAX_DRAFT_ATTEMPTS = 2;

// One more repair, but only for an article that is nearly there.
//
// The gate passes an article only when it lists ZERO issues, so a piece
// scoring 83 with a single fixable note - "fix the six-year vs seven-year
// contradiction", "attribute the 900-courses figure" - is held exactly like a
// bad one. It then gets ONE repair, and if that fixes the fault while the gate
// notices a different one, the article is parked for good.
//
// Golf Resort Magazine had FIFTEEN articles in that hole on 4 September and
// published five all week: scores of 78, 79, 80, 82, 83, each needing one
// small correction, all abandoned. Airport, whose drafts come back cleaner,
// published eighteen.
//
// So a near-miss earns a third go and a genuinely weak draft still stops at
// two. The cost argument that set this to 2 was measured when a repair was an
// Opus redraft; repair runs on Sonnet now, and a third pass on a piece already
// scoring in the high seventies is the cheapest article on the shelf.
const NEAR_MISS_SCORE = 75;
const MAX_ATTEMPTS_NEAR_MISS = 3;

function attemptsAllowed(qaReport) {
  try {
    const score = JSON.parse(qaReport || "{}").score;
    if (typeof score === "number" && score >= NEAR_MISS_SCORE) return MAX_ATTEMPTS_NEAR_MISS;
  } catch {
    // An unreadable report is not evidence of quality: fall through to strict.
  }
  return MAX_DRAFT_ATTEMPTS;
}

export async function sweepHeldArticles(site) {
  const db = forSite(site.id);
  const held = await db.article.findMany({
    where: {
      status: "review",
      qaPassed: false,
      // NOT_AN_INTERVIEW. draftInterviewArticle leaves its work in "review"
      // with qaPassed false, because it never runs QA: the piece is already
      // finished, in the subject's own words, waiting for a person to publish
      // it. This sweep read that as a draft the Editor had failed and sent it
      // back to be written again from the title.
      //
      // On 14 Nov 2026 it did exactly that to Tom Morphew of Full Circle Farms
      // Sussex. His real answers were drafted at 07:09; at 17:05 the Editor
      // rewrote the piece into an invented business with a £3,750 tenancy,
      // £68,480 of turnover, a 60-share veg box scheme and 150 hens, none of
      // which exists. QA scored the invention 88 and it auto-published.
      interviewTargets: { none: {} },
    },
    select: { id: true, title: true, qaReport: true },
  });

  const result = { retried: 0, abandoned: 0 };
  for (const a of held) {
    // Attempts within THIS drafting cycle, not across the article's whole life.
    //
    // Counting every Editor run ever meant a parked article could never come
    // back: recommission it, give it a proper brief and a real source, and it
    // is abandoned again on the first tick because the counter still holds the
    // three failures from the original attempt. The Claude watermarking piece
    // was permanently unpublishable that way — redrafted successfully from a
    // verified source at 15:45 on 17 August, parked three minutes later having
    // been allowed no repair pass at all.
    //
    // A fresh draft starts a fresh cycle, so only count from the most recent
    // one. Old runs stay on the record for costing; they just stop voting.
    const lastDraft = await db.agentRun.findFirst({
      where: { agentKey: "editor", articleId: a.id, summary: { startsWith: "Drafted" } },
      orderBy: { startedAt: "desc" },
      select: { startedAt: true },
    });
    const attempts = await db.agentRun.count({
      where: {
        agentKey: "editor",
        articleId: a.id,
        ...(lastDraft ? { startedAt: { gte: lastDraft.startedAt } } : {}),
      },
    });

    const allowed = attemptsAllowed(a.qaReport);
    if (attempts >= allowed) {
      // Parked, not deleted. Nothing picks "idea" up again, so it leaves the
      // pipeline without throwing away the research behind it.
      await db.article.update({
        where: { id: a.id },
        data: { status: "idea", scheduledFor: null },
      });
      // say() imported from runtime takes the site id first. The four-argument
      // say() used throughout the agents below is a DIFFERENT one, bound to the
      // run by runAgent. Called with five arguments this wrote the title into
      // toKey, Prisma rejected it as not an AgentKey, and the throw took the
      // whole tick down before the Director ever ran.
      await say(
        site.id,
        "editor",
        "director",
        `Gave up on "${a.title.slice(0, 60)}"`,
        `QA held it ${attempts} times (budget ${allowed}). Parked as an idea rather than drafted again.`,
        "conflict"
      );
      result.abandoned++;
    } else {
      // Body and report deliberately kept. They are what the Editor repairs
      // against: clearing them here is what forced a full rewrite and turned a
      // lowercase "royal Mail" into a binned article three drafts later.
      await db.article.update({
        where: { id: a.id },
        data: { status: "drafting", scheduledFor: null },
      });
      result.retried++;
    }
  }
  return result;
}

/* ------------------------------------------------- stalled drafts, freed */

// A draft whose run was killed is never picked up again by anything.
//
// reapStaleRuns closes the RUN: it marks the row failed and puts the agent back
// on idle. Nothing puts the ARTICLE back. It stays at "drafting" for ever,
// where sweepHeldArticles cannot see it (that sweep only looks at "review")
// and no agent re-drafts it.
//
// That matters because the Director refuses to commission while a title has
// drafts in progress, so a handful of dead drafts silently stops a title
// producing anything at all. Dental Business News had three, idle 236, 116 and
// 30 hours, and its Director reported "nothing to do: 3 drafting" on every
// tick: one article published in the seven days to 11 December 2026 against a
// target of fourteen, with no failure visible anywhere on the page.
//
// PARKING IS ONE WAY. "idea" is a terminal state: nothing picks it up again
// (see the note on sweepHeldArticles above), and the Director does not
// re-commission an existing article, it creates a new one. So this sweep must
// have POSITIVE evidence that a drafting run started and died. The absence of a
// live run is not that evidence, and reading it as such threw away work.
//
// The first version of this sweep tested only for a live run and waited two
// hours. Two hours is indeed longer than any RUN (reaped at five minutes,
// function limit sixty seconds) but it is far shorter than the wait for the
// Editor's TURN. One worker agent runs per tick and the Editor is fourth in the
// ladder, so in the week to 17 December 2026 Travel Business News averaged one
// worker run every 5.1 hours: every article the Director commissioned was
// parked before the Editor ever saw it, and the title published nothing at all
// for six days. Across the fleet 48 researched guides, each built from primary
// sources at real cost, were binned the same way.
//
// Twelve hours, and only for an article the Editor has actually opened. An
// article with no editor run has not stalled, it is queued.
const DRAFT_STALL_MS = 12 * 60 * 60 * 1000;

export async function sweepStalledDrafts(site) {
  const db = forSite(site.id);
  const stalled = await db.article.findMany({
    where: {
      status: "drafting",
      updatedAt: { lt: new Date(Date.now() - DRAFT_STALL_MS) },
      // Same guard as the held sweep: an interview is finished work in the
      // subject's own words and must never be sent back to be rewritten.
      interviewTargets: { none: {} },
    },
    select: { id: true, title: true },
  });
  if (!stalled.length) return { freed: 0, queued: 0 };

  const freed = [];
  let queued = 0;
  for (const a of stalled) {
    // Never opened by the Editor, so there is no dead run to clean up. It is
    // waiting its turn on a title whose ticks are scarce. Leave it alone.
    const attempted = await db.agentRun.count({
      where: { articleId: a.id, agentKey: "editor" },
    });
    if (!attempted) {
      queued++;
      continue;
    }

    // If a run is genuinely still open on this article, leave it alone. Only
    // reapStaleRuns decides a run is dead, and it has already had its turn
    // earlier in this same tick.
    const live = await db.agentRun.count({ where: { articleId: a.id, endedAt: null } });
    if (live) continue;

    await db.article.update({
      where: { id: a.id },
      data: { status: "idea", scheduledFor: null },
    });
    await say(
      site.id,
      "editor",
      "director",
      `Parked "${String(a.title || "").slice(0, 60)}"`,
      "The Editor opened it and the run was killed without finishing. Parked as an idea: the brief and research survive on the article, but nothing will pick it up on its own.",
      "report"
    );
    freed.push(a.id);
  }
  return { freed: freed.length, ...(queued ? { queued } : {}) };
}

/* ------------------------------------------------------------------ editor */

export async function runEditor(site, trigger = "topic_commissioned", opts = {}) {
  const db = forSite(site.id);
  return runAgent(site, "editor", trigger, "Writing the next commissioned article", async ({ progress, say }) => {
    // Anything carrying a brief was asked for by name, so it is written first;
    // everything else is oldest first. Without this a request would join the back
    // of a queue a dozen deep and not be written for days, which would make
    // commissioning it pointless.
    //
    // A trending topic goes ahead even of that. A spike lasts a day or two and
    // the first decent article takes Top Stories; a brief from last Tuesday
    // will be just as good written an hour later.
    const { trendingArticleIds, spentOn, TREND_COST_CAP_USD, TREND_PASS_ESTIMATE_USD, TREND_HARD_CAP_USD } = await import("../trending");
    const { currentRunCost } = await import("./meter");
    const trendIds = await trendingArticleIds(site.id);
    // A wake for one named article works on THAT article. Without this, Push
    // live on one trending piece drafted whichever trending piece was oldest:
    // on 5 October TalkTalk, G7 and the Medicare piece each took several runs
    // started in the same minute, which is most of why they cost over £1.
    const asked = opts?.articleId
      ? await db.article.findFirst({ where: { id: opts.articleId, status: "drafting" } })
      : null;
    const article =
      asked ||
      (trendIds.length &&
        (await db.article.findFirst({
          where: { id: { in: trendIds }, status: "drafting" },
          orderBy: { createdAt: "asc" },
        }))) ||
      (await db.article.findFirst({
        where: { status: "drafting", brief: { not: null } },
        orderBy: { createdAt: "asc" },
      })) ||
      (await db.article.findFirst({
        // NOT_AN_INTERVIEW, belt and braces: whatever puts a row into
        // "drafting", the Editor must never be the one writing an interview.
        where: { status: "drafting", interviewTargets: { none: {} } },
        orderBy: { createdAt: "asc" },
      }));
    if (!article) return { summary: "Nothing commissioned, queue empty" };

    // The trending cost ceiling. A piece that has already used enough that one
    // more pass would likely carry it over is not written again by the engine;
    // it is parked for a person, with the reason, and the queue moves on.
    const isTrend = trendIds.includes(article.id);
    const spent = isTrend ? await spentOn(site.id, article.id) : 0;
    // A commissioned piece has to run (JB, 2 Dec 2026: nine finished drafts
    // had been parked at the ceiling over notes a repair would have fixed, the
    // money spent and the spike missed). So the 40p ceiling now only stops a
    // fresh draft from starting; a piece that is already written is repaired
    // up to the hard stop, because abandoning it wastes what it cost.
    const ceiling = article.body ? TREND_HARD_CAP_USD : TREND_COST_CAP_USD;
    if (isTrend && spent + (article.body ? 0 : TREND_PASS_ESTIMATE_USD) >= ceiling) {
      await db.article.update({ where: { id: article.id }, data: { status: article.body ? "review" : "idea", scheduledFor: null } });
      await say("director", `Cost ceiling reached on "${article.title.slice(0, 50)}"`,
        `${spent.toFixed(2)} spent of a ${TREND_COST_CAP_USD} ceiling. Left for a person: open it and use Fix and publish, or withdraw it.`, "report");
      return { summary: `Stopped at the cost ceiling: "${article.title.slice(0, 50)}"`, articleId: article.id };
    }

    // A piece that already has a body and a verdict was held by QA, not
    // commissioned from scratch. Rewriting it would throw away a good article
    // over a missing meta description, so the faults get fixed in place.
    const repairing = Boolean(article.body && article.qaReport);
    const drafting = await import("../drafting");

    let res;
    if (repairing) {
      await progress(`Fixing what QA flagged on "${article.title.slice(0, 55)}"`);
      try {
        res = await drafting.repairArticle(site, article.id);
      } catch (e) {
        // A repair that cannot start must never become the queue's problem.
        // The Editor always takes the oldest article in "drafting", so a throw
        // here means the same piece is picked again on the next tick and the
        // whole engine stops behind it: that is exactly how the site published
        // nothing between Saturday 13:35 and Monday morning. Falling back to a
        // full redraft costs a drafting call, which is worth far less than a
        // stalled queue, and it always leaves the article in a new state.
        await say("director", `Could not repair "${article.title.slice(0, 50)}"`,
          `${e.message}. Redrafting from scratch instead so the queue keeps moving.`, "report");
        await progress(`Repair failed, redrafting "${article.title.slice(0, 50)}"`);
        res = await drafting.draftArticle(site, article.id);
      }
    } else {
      await progress(`Drafting "${article.title.slice(0, 60)}"`);
      res = await drafting.draftArticle(site, article.id);
    }

    // A held trending piece is repaired in the same run, once. On the ordinary
    // path a hold waits for the Director to sweep it back and then for another
    // Editor turn, an hour or more; the first trend commissioned, on 2 October,
    // sat held for a missing </p> while the spike it was written for went by.
    // This used to need room for a whole estimated pass under the ceiling, so
    // a first draft costing 27-47p could never be repaired: from 19-24 Nov
    // 2026 two pieces scoring 82 with a "publish" verdict were parked over a
    // headline word order and one unattributed tour name. The one repair now
    // runs whenever the piece is still under the ceiling, at low effort since
    // it fixes named faults rather than rewriting. It can finish a little over
    // the ceiling; nothing starts once a piece is past it.
    //
    // Since 2 Dec 2026: up to two repairs in the run, each while the piece is
    // under the hard stop, so a held piece is normally fixed and on its way
    // before the next refresh rather than parked for a person.
    for (let fix = 0; fix < 2; fix++) {
      if (!isTrend || res.qaPassed || res.parked) break;
      if (spent + currentRunCost() >= TREND_HARD_CAP_USD) break;
      await progress(`QA held trending "${article.title.slice(0, 50)}", repairing now (${fix + 1} of 2)`);
      try {
        res = await drafting.repairArticle(site, article.id, undefined, { effort: "low" });
      } catch (e) {
        await say("director", `Could not repair trending "${article.title.slice(0, 50)}"`, e.message, "report");
        break;
      }
    }
    // A repair that moved nothing parks the piece, which for a trend means a
    // finished commission thrown away (Trump and China risks, Smart SME, 2 Dec
    // 2026). One fresh draft instead, while under the hard stop: a new draft
    // does not carry the old one's sticking point.
    if (isTrend && res.parked && res.unmoved && spent + currentRunCost() < TREND_HARD_CAP_USD) {
      await progress(`Repair stuck on "${article.title.slice(0, 50)}", redrafting`);
      await db.article.update({ where: { id: article.id }, data: { status: "drafting" } });
      res = await drafting.draftArticle(site, article.id).catch((e) => ({ ...res, issues: [e.message] }));
    }

    // A parked piece was not drafted and was not held: it was stopped, either
    // before writing because there was nothing to write from, or after a repair
    // that moved nothing. Reporting it as "Drafted but held" would put a piece
    // that cost nothing next to one that cost three Opus passes, in the same
    // words, in the summary line the daily report reads.
    if (res.parked) {
      // A trend with nothing readable anywhere can never be written, so it is
      // withdrawn rather than left on the Trending tab as "Parked" for good,
      // which also frees the title's daily slot. Rare since commissioning
      // checks sources first (trendHasSources).
      if (isTrend && !res.unmoved && !article.body) {
        await prisma.trendingTopic
          .updateMany({ where: { articleId: article.id, status: "commissioned" }, data: { status: "withdrawn" } })
          .catch(() => null);
      }
      await say(
        "director",
        `Parked "${res.title.slice(0, 60)}"`,
        (res.issues || []).join("; ").slice(0, 400),
        "report"
      );
      return {
        summary: `${res.unmoved ? "Parked, repair moved nothing" : "Parked before drafting"} "${res.title.slice(0, 55)}"`,
        articleId: article.id,
      };
    }

    if (!res.qaPassed) {
      await say("director", `QA held "${res.title.slice(0, 60)}"`, (res.issues || []).join("; ").slice(0, 400), "conflict");
    } else {
      await say("designer", `Draft ready: ${res.title.slice(0, 60)}`, "Needs a header image before it can be scheduled.", "request");
    }
    const verb = repairing ? (res.qaPassed ? "Fixed and passed" : "Fixed but still held") : res.qaPassed ? "Drafted" : "Drafted but held";
    return {
      summary: `${verb} "${res.title.slice(0, 60)}"`,
      articleId: article.id,
    };
  });
}

/* -------------------------------------------------------------- designer */

// How many goes the Designer gets at one article before it stops and asks for
// help. There was no limit: an article the picture gate would never pass was
// re-searched every half hour for as long as it sat in the queue, and the two
// worst cases ran twelve and six times, each reporting success. The cap is what
// turns that into one legible request for art direction.
// Two, not four. With the gate defaulting to yes, a picture that is going to
// be found is found on the first go; four attempts simply bought four rounds
// of an argument the gate no longer has. The picture desk spent £0.76 of a
// £2.25 day on 28 August and £4 across the bank holiday for one article.
//
// Three since 15 September 2026, because running out now RETIRES the article
// instead of leaving it in the queue asking for art direction nobody gives.
const MAX_IMAGE_ATTEMPTS = 3;
// Trending pieces get six. A failed attempt costs about a penny, and the three
// pieces parked for want of a picture from 21-24 Nov 2026 had all passed QA
// (scores 82-86) and spent 15-36p each: three more goes is the cheapest way
// to save a finished article.
const MAX_TREND_IMAGE_ATTEMPTS = 6;

// Failed goes at the article's CURRENT headline.
//
// This counted runs since article.updatedAt, meaning to reset only when the
// headline was rewritten. But fill-schedule rewrites scheduledFor on every
// rebalance, which bumps updatedAt, so the count went back to zero every half
// hour: Zoox failed 37 times and Mews 11, each always "on attempt 1/2", each
// taking the picture desk's first turn and, because a batch stops at its first
// failure, blocking every article behind it. On 15 September Mews held Golf's
// only two finished pieces out of the queue after a credit outage.
//
// A failure summary quotes the headline it searched against, so matching on
// that gives exactly the intended rule: the same headline accumulates, a new
// one starts fresh. The Zoox headline rewrite of 14 September found a picture
// on its first go.
const failedAttemptsAt = (runs, article) => {
  const quoted = `"${article.title.slice(0, 40)}`;
  return runs.filter(
    (r) => r.articleId === article.id && /No image on attempt/.test(r.summary || "") && (r.summary || "").includes(quoted)
  ).length;
};

/**
 * Whether the Designer has anything it can actually act on.
 *
 * The worker ladder used to ask a bare count - "any article with no image?" -
 * which stayed true after every waiting article had burned its four attempts.
 * The Designer then won the tick, announced "art direction needed" and did
 * nothing, every half hour, for the rest of the day. On 20 August 2026 that
 * no-op held the ladder above the Editor and Researcher on all three titles
 * at once: topic supply had been fixed the day before and never got a turn.
 * Same counting rule as runDesigner, so the two can never disagree.
 */
export async function imageWorkAvailable(db) {
  const waiting = await db.article.findMany({
    where: { status: { in: ["review", "approved"] }, imageUrl: null },
    take: 10,
    select: { id: true, title: true },
  });
  if (!waiting.length) return false;
  const runs = await db.agentRun.findMany({
    where: { agentKey: "designer", articleId: { in: waiting.map((a) => a.id) } },
    select: { articleId: true, summary: true },
  });
  return waiting.some((a) => failedAttemptsAt(runs, a) < MAX_IMAGE_ATTEMPTS);
}

/**
 * A picture this title has already published in the same section, for a
 * trending piece no fresh picture could be found for. Taken from articles at
 * least a fortnight old so the same image does not sit twice on a front page,
 * and never a person's photo or a name card, which belong to one story only.
 */
async function standInPicture(db, article) {
  // A fortnight old first; then anything already published, because a title
  // launched on 18 Nov 2026 (Stadium and Arena) had nothing that old, and the
  // Bears piece parked after six goes on 2 Dec with no stand-in to take.
  for (const days of [14, 0]) {
    const found = await standInFrom(db, article, new Date(Date.now() - days * 864e5));
    if (found) return found;
  }
  return null;
}

async function standInFrom(db, article, before) {
  const pick = async (category) => {
    const rows = await db.article.findMany({
      where: { id: { not: article.id }, status: "published", imageUrl: { not: null }, publishedAt: { lt: before }, ...(category ? { category } : {}) },
      orderBy: { publishedAt: "desc" },
      take: 60,
      select: { imageUrl: true, imageAlt: true, imageCredit: true, imageSource: true, subjectKind: true, type: true },
    });
    const ok = rows.filter(
      (r) => !["person", "site"].includes(r.subjectKind) && !/^(card|person|headshot|site:)/i.test(r.imageSource || "") && !/interview/i.test(r.type || "")
    );
    return ok.length ? ok[Math.floor(Math.random() * Math.min(ok.length, 30))] : null;
  };
  const r = (article.category && (await pick(article.category))) || (await pick(null));
  return r ? { imageUrl: r.imageUrl, imageAlt: r.imageAlt, imageCredit: r.imageCredit, imageSource: r.imageSource } : null;
}

export async function runDesigner(site, trigger = "draft_ready") {
  const db = forSite(site.id);
  return runAgent(site, "designer", trigger, "Sourcing a header image", async ({ progress, say }) => {
    // Newest first, as before, but skipping anything that has already had its
    // four goes — otherwise one unphotographable article at the front of the
    // queue blocks every article behind it, which is exactly what a retry limit
    // has to avoid. AgentRun.articleId is written when the article is picked,
    // so it counts attempts including the ones that crashed.
    const waiting = await db.article.findMany({
      where: { status: { in: ["review", "approved"] }, imageUrl: null },
      // Soonest slot first. This was newest-first, which treats an article due
      // at 07:30 tomorrow exactly like one due on Friday - and on 2 September
      // that cost four titles their 07:30 round: every one of them was still
      // queueing for a picture at the moment publish-due looked, and got its
      // image between 08:06 and 09:06. Postgres sorts NULLs last on ASC, so
      // unslotted work waits behind anything with a time on it, which is right.
      orderBy: [{ scheduledFor: "asc" }, { createdAt: "desc" }],
      take: 10,
      select: {
        id: true,
        title: true,
        keyphrase: true,
        category: true,
        updatedAt: true,
        scheduledFor: true,
        // The page the story was written from. The picture desk asks it for a
        // photograph before it asks a stock library.
        sourceUrl: true,
        sourceItem: { select: { link: true } },
        // A person story never goes to stock: see lib/person-image.js.
        type: true,
        body: true,
        subjectKind: true,
        subjectName: true,
        subjectRole: true,
        subjectOrg: true,
      },
    });
    // Titles that only run the actual site or person: lib/actual-picture.js.
    const { actualPictureOnly, actualPicture, coversType, knownSubject, heldKind } = await import("../actual-picture");
    const strictTitle = await actualPictureOnly(site);
    const strictNews = (a) => strictTitle && coversType(a.type);
    // Trending work first, whatever its slot. It has no slot yet (fill-schedule
    // only places it once it can publish), so the NULLs-last rule above would
    // put it behind the whole week, and outside the ten taken here at all.
    const { trendingArticleIds } = await import("../trending");
    const trendIds = await trendingArticleIds(site.id);
    if (trendIds.length) {
      const rushed = await db.article.findMany({
        where: { id: { in: trendIds }, status: { in: ["review", "approved"] }, imageUrl: null },
        select: { id: true, title: true, keyphrase: true, category: true, updatedAt: true, scheduledFor: true, sourceUrl: true, sourceItem: { select: { link: true } },
          ...(strictTitle ? { type: true, body: true, subjectKind: true, subjectName: true, subjectRole: true, subjectOrg: true } : {}) },
      });
      const ids = new Set(rushed.map((a) => a.id));
      waiting.splice(0, waiting.length, ...rushed, ...waiting.filter((a) => !ids.has(a.id)));
    }
    if (!waiting.length) return { summary: "Every article already has an image" };

    // Runs since the article was last touched, not runs ever — the same rule the
    // Editor's counter follows, for the same reason. An article the picture desk
    // has given up on is fixed by changing the thing it is searching against, so
    // rewriting the headline has to hand it a fresh set of attempts. A failed
    // attempt does not write to the article, so updatedAt still marks the last
    // real edit.
    // See failedAttemptsAt: counted per headline, not per last edit.
    const priorRuns = await db.agentRun.findMany({
      where: { agentKey: "designer", articleId: { in: waiting.map((a) => a.id) } },
      select: { articleId: true, summary: true },
    });
    const attemptsOn = (article) => failedAttemptsAt(priorRuns, article);
    const trendSet = new Set(trendIds);
    const maxFor = (article) => (trendSet.has(article.id) ? MAX_TREND_IMAGE_ATTEMPTS : MAX_IMAGE_ATTEMPTS);

    // Anything already out of attempts is retired before the desk looks at the
    // rest. The retirement below only fires on a failing run, and an exhausted
    // article is skipped so never fails again: without this sweep it would sit
    // on the shelf holding a slot indefinitely, which is where the pre-fix
    // strays like the 26-attempt waxing guide already are.
    const exhausted = waiting.filter((a) => attemptsOn(a) >= maxFor(a));
    for (const a of exhausted) {
      // A trending piece out of goes takes a stand-in here too, never parked.
      // Except where the title only runs the actual site or person.
      if (trendSet.has(a.id) && !(strictNews(a) && (!a.subjectKind || heldKind(a.subjectKind)))) {
        const standIn = await standInPicture(db, { ...a, category: a.category });
        if (standIn) {
          await db.article.update({ where: { id: a.id }, data: standIn });
          a.standIn = true;
          continue;
        }
      }
      await db.article.update({ where: { id: a.id }, data: { status: "idea", scheduledFor: null } });
      await say(
        "director",
        `Retired for want of a picture: "${a.title.slice(0, 50)}"`,
        `${attemptsOn(a)} failed picture searches at this headline. Parked as an idea, body kept.`,
        "conflict"
      );
    }
    if (exhausted.length) {
      const gone = new Set(exhausted.map((a) => a.id));
      waiting.splice(0, waiting.length, ...waiting.filter((a) => !gone.has(a.id)));
      if (!waiting.length) return { summary: `Retired ${exhausted.length} article(s) no picture could be found for` };
    }

    // More than one picture per turn, while it keeps succeeding.
    //
    // One per tick was set when the gate ran hot and a run cost real money. It
    // no longer does - 6 runs and 5p on the morning of 2 September against 48
    // runs and 70p on 31 August - and the limit had become the bottleneck
    // instead: five articles needing five pictures took five ticks, which is
    // two and a half hours, which is how a 07:30 round gets missed.
    //
    // The batch stops at the FIRST failure, deliberately. Attempts are counted
    // from AgentRun.articleId, and a run records one article, so a batch that
    // carried on past a failure would lose that article's attempt and retry it
    // for ever. A success needs no counting: the article has its picture and
    // leaves the queue.
    const BATCH = 4;
    const cleared = [];
    const held = [];
    let failure = null;

    const article = waiting.find((a) => attemptsOn(a) < maxFor(a));
    if (!article) {
      return {
        summary: `${waiting.length} article(s) waiting on a picture, all past ${MAX_IMAGE_ATTEMPTS} attempts — art direction needed`,
      };
    }

    // One article's turn, lifted out so the loop below can take several.
    const imageOne = async (article, attempt) => {
      const strict = strictNews(article);

      await progress(`Finding an image for "${article.title.slice(0, 55)}"`);
      const { chooseSmartImage, sourceImage } = await import("../images");

      // A story about a person leads with that person, or with a name card
      // while the company is asked for a photo. It never reaches the source
      // og:image or the stock search below, both of which gave Golf's
      // appointment stories a fairway or a company banner.
      if (article.type !== "seo_original") {
        const { pictureForPerson, subjectFields } = await import("../person-image");
        const known = strict ? knownSubject(article) : article.subjectKind
          ? { kind: article.subjectKind, name: article.subjectName, role: article.subjectRole, org: article.subjectOrg }
          : null;
        const { siteCredentials } = await import("../site");
        const { creds } = await siteCredentials(site.id);
        const wp = creds?.wordpress;
        const upload = wp?.url
          ? async (data, contentType, filename) => {
              const { uploadMedia } = await import("../wordpress");
              return uploadMedia(wp, { data, contentType, filename });
            }
          : null;
        const got = await (strict ? actualPicture : pictureForPerson)(site, {
          title: article.title,
          body: article.body,
          sourceUrl: article.sourceUrl || article.sourceItem?.link || null,
          subject: known,
          upload,
        }).catch(() => null);
        if (got?.subject && (strict || !known)) {
          await db.article.update({ where: { id: article.id }, data: subjectFields(got.subject) });
        }
        if (strict && !got) {
          // Could not tell what the story is about, so no stock either. Counts
          // as a go, worded the way failedAttemptsAt reads it.
          return {
            summary: `No image on attempt ${attempt + 1}/${maxFor(article)} for "${article.title.slice(0, 42)}": the subject check could not run`,
            failed: true,
            articleId: article.id,
          };
        }
        if (got?.hold) {
          // Straight to Needs an image, off the shelf: more goes at stock would
          // not help, and a miss here must not stop the articles behind it.
          const who = got.subject.name || `the ${got.subject.kind}`;
          await db.article.update({ where: { id: article.id }, data: { status: "idea", scheduledFor: null } });
          await say(
            "director",
            `Held for a photograph of ${who.slice(0, 60)}: "${article.title.slice(0, 50)}"`,
            "This title only runs the actual site or person, and no such picture was found on the pages reporting the story. It is on Needs an image; adding a photo there sends it back to review.",
            "conflict"
          );
          return { summary: `Held for a photograph of ${who.slice(0, 60)}: "${article.title.slice(0, 50)}"`, held: true, articleId: article.id };
        }
        if (got?.image) {
          await db.article.update({
            where: { id: article.id },
            data: {
              imageUrl: got.image.url,
              imageAlt: got.image.alt,
              imageCredit: got.image.credit,
              imageSource: got.image.source,
            },
          });
          return {
            summary: `${got.image.source === "card:person" ? "Name card" : `Photo of the ${got.subject?.kind || "person"}`} for "${article.title.slice(0, 50)}"`,
            articleId: article.id,
          };
        }
      }

      // The source first. A press release publishes its photograph so that it
      // gets used, and it shows the actual product, site or people - which is
      // both a better picture than stock and the only picture that exists for a
      // named product. Nine finished articles were stuck on 28 August for want
      // of exactly this.
      // Why the source photo was not used is recorded, because a path that
      // fails silently cannot be diagnosed: three deploys were spent guessing at
      // this one before it said anything at all.
      const hostOfUrl = (u) => {
        try {
          return new URL(u).hostname.replace(/^www\./, "");
        } catch {
          return "the source";
        }
      };
      let srcNote = null;
      const src = article.sourceUrl || article.sourceItem?.link || null;
      if (src) {
        // Publishers included, on JB's instruction of 28 August: "I don't care
        // about rights to images right now, that'll be the best way." I had
        // defaulted them off on my own judgement, which cost Smart SME and Golf
        // a whole Sunday - every photograph they needed sat on hoteldive.com,
        // hospitalityinvestor.com and barberevo.com, and the engine was told not
        // to look. His call, clearly given, and narrowing it was not mine to make.
        const found = await sourceImage(site, src, { allowPublishers: true }).catch((e) => {
          srcNote = `source lookup failed: ${String(e.message).slice(0, 80)}`;
          return null;
        });
        if (!found && !srcNote) srcNote = `no usable photo found on ${hostOfUrl(src)}`;
        if (found) {
          const { verifyImage } = await import("../qa");
          const check = await verifyImage({
            site,
            imageUrl: found.url,
            title: article.title,
            keyphrase: article.keyphrase,
            fromSource: true,
          });
          if (!check.ok) srcNote = `source photo refused by the gate: ${check.reason}`;
          if (check.ok) {
            await db.article.update({
              where: { id: article.id },
              data: {
                imageUrl: found.url,
                imageAlt: check.altText,
                imageCredit: `Image: ${found.host}`,
                imageSource: `source:${found.host}`,
              },
            });
            return {
              summary: `Image taken from the source (${found.host}) for "${article.title.slice(0, 44)}"`,
              articleId: article.id,
            };
          }
        }
      }
      const { image, reason, tried } = await chooseSmartImage(site, {
        title: article.title,
        keyphrase: article.keyphrase,
        category: article.category,
        attempt,
      });

      if (!image) {
        // One message, on the last attempt, carrying what the gate actually said.
        // Reporting on every attempt produced six copies of the same sentence and
        // no information; reporting the invented sentence produced none at all.
        const lastGo = attempt + 1 >= maxFor(article);
        // A trending piece is never parked for want of a picture (JB, 2 Dec
        // 2026: four finished, QA-passed pieces were). On its last go it takes
        // a picture this title has already run in the same section, one the
        // gate approved for an older article, never a person or a name card.
        if (lastGo && trendSet.has(article.id)) {
          const standIn = await standInPicture(db, article);
          if (standIn) {
            await db.article.update({ where: { id: article.id }, data: standIn });
            await say("director", `Stand-in picture for "${article.title.slice(0, 50)}"`,
              `No fresh picture passed the gate in ${attempt + 1} goes, so it is running with one of this title's earlier ${article.category || ""} pictures. Swap it on the article page if a better one turns up.`, "report");
            return { summary: `Stand-in image for "${article.title.slice(0, 50)}" after ${attempt + 1} attempts`, articleId: article.id };
          }
        }
        if (lastGo) {
          // Retired, the same way the Editor parks a draft it cannot pass: as an
          // idea, body kept, off the shelf. Leaving it in the queue asked for art
          // direction that never came in a fully automated engine, and meanwhile
          // it held a slot and the desk's first turn. It goes in the kill ledger.
          await db.article.update({
            where: { id: article.id },
            data: { status: "idea", scheduledFor: null },
          });
          await say(
            "director",
            `Retired for want of a picture after ${attempt + 1} attempts: "${article.title.slice(0, 50)}"`,
            [reason, srcNote, ...(tried || []).map((t) => `- ${t}`)].filter(Boolean).join("\n") +
              "\n\nParked as an idea, body kept. A rewritten headline and a return to review gives it a fresh set of attempts.",
            "conflict"
          );
        }
        return {
          summary: `No image on attempt ${attempt + 1}/${maxFor(article)} for "${article.title.slice(0, 42)}": ${reason}${srcNote ? ` | ${srcNote}` : ""}`,
        failed: true,
          articleId: article.id,
        };
      }
      await db.article.update({
        where: { id: article.id },
        data: { imageUrl: image.url, imageAlt: image.alt, imageCredit: image.credit, imageSource: image.source },
      });
      return { summary: `Image approved for "${article.title.slice(0, 50)}"`, articleId: article.id };
    };

    // Work down the queue, soonest slot first, stopping at the first miss.
    for (const a of waiting) {
      if (cleared.length + held.length >= BATCH) break;
      const attempt = attemptsOn(a);
      if (attempt >= maxFor(a)) continue;
      const r = await imageOne(a, attempt);
      if (r.failed) { failure = r; break; }
      (r.held ? held : cleared).push(r.summary);
    }

    if (held.length) {
      return {
        summary: [...held, ...cleared, ...(failure ? [failure.summary] : [])].join(" | "),
        ...(failure ? { articleId: failure.articleId } : {}),
      };
    }
    if (failure) {
      return {
        summary: cleared.length
          ? `${cleared.length} image(s) attached, then: ${failure.summary}`
          : failure.summary,
        articleId: failure.articleId,
      };
    }
    if (!cleared.length) return { summary: `${waiting.length} article(s) waiting on a picture, all past ${MAX_IMAGE_ATTEMPTS} attempts — art direction needed` };
    return {
      summary: cleared.length === 1 ? cleared[0] : `${cleared.length} images attached: ${cleared.join(" | ")}`,
    };
  });
}

/* --------------------------------------------------------------- seo expert */

// Linking is this agent's standing brief, so its turn leads with the linking
// numbers and reports everything else afterwards. The old version summarised
// with whatever one sentence the model happened to return, which meant a sweep
// that found eleven unlinked brand mentions and a sweep that found none read
// exactly the same on the board.
//
// The import is no longer wrapped in .catch(() => ({})). That swallowed a
// genuine module error and quietly fell through to counting keyphrases, so a
// broken audit looked like a successful run with an odd summary.
export async function runSeo(site, trigger = "weekly_audit") {
  const db = forSite(site.id);
  return runAgent(site, "seo", trigger, "Auditing links and search performance", async ({ progress, say }) => {
    const { runSeoAudit, isSeoAgentConfigured, MIN_INTERNAL_LINKS } = await import("../seo-agent");
    const { siteCredentials } = await import("../site");
    const { creds } = await siteCredentials(site.id);
    if (!isSeoAgentConfigured(creds.wordpress)) {
      return { summary: "Standing by: the audit needs ANTHROPIC_API_KEY and this title's WordPress credentials" };
    }

    await progress("Checking recent articles for internal links and unlinked brands");
    const res = await runSeoAudit(site, creds.wordpress);

    const parts = [];
    if (res.brandLinksFiled) parts.push(`${res.brandLinksFiled} brand link(s) queued`);
    if (res.internalFiled) parts.push(`${res.internalFiled} internal link(s) queued`);
    if (!res.brandLinksFiled && !res.internalFiled) parts.push("no new links needed");
    parts.push(`${res.postsAudited} live posts checked`);

    // The Director hears about link debt by name, not as a number. A count
    // tells you nothing you can act on; the titles tell you what is sitting on
    // the site unlinked right now.
    if (res.internalGaps) {
      await say(
        "director",
        `${res.internalGaps} live article(s) below ${MIN_INTERNAL_LINKS} internal links`,
        `The weekly linking pass adds internal links to new articles. Unlinked brand mentions found this sweep: ${
          res.brandsNamed?.length ? res.brandsNamed.join(", ") : "none"
        }.`,
        "report"
      );
    }

    // Kept from the old fallback: a published article with no focus keyphrase
    // cannot be tracked or optimised, and nothing else looks for them.
    const noKeyphrase = await db.article.count({
      where: { status: "published", keyphrase: null },
    });
    if (noKeyphrase) {
      await say("director", `${noKeyphrase} published articles have no focus keyphrase`,
        "These cannot be tracked or optimised until they do.", "report");
    }

    return { summary: `${parts.join(", ")}${res.summary ? `. ${res.summary}` : ""}`.slice(0, 300) };
  });
}

/* ---------------------------------------------------------------- finance */

// Advisory only, by explicit instruction: it reports and warns, and never
// blocks or downgrades another agent's work.
export async function runFinance(site, trigger = "daily_summary") {
  const db = forSite(site.id);
  return runAgent(site, "finance", trigger, "Costing the operation", async ({ think, progress, say }) => {
    await progress("Adding up spend per agent and per article");
    const report = await buildCostReport(site.id);

    await progress("Working out what to recommend");
    const advice = await think({
      maxTokens: 6000,
      system: `You are the Finance Manager of a small AI content operation. You are ADVISORY: you never block or downgrade another agent's work, you tell the Director what you see.

YOUR STANDING BRIEF is to drive down the cost of producing one article, and to keep driving it down. Cost per article is your number. Every report looks for the next saving, even when spend is comfortably inside the monthly target: "we are under budget" is not a finding, it is the starting position. Being inside the target only means the next saving is not urgent, never that you should stop looking.

THE ONE RULE: a saving that costs quality is not a saving, and proposing one is a failure of this job. The following are protected and must NEVER be what you propose cutting:
- Article length. The house standard is 1,800 to 2,600 words with a comparison table and an FAQ. Shorter articles are cheaper because output tokens dominate the bill, which makes "write less" the obvious lever and the forbidden one.
- The editorial and fact-check gates, or the revision pass. These exist because they have caught fabricated sources and defunct companies before publication. Their cost is the point.
- The picture gate that looks at actual pixels, or the resolution floor on header images.
- Publishing cadence. Fewer articles is a smaller bill, not a cheaper article.

WHERE THE REAL SAVINGS ARE. Look for work that is being done at a higher price than it needs, not for work being done at all:
- A mechanical call running on an expensive model. Routing, classifying, picking one of a shortlist and writing a search query are not editorial judgement and belong on the cheap tier.
- Effort or thinking set higher than a task needs. Thinking tokens bill at the output rate.
- The same context resent uncached across many calls, where prompt caching would apply.
- Duplicated work: two systems drafting the same queue, an agent retrying something that already succeeded, candidates fetched and then discarded.
- Failed runs. Every failure is spend with nothing published against it.
- Work that produces something nobody uses.

Give 2 to 4 recommendations, each genuinely actionable and grounded in the numbers supplied. Prefer a specific, named lever over generic advice like "monitor spend". Quantify the saving where the numbers support it, and say "unknown" where they do not. NEVER invent a figure.

If you genuinely cannot find a lever this cycle, say so plainly and name the single measurement that would let you find one next time, rather than padding with advice you cannot support.

Reply ONLY with JSON:
{"headline":"one sentence on the state of costs","recommendations":[{"title":"short","detail":"one or two sentences","saving":"e.g. ~$4/month, or null"}]}`,
      user: `Spend, last 30 days: $${report.spend30.toFixed(4)} across ${report.runs30} agent runs
Spend, last 7 days: $${report.spend7.toFixed(4)}
Published articles, 30 days: ${report.published30}
Cost per produced article (failures included), all in: ${report.perArticle ? "$" + report.perArticle.toFixed(3) : "nothing published yet"}

COST PER ARTICLE BY PIPELINE — this is the number your brief is about:
- Long-form batch publisher: ${report.perArticleScripted ? "$" + report.perArticleScripted.toFixed(3) + " each across " + report.scriptedCount + " article(s), $" + report.scriptedSpend30.toFixed(3) + " total" : "none recorded"}
- Agent pipeline: ${report.perArticleAgent ? "$" + report.perArticleAgent.toFixed(3) + " each, $" + report.agentSpend30.toFixed(3) + " total" : "none recorded"}
Target: about $0.20 per article (16p). The batch publisher writes the long
guides and is the expensive path by design; the agent pipeline writes shorter
pieces. Judge each against what it produces, and do not propose making the long
path cheaper by making it write short.
Projected monthly AI spend at current pace: $${report.projectedMonthly.toFixed(2)}
Fixed infrastructure per month: $${report.fixedMonthly.toFixed(2)}

By agent, last 30 days:
${report.byAgent.map((a) => `- ${a.key}: $${a.cost.toFixed(4)} over ${a.runs} runs (${a.share}% of spend), ${a.tokens.toLocaleString()} tokens`).join("\n")}

Failed runs in the last 30 days: ${report.failed30}${report.failedAgents.length ? ` (${report.failedAgents.join(", ")})` : ""}`,
    });

    let parsed = { headline: null, recommendations: [] };
    try {
      parsed = JSON.parse(advice.replace(/^```json?\s*|\s*```$/g, "").trim());
    } catch {
      const m = advice.match(/\{[\s\S]*\}/);
      if (m) try { parsed = JSON.parse(m[0]); } catch {}
    }

    // Persist for the Costs tab so the page never has to call the model itself.
    await db.engineSetting.upsert({
      // EngineSetting is keyed (siteId, key), so an upsert must name both.
      where: { siteId_key: { siteId: site.id, key: FINANCE_REPORT_KEY } },
      update: { value: JSON.stringify({ ...report, ...parsed, generatedAt: new Date().toISOString() }) },
      create: { key: FINANCE_REPORT_KEY, value: JSON.stringify({ ...report, ...parsed, generatedAt: new Date().toISOString() }) },
    });

    const worst = report.byAgent[0];
    if (worst && worst.share > 55 && report.spend30 > 1) {
      await say("director", `${worst.key} is ${worst.share}% of all spend`,
        `$${worst.cost.toFixed(2)} of $${report.spend30.toFixed(2)} over 30 days. Worth checking it is not retrying.`, "report");
    }
    if (report.failed30 > 3) {
      await say("director", `${report.failed30} failed agent runs in 30 days`,
        `Failures still cost tokens: ${report.failedAgents.join(", ")}.`, "report");
    }

    return {
      summary:
        `30 days: $${report.spend30.toFixed(2)} over ${report.runs30} runs` +
        (report.perArticle ? `, $${report.perArticle.toFixed(2)} per article` : "") +
        `, projecting $${report.projectedMonthly.toFixed(2)}/month`,
    };
  });
}

/* ---------------------------------------------------------------- director */

// Everything reports here. The Director's real job is arbitration: the SEO goal
// and the quality goal genuinely pull against each other, and something has to
// decide which wins for a given piece.
export async function runDirector(site, trigger = "tick") {
  const db = forSite(site.id);
  return runAgent(site, "director", trigger, "Reviewing the team", async ({ think, progress, say }) => {
    // Section coverage is measured against the title's live site, so the
    // Director needs its WordPress credential the same as the Editor does.
    const { siteCredentials } = await import("../site");
    const { creds } = await siteCredentials(site.id);

    await progress("Reading open reports from the team");
    const open = await db.agentMessage.findMany({
      where: { toKey: "director", resolved: false },
      orderBy: { createdAt: "desc" },
      take: 15,
    });

    const proposed = await db.researchTopic.findMany({
      // JB's own suggestions are deliberately excluded: they are handled below,
      // and listing them here would let the Director strike out the very thing
      // it was asked for.
      where: { status: "proposed", source: { not: "jb" } },
      orderBy: [{ score: "desc" }],
      take: 10,
    });
    const inFlight = await db.article.count({ where: { status: "drafting" } });
    // The finished shelf, which the in-flight guard below cannot see. Without
    // this the Director kept commissioning at full pace after the daily targets
    // were halved on 22 August: the weekend wrote 42 articles into 12 slots at
    // 25p each, and the surplus became an 18-article bank. Two days of stock is
    // a buffer; more is money turned into news that publishes stale. JB's own
    // requests still bypass this, exactly as they bypass the in-flight guard.
    //
    // Three days since 14 September 2026, at JB's ask to get ahead for the week.
    // Two left no slack for a stuck picture: on 12-13 September titles holding
    // two days of stock still published into empty slots, and Golf opened that
    // Monday with one imaged day in hand. Three is the ceiling, not a step
    // towards more: past it the shelf is news published stale.
    const SHELF_DAYS = 3;
    const banked = await db.article.count({
      where: { status: { in: ["review", "approved"] }, qaPassed: true },
    });
    const shelfFull = banked >= SHELF_DAYS * Math.max(1, Math.round(Number(site.articlesPerDayTarget) || 3));
    const needsImage = await db.article.count({ where: { status: { in: ["review", "approved"] }, imageUrl: null } });

    const actions = [];

    // A suggestion from JB jumps the queue and ignores the backlog guard below.
    // That guard exists to stop the team drafting speculative work nobody asked
    // for, and a request from the publisher is the opposite of speculative — with
    // a dozen articles already in flight it would otherwise never be picked up at
    // all. Oldest first, one per tick, so a burst of ideas still comes out in the
    // order they were asked for.
    const requested = await db.researchTopic.findFirst({
      where: { status: "proposed", source: "jb" },
      orderBy: { createdAt: "asc" },
    });
    if (requested) {
      const { alreadyCovered } = await import("./dedupe");
      const clash = await alreadyCovered(site, requested.title);
      if (clash) {
        // Even JB's own requests get this check. Writing the same guide twice
        // helps nobody, and two near-identical pages compete with each other in
        // search rather than adding a second entry point.
        await db.researchTopic.update({
          where: { id: requested.id },
          data: { status: "rejected", rationale: `Already covered by "${clash.title}" (${clash.status})` },
        });
        await say("director", `Skipped a request already covered`, `"${requested.title}" duplicates "${clash.title}"`, "report");
        actions.push(`skipped duplicate request "${requested.title.slice(0, 40)}"`);
      // Claimed first, for the same reason as the Director's own pick below.
      } else if ((await db.researchTopic.updateMany({ where: { id: requested.id, status: "proposed" }, data: { status: "commissioned" } })).count) {
      await progress(`Commissioning JB's request: ${requested.title.slice(0, 50)}`);
      const jbArticle = await db.article.create({
        data: {
          title: requested.title,
          type: "seo_original",
          status: "drafting",
          brief: requested.query || null,
        },
      });
      await db.researchTopic.update({ where: { id: requested.id }, data: { status: "commissioned", articleId: jbArticle.id } });
      if (requested.query) await linkArticle(site, requested.query, jbArticle.id);
      await say("editor", `Commissioned by JB: ${requested.title.slice(0, 60)}`, requested.query || null, "request");
      actions.push(`commissioned JB's request "${requested.title.slice(0, 50)}"`);
      }
    }

    // Commission work only when the queue is genuinely short. Drafting articles
    // nobody publishes is the most expensive mistake this system can make.
    //
    // The Researcher is deliberately given a wide brief so the site stays
    // topical and covers every kind of SME. The Director is the backstop: it
    // commissions the best fit and can strike out anything that has wandered
    // too far, rather than the Researcher self-censoring into a narrow rut.
    if (shelfFull) {
      actions.push(`shelf full (${banked} banked, target ${site.articlesPerDayTarget}/day) — commissioning nothing`);
    }
    // A title Google has gone cold on gets a few of these a week, not dozens.
    const { commissioningHeld } = await import("../recovery");
    const recovering = await commissioningHeld(site);
    if (recovering) actions.push("in Google recovery: this week's ordinary commissions are used");
    if (!shelfFull && !recovering && inFlight < 2 && proposed.length) {
      // Strike anything the site already covers before the model ever sees it.
      // Cheaper and more reliable than asking it to spot duplicates: this is an
      // exact lookup against the article table, not a judgement call, and it
      // stops the shortlist being filled with work already done.
      const { coverageCheck } = await import("./dedupe");
      const fresh = [];
      const nearMisses = new Map();
      for (const t of proposed) {
        const { certain, maybe } = await coverageCheck(site, t.title);
        if (certain) {
          await db.researchTopic.update({
            where: { id: t.id },
            data: { status: "rejected", rationale: `Already covered by "${certain.title}" (${certain.status})` },
          });
          actions.push(`struck duplicate "${t.title.slice(0, 40)}"`);
          continue;
        }
        // Close but not conclusive. Passed to the model with the article it
        // resembles rather than rejected here, because at this range the two
        // are as likely to be a genuine second angle as a repeat.
        if (maybe) nearMisses.set(t.id, maybe);
        fresh.push(t);
      }
      if (!fresh.length) {
        await say("researcher", "Every proposed topic is already covered", "The queue needs genuinely new ground, not variations on published articles.", "request");
      }
      // Keep a seat for a small-firm story.
      //
      // These score low and always will: `score` measures search opportunity,
      // and a rest home in Lyndhurst has none of it next to "best CRM for small
      // business UK". Their worth is the opposite thing, a named small company
      // with a real reason to link back, which is the one currency this site
      // cannot write its way to. Ranked on score alone they never reach the
      // shortlist and the whole lane is decorative. So one gets a seat whenever
      // one exists, taking the lowest-scoring ordinary topic's place. A seat,
      // not a pass: the Director still weighs it against the rest below and can
      // strike it out like anything else.
      const shortlist = fresh.slice(0, 6);
      if (!shortlist.some((t) => t.source === "chamber")) {
        const smallFirm = fresh.find((t) => t.source === "chamber");
        if (smallFirm) shortlist.splice(Math.max(0, shortlist.length - 1), 1, smallFirm);
      }
      if (shortlist.length) {
      const { sectionGaps, gapBriefing } = await import("../sections");
      const gaps = await sectionGaps(site, creds.wordpress);
      const quota = gapBriefing(gaps, site.sectionTarget);

      // The Director's standing brief is to hold the publication's shape, which
      // it cannot do without being shown the shape. Measured over commissions
      // rather than published articles so drift is caught while it is still
      // being commissioned, not a month later when it is already on the site.
      const recent = await db.article.findMany({
        orderBy: { createdAt: "desc" },
        take: 20,
        select: { type: true },
      });
      const wireShare = recent.length
        ? Math.round((recent.filter((a) => a.type === "pr_rewrite").length / recent.length) * 100)
        : 0;
      const shortBy = Object.fromEntries(gaps.map((g) => [g.name, g.commissionable ? g.short : 0]));
      const verdict = await think({
        maxTokens: 6000,
        system: `${titleBrief(site)}
${editorialStandard(site)}
You are the Director. The publication covers anything genuinely useful to those readers, across every one of its sections.

YOUR STANDING BRIEF is to hold the shape of the publication. This title is a reference library that also runs a newsroom, and the newsroom is the half that gives a reader a reason to come back tomorrow and puts it on the media lists PR agencies work from. Left alone that balance drifts towards evergreen every time, because a guide can always be commissioned and news can only be found. Catching that drift is your job and nobody else's: no other agent sees the mix.

THE TARGET is roughly one commission in three coming from the wire. The current figure is given to you below.
- Below target: when a wire topic is anywhere near the best on merit, commission it.
- At or above target: judge purely on merit and ignore the mix entirely.
- NEVER commission a weak wire item to hit the number, and never strike out a strong topic because the mix already looks healthy. The mix is a tiebreak, exactly like the section quota.

THE HARD LINE, which outranks the target: news must be tied to a real event actually on the wire. You cannot commission news into existence. If nothing on the wire is worth writing, commission the best guide and let the figure sit low. A fabricated or backdated news story is a far worse outcome than a quiet week, and the section quota is deliberately built so it can never ask you for one. The formats and their tiers are in the editorial standard above, and you may never promote a format up a tier.

Range is wanted, so judge generously. Only strike a topic out if it genuinely serves someone other than the readers named at the top of this prompt: general consumer advice, or personal finance wearing a professional hat. The size of the organisation in a story is NOT grounds to strike it out — who this title serves is set by the readers line and by nothing else.
${quota ? `\n${quota}\n\nThe quota breaks ties. When two topics are close in merit, commission the one that fills a short section; when they are not close, commission the better one. Never strike a topic out for being in a full section.\n` : ""}
From the numbered shortlist, choose the ONE to commission now, and list any that should be struck out.

Reply ONLY with JSON: {"commission": <index>, "why": "one sentence", "reject": [{"index": <n>, "reason": "one sentence"}]}`,
        user: `NEWS MIX, last ${recent.length} commissions: ${wireShare}% came from the wire (target about 33%).${
          wireShare < 33 ? " BELOW TARGET, so a wire topic close on merit should win." : " At or above target, so judge on merit alone."
        }\n\n${shortlist
          .map(
            (t, i) =>
              `${i}. ${t.title}\n   section: ${t.category || "unassigned"}${
                shortBy[t.category] ? ` (SHORT by ${shortBy[t.category]})` : ""
              }, source: ${t.source}, score ${t.score ?? "n/a"}\n   ${t.rationale || ""}${
                nearMisses.has(t.id)
                  ? `\n   ⚠ CLOSE TO AN EXISTING ARTICLE: "${nearMisses.get(t.id).title}". Strike this out if it would say the same things; commission it only if it is a genuinely different angle that the existing piece does not cover.`
                  : ""
              }`
          )
          .join("\n\n")}`,
      });

      let ruling = {};
      try {
        ruling = JSON.parse(verdict.replace(/^```json?\s*|\s*```$/g, "").trim());
      } catch {
        const m = verdict.match(/\{[\s\S]*\}/);
        if (m) try { ruling = JSON.parse(m[0]); } catch {}
      }

      for (const r of Array.isArray(ruling.reject) ? ruling.reject : []) {
        const t = shortlist[r.index];
        if (!t) continue;
        await db.researchTopic.update({ where: { id: t.id }, data: { status: "rejected", rationale: r.reason || t.rationale } });
        await say("researcher", `Struck out: ${t.title.slice(0, 55)}`, r.reason, "ruling");
        actions.push(`struck out "${t.title.slice(0, 40)}"`);
      }

      const pick = shortlist[Number.isInteger(ruling.commission) ? ruling.commission : 0] || shortlist[0];
      if (pick && pick.status !== "rejected" && !(ruling.reject || []).some((r) => shortlist[r.index]?.id === pick.id)) {
        // A wire pick is a news rewrite, not an SEO original, and the two are
        // written from entirely different prompts in lib/drafting.js. Hardcoding
        // seo_original here meant every news peg the Researcher found was drafted
        // as an evergreen guide, which is half of why the News section has stayed
        // empty. The other half is the quota, which deliberately cannot push News.
        //
        // Matched on title because ResearchTopic carries no link back to the item;
        // a feedItemId column on ResearchTopic is the durable fix. If no item
        // matches, this falls back to seo_original rather than drafting a news
        // piece with no source behind it: a pr_rewrite without a real event is
        // exactly what docs/editorial-standard.md forbids.
        //
        // A small-firm pick is the same shape and needs the same treatment, but
        // it is matched on the LINK: proposeSmallFirmStories writes the source
        // item's URL into `query`, which is exact where a title match is a
        // guess. It also means `query` must not reach `keywords` below, because
        // the Editor is told to work keywords into the headline and a URL there
        // ends up in the title.
        const chamberPick = pick.source === "chamber";
        // The id first, the title match only as a fallback.
        //
        // This used to resolve a wire-sourced topic by exact title match on
        // pick.query, and query does not hold a headline: the Researcher writes
        // a composite there, like
        //   "Wire: water, irrigation and sustainability - Drone images reveal..."
        // so findFirst never matched, wireItem came back null, and a news story
        // was commissioned as an evergreen guide with nothing to cite. Three
        // golf articles died that way on 19 August at roughly £0.40 each, each
        // refused for exactly the fault this lookup was supposed to prevent.
        //
        // ResearchTopic.sourceItemId now carries the id the Researcher resolved,
        // so the normal path is a primary-key read. The title match stays for
        // topics proposed before that existed.
        const wireItem = chamberPick
          ? pick.query
            ? await db.feedItem.findFirst({ where: { link: pick.query } })
            : null
          : pick.sourceItemId
            ? await db.feedItem.findFirst({ where: { id: pick.sourceItemId } })
            : pick.source === "wire"
              ? await db.feedItem.findFirst({ where: { title: pick.query || pick.title } })
              : null;

        // Claimed before the article exists. Two Director runs sometimes overlap
        // on a title, and both used to commission the same topic: five stories
        // went out as two differently worded articles that way, commissioned
        // between 26 Nov and 2 Dec 2026. Only one run can move it off "proposed".
        const claimed = await db.researchTopic.updateMany({
          where: { id: pick.id, status: "proposed" },
          data: { status: "commissioned" },
        });
        if (claimed.count) {
        const commissioned = await db.article.create({
          // The section travels with the article. Without it the quota could
          // only ever be a wish: the Editor picks CATEGORY from the subject at
          // draft time, so a topic commissioned to fill Marketing could land in
          // Operations and the gap would still be open next tick. It also lets
          // sectionGaps() count this article as pending and stop the next three
          // research runs commissioning for the same hole.
          data: {
            title: pick.title,
            type: wireItem ? "pr_rewrite" : "seo_original",
            status: "drafting",
            keywords: chamberPick ? null : pick.query || null,
            // The angle the commissioning editor saw, so the Editor writes the
            // story that was picked rather than a general piece about the firm.
            brief: chamberPick ? pick.rationale || null : null,
            category: pick.category || null,
            sourceItemId: wireItem?.id || null,
            sourceUrl: wireItem?.link || null,
          },
        });
        // Claim the wire item so the next research run does not surface it again.
        if (wireItem) {
          await db.feedItem.update({ where: { id: wireItem.id }, data: { status: "drafted" } });
        }
        await db.researchTopic.update({ where: { id: pick.id }, data: { status: "commissioned", articleId: commissioned.id } });
        // Bind the keyword to the article it produced, so the SEO page can answer
        // "what are we doing about this term". Skipped for a chamber pick, where
        // `pick.query` holds the wire item's URL rather than a search term.
        if (!chamberPick && pick.query) await linkArticle(site, pick.query, commissioned.id);
        await say("editor", `Commissioned: ${pick.title.slice(0, 60)}`, ruling.why || pick.rationale, "request");
        actions.push(`commissioned "${pick.title.slice(0, 50)}"`);
        } else {
          actions.push(`left "${pick.title.slice(0, 40)}" to the run that already commissioned it`);
        }
      }
      }
    }

    if (needsImage) actions.push(`${needsImage} article(s) waiting on imagery`);

    // Rule on anything the team has escalated.
    if (open.length) {
      await progress(`Ruling on ${open.length} open report(s)`);
      const ruling = await think({
        maxTokens: 6000,
        system: `${titleBrief(site)}

You are the Director of the AI content team. Your team: Researcher (finds topics), SEO Expert (search performance), Editor (writes, refuses to publish invented facts), Graphic Designer (images), Finance Manager (advisory cost reporting).

Your job is to stop them undoing each other's work. The recurring tension: what maximises search performance is not always what makes an article good, and the quality gates will hold work that the SEO goal wants shipped. Decide which wins for each case, and be concrete.

Reply ONLY with JSON: [{"subject":"...","ruling":"one or two sentences","action":"none|retry|reject|escalate"}]`,
        user: `Open reports:\n${open.map((m) => `- from ${m.fromKey} [${m.kind}] ${m.subject}${m.body ? `: ${m.body.slice(0, 300)}` : ""}`).join("\n")}`,
      });
      let rulings = [];
      try {
        rulings = JSON.parse(ruling.replace(/^```json?\s*|\s*```$/g, "").trim());
      } catch {
        const m = ruling.match(/\[[\s\S]*\]/);
        if (m) try { rulings = JSON.parse(m[0]); } catch {}
      }
      for (const r of Array.isArray(rulings) ? rulings : []) {
        // No falling back to open[0]. An unmatched subject used to close
        // whichever report happened to be first, which resolved the wrong one
        // and left the real one open to be ruled on again next hour.
        const target = open.find((o) => o.subject === r.subject);
        if (!target) continue;
        await db.agentMessage.update({ where: { id: target.id }, data: { resolved: true } });
        // Never reply to yourself. A ruling addressed back to the Director
        // lands in its own inbox, gets ruled on next tick, and produces another
        // one: a transient API credit failure on 2 August was still being
        // re-ruled at full token cost two days later because of this.
        if (target.fromKey !== "director") {
          await say(target.fromKey, `Ruling: ${r.subject || target.subject}`.slice(0, 180), r.ruling, "ruling");
        }
        actions.push(`ruled on "${(r.subject || target.subject).slice(0, 40)}"`);
      }
      // Close everything read this tick, named in the rulings or not. Anything
      // the Director declined to rule on will not become more actionable by
      // being re-read every hour, and leaving it open was what let the inbox
      // grow to 47 stale reports it paid to reconsider each time.
      await db.agentMessage.updateMany({
        where: { id: { in: open.map((o) => o.id) }, resolved: false },
        data: { resolved: true },
      });
    }

    return {
      summary: actions.length ? actions.join("; ").slice(0, 300) : "Team on track, nothing to arbitrate",
    };
  });
}
