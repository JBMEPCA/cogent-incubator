import { forEachSite, cronGuard, activeSites } from "@/lib/cron";
import { fleetRead } from "@/lib/prisma";
import { getSiteContext } from "@/lib/site";
import { ensureAgents, reapStaleRuns, recoverBlocked } from "@/lib/agents/runtime";
import { runResearcher } from "@/lib/agents/researcher";
import { runLinkedIn } from "@/lib/agents/linkedin";
import { isLinkedInConfigured, authFor } from "@/lib/linkedin";
import { bridgeReady } from "@/lib/social-bridge";
import { runBacklink } from "@/lib/agents/backlink";
import { runDirector, runEditor, runDesigner, runSeo, runFinance, sweepHeldArticles, sweepStalledDrafts, imageWorkAvailable } from "@/lib/agents/team";
import { withinOfficeHours } from "@/lib/site";
import { runNearlyThere, runGapCheck, runRefreshOld, runInternalLinks } from "@/lib/agents/upkeep";

export const dynamic = "force-dynamic";
// 60 was never a platform limit, it was this line. Fluid compute is enabled on
// the project, which lifts the ceiling well past a minute, and drafting a full
// article does not fit in one: the Editor timed out at exactly 60s even running
// alone. Kept well above the observed 35-60s draft so a slow one still lands.
export const maxDuration = 300;

// Event-driven tick. Only agents with genuine work are woken, because idle
// polling costs far more in tokens than the work itself.
//
// `stage` splits the tick across two HTTP requests. The Director costs 12-27s
// and Editor drafting takes 35-60s+, so a combined tick killed the Editor every
// single time: no article was ever drafted by the schedule in the first two
// days, only by manual wakes, which run one agent alone. Two requests mean two
// full budgets, and the budget itself is now 300s rather than 60:
//
//   ?stage=director  commissioning and rulings only
//   ?stage=worker    the one agent that has something to do
//   (omitted)        both, still used by the Vercel daily backstop
export async function GET(request) {
  const denied = cronGuard(request);
  if (denied) return denied;
  if (!process.env.ANTHROPIC_API_KEY) return Response.json({ skipped: "no ANTHROPIC_API_KEY" });

  const url = new URL(request.url);
  const forced = url.searchParams.get("agent");
  const stage = url.searchParams.get("stage");
  if (stage && stage !== "director" && stage !== "worker") {
    return Response.json({ error: "stage must be director or worker" }, { status: 400 });
  }

  // A manual wake names its title; the scheduled tick runs the whole fleet.
  const onlySlug = url.searchParams.get("site");
  if (forced && !onlySlug) {
    return Response.json({ error: "waking one agent needs ?site=<slug>" }, { status: 400 });
  }

  const contexts = onlySlug
    ? [await getSiteContext(onlySlug)].filter(Boolean)
    : await activeSites();
  if (!contexts.length) return Response.json({ skipped: "no titles with the engine on" });

  // Cloudflare abandons a subrequest at about 100 seconds and calls the sweep
  // failed. maxDuration is 300 and the work does finish — the 09:35 tick on 26
  // August completed every title minutes after the worker had given up and
  // emailed an alarm — but a tick that reports failure whenever the fleet is
  // busy is a tick nobody can act on, and it buries the real faults. So the
  // loop stops STARTING titles at 75s and leaves the rest to the next tick,
  // which is half an hour away and does the same thing.
  //
  // LEAST RECENTLY SERVED FIRST, not a clock rotation.
  //
  // The order used to advance one place every thirty minutes. That shares the
  // deadline fairly only if every title costs the same, and they do not: a full
  // draft is 35-60s and a press check is seconds, so a title sitting behind two
  // expensive ones was deferred again, and again, and its position moved in
  // lockstep with the titles in front of it so it never caught up. In the week
  // to 17 December 2026 Travel Business News averaged one worker run every 5.1
  // hours against Stadium's 0.6 and published nothing at all for six days,
  // while Dental managed one article.
  //
  // Sorting by each title's own last turn is self-correcting: whoever has
  // waited longest leads the next tick whatever it costs, and a title that has
  // just been served goes to the back by construction. Nothing can be starved
  // for more than one pass of the fleet.
  //
  // press runs are excluded because the press desk has its own five-minute cron
  // and never comes out of this budget, and director runs because they happen
  // in their own stage: counting either would push a title down the worker
  // queue for work that did not use a worker slot.
  const FLEET_DEADLINE_MS = 75_000;
  // fleetRead() is the one sanctioned cross-title read: the guard on tenanted
  // models rejects an unscoped agentRun.groupBy outright, and looping fifteen
  // titles to order fifteen titles would be absurd.
  const lastTurn = await fleetRead().agentRun.groupBy({
    by: ["siteId"],
    where: {
      trigger: { not: "press" },
      agentKey: { not: "director" },
      startedAt: { gte: new Date(Date.now() - 7 * 864e5) },
    },
    _max: { startedAt: true },
  });
  // A title with no worker run in the window sorts to 0, which is the front.
  const servedAt = new Map(lastTurn.map((r) => [r.siteId, r._max.startedAt?.getTime() ?? 0]));
  const ordered = [...contexts].sort(
    (a, b) => (servedAt.get(a.site.id) ?? 0) - (servedAt.get(b.site.id) ?? 0)
  );

  const started = Date.now();
  const fleet = [];
  const deferred = [];
  for (const ctx of ordered) {
    // The first title always runs: a deadline that can skip everything is an
    // outage with a tidy response body.
    if (fleet.length && Date.now() - started > FLEET_DEADLINE_MS) {
      deferred.push(ctx.site.slug);
      continue;
    }
    fleet.push({ site: ctx.site.slug, ...(await tickOne(ctx, { forced, stage })) });
  }

  // Titles the Director loop reached, in the same rotated order.
  const housekeeping =
    stage === "director" && !forced
      ? await housekeepingPass(ordered.filter((c) => !deferred.includes(c.site.slug)), started)
      : [];

  return Response.json({
    titles: fleet.length,
    fleet,
    ...(housekeeping.length ? { housekeeping } : {}),
    ...(deferred.length
      ? { deferred, deferredReason: "fleet deadline reached; the order rotates each tick, so these move up the queue" }
      : {}),
  });
}

// When each agent, or one agent's particular job, last had a turn. With a
// trigger, that job's own clock; without, the agent's latest turn at anything.
function attemptsFrom(rows) {
  return (key, trigger = null) => {
    let latest = null;
    for (const r of rows) {
      if (r.agentKey !== key || (trigger && r.trigger !== trigger)) continue;
      const at = r._max?.startedAt;
      if (at && (!latest || at > latest)) latest = at;
    }
    return latest;
  };
}

// The agents that keep a title in order rather than produce content, each on
// its own interval in hours. Shared by the worker ladder and the housekeeping
// pass, so the two can never disagree about who is due.
async function housekeepingFor(site, attemptOf) {
  const hoursSince = (d) => (d ? (Date.now() - new Date(d).getTime()) / 36e5 : 999);
  // The LinkedIn Manager only writes when the title can actually post.
  //
  // Community Management API has been in review since late August, so no title
  // has a token and nothing the agent drafts can publish. Its posts also expire
  // five days after their slot, so a queue built while disconnected is worthless
  // by the time approval lands: 71 expired against 4 posted by 8 September, and
  // £1.08 of the fortnight's spend went on writing them.
  //
  // Nothing is switched off permanently. The moment a title stores a token the
  // agent rejoins the ladder on its own, with no redeploy.
  // Or posting through the Make bridge, which needs drafts just the same.
  const linkedInReady = isLinkedInConfigured(await authFor(site)) || (await bridgeReady(site, "linkedin"));
  // [agent, run, trigger, every N hours, timed by its own trigger]. The weekly
  // jobs look after what is already published (lib/agents/upkeep.js) and are
  // timed by trigger, because their agents run other work all day.
  const HOUSEKEEPING = [
    // Daily and free since 9 Oct 2026: brand links and link counts, no model.
    // The paid half, internal links, is the weekly internal_links job below.
    ["seo", runSeo, "link_sweep", 24],
    ...(linkedInReady ? [["linkedin", runLinkedIn, "daily_queue", 12]] : []),
    ["backlink", runBacklink, "daily_sweep", 12],
    ["finance", runFinance, "daily_summary", 24],
    ["editor", runNearlyThere, "nearly_there", 168, true],
    ["researcher", runGapCheck, "gap_check", 168, true],
    ["editor", runRefreshOld, "refresh_old", 168, true],
    ["seo", runInternalLinks, "internal_links", 168, true],
  ];
  const overdueBy = (key, every, trigger) => hoursSince(attemptOf(key, trigger)) / every;
  // Each due entry carries how overdue it is, relative to its own interval.
  const due = HOUSEKEEPING.map(([key, fn, trigger, every, own]) => [key, fn, trigger, every, overdueBy(key, every, own ? trigger : null)]).filter(
    (e) => e[4] > 1
  );
  return { linkedInReady, due, overdueBy };
}

// Housekeeping's own turn, in the Director request.
//
// It used to compete with content for the worker's single slot, and only won
// when the shelf was healthy or content had nothing left to do. Every shelf has
// been thin since September and content always has something to do, so from
// 20 Sep 2026 SEO, Backlink and Finance all but stopped: the five titles
// launched on 18 Sep had never had a Finance run by 9 Oct, and three had never
// had an SEO run. The Director stage is short (it is skipped unless there is
// commissioning or a report to rule on) and Haiku-cheap, so the time left in
// its request goes to whichever housekeeping agent is most overdue, one per
// title, rotating with the tick. Nothing new STARTS after the deadline, which
// leaves an SEO sweep room to finish inside Cloudflare's ~100s.
const HOUSEKEEPING_START_BY_MS = 45_000;

async function housekeepingPass(contexts, started) {
  const out = [];
  for (const ctx of contexts) {
    if (Date.now() - started > HOUSEKEEPING_START_BY_MS) break;
    const { site, db } = ctx;
    if (!withinOfficeHours(site)) continue;
    const lastAttempts = await db.agentRun.groupBy({ by: ["agentKey", "trigger"], _max: { startedAt: true } });
    const attemptOf = attemptsFrom(lastAttempts);
    const { due } = await housekeepingFor(site, attemptOf);
    if (!due.length) continue;
    const [key, fn, trigger] = [...due].sort((a, b) => b[4] - a[4])[0];
    const r = await fn(site, trigger);
    out.push({ site: site.slug, agent: key, ok: r?.ok, summary: r?.summary || r?.skipped || r?.error || null });
  }
  return out;
}

// One title's tick. Everything below is the original logic, now taking the site
// it belongs to rather than assuming there is only one.
async function tickOne(ctx, { forced, stage }) {
  const { site, db } = ctx;
  await ensureAgents(site.id);

  // Database only and free, so it runs out of hours too: a one-off failure
  // should not sit red overnight waiting for the first tick of the day.
  if (!forced) await recoverBlocked(site.id);

  // Office hours. A manual wake from the Engine Room still works out of hours,
  // so you are never locked out of your own team.
  if (!forced && !withinOfficeHours(site)) {
    return { skipped: `outside ${site.officeHoursStart}:00-${site.officeHoursEnd}:00` };
  }

  if (forced) {
    const map = { researcher: runResearcher, editor: runEditor, designer: runDesigner, seo: runSeo, finance: runFinance, director: runDirector, linkedin: runLinkedIn, backlink: runBacklink };
    if (!map[forced]) return { error: "unknown agent" };
    return { forced, result: await map[forced](site, "manual") };
  }

  // Close out anything a previous invocation was killed part way through, so a
  // timed-out run stops reading as a success and its agent stops showing as
  // busy for ever.
  const reaped = await reapStaleRuns(site.id);

  // Put anything QA held back in the queue before the Director looks at the
  // board, so a recovered article can be written on this same tick.
  const held = await sweepHeldArticles(site);

  // And free any draft whose run was killed. Must come before the Director
  // too: it is the count of drafts in progress that decides whether there is
  // anything to commission, and a dead draft counts.
  const stalled = await sweepStalledDrafts(site);

  const ran = [];
  let directorSkipped = null;
  if (stage !== "worker") {
    // The Director used to run on every single tick: 200 runs in seven days,
    // the large majority of them reporting "team on track, nothing to
    // arbitrate". It only ever HAS work in three situations, and all three are
    // one cheap count away, so ask before paying for a turn.
    const [openMessages, jbRequests, inFlightNow, proposedNow] = await Promise.all([
      db.agentMessage.count({ where: { toKey: "director", resolved: false } }),
      db.researchTopic.count({ where: { status: "proposed", source: "jb" } }),
      db.article.count({ where: { status: "drafting" } }),
      db.researchTopic.count({ where: { status: "proposed", source: { not: "jb" } } }),
    ]);
    // The commissioning gate inside runDirector is `inFlight < 2`, so mirror it
    // exactly. Getting these out of step would either wake it for nothing or,
    // worse, never wake it when the queue genuinely runs dry.
    const canCommission = inFlightNow < 2 && proposedNow > 0;

    if (openMessages || jbRequests || canCommission) {
      const director = await runDirector(site, "tick");
      ran.push({ agent: "director", ...director });
    } else {
      directorSkipped = `nothing to do: ${inFlightNow} drafting, ${proposedNow} topics proposed, no open reports`;
    }
  }
  if (stage === "director") {
    return {
      stage,
      reaped,
      held,
      ...(stalled.freed ? { freedStalledDrafts: stalled.freed } : {}),
      ...(stalled.queued ? { draftsAwaitingEditor: stalled.queued } : {}),
      ...(directorSkipped ? { directorSkipped } : {}),
      ran: ran.map((r) => ({ agent: r.agent, ok: r.ok, summary: r.summary })),
      costUsd: Number(ran.reduce((s, r) => s + (r.cost || 0), 0).toFixed(4)),
    };
  }

  // Work out who actually has something to do, in priority order. Finishing
  // started work beats starting new work.
  const [needsImage, drafting, proposed, lastResearch, lastAttempts] =
    await Promise.all([
      // True only when some waiting article still has image attempts left.
      // A bare "no image" count stayed truthy after every candidate was
      // exhausted, and the Designer no-op held the ladder above the Editor
      // and Researcher for a whole afternoon on all three titles.
      imageWorkAvailable(db),
      db.article.count({ where: { status: "drafting" } }),
      db.researchTopic.count({ where: { status: "proposed" } }),
      // findFirst, NOT findUnique. Agent's primary key became (siteId, key) in
      // the multi-tenant split, so `key` alone is not a unique input and Prisma
      // rejects the call outright — which threw inside this Promise.all, took
      // the whole worker stage down with it, and left the Director as the only
      // agent that ever ran. forSite() injects the siteId filter, so findFirst
      // is both correct and scoped.
      db.agent.findFirst({ where: { key: "researcher" }, select: { lastRunAt: true } }),
      // The last ATTEMPT per agent, not the last success. agent.lastRunAt is
      // only written when a run finishes cleanly, so gating on it means a
      // failing agent looks permanently overdue and takes every tick for ever.
      // A failed attempt still counts as a turn taken.
      db.agentRun.groupBy({ by: ["agentKey", "trigger"], _max: { startedAt: true } }),
    ]);

  const hoursSince = (d) => (d ? (Date.now() - new Date(d).getTime()) / 36e5 : 999);

  // Every agent gated on its OWN clock. The SEO condition used to read the
  // Researcher's timestamp, and since the Researcher runs every 6 to 16 hours
  // the test was effectively never true: the SEO agent had not run once by
  // 4 August while three news pieces went out with no internal links at all.
  //
  // Order is the ordinary cadence, below the agents that finish started work.
  // Internal and brand links are a standing obligation rather than a weekly
  // nicety and an unlinked article earns nothing while it waits, so SEO leads;
  // a mention is worth chasing while an article is still new, so Backlink sits
  // above Finance, which is only ever advisory.
  const attemptOf = attemptsFrom(lastAttempts);
  // The LinkedIn Manager only writes when the title can actually post.
  //
  // Community Management API has been in review since late August, so no title
  // has a token and nothing the agent drafts can publish. Its posts also expire
  // five days after their slot, so a queue built while disconnected is worthless
  // by the time approval lands: 71 expired against 4 posted by 8 September, and
  // £1.08 of the fortnight's spend went on writing them.
  //
  // Nothing is switched off permanently. The moment a title stores a token the
  // agent rejoins the ladder on its own, with no redeploy.
  // Or posting through the Make bridge, which needs drafts just the same.
  const { linkedInReady, due, overdueBy } = await housekeepingFor(site, attemptOf);

  // A guaranteed turn, because priority inside the chain was not enough. One
  // worker runs per tick and the Director commissions something most hours, so
  // the queue is almost never empty and the Editor took every single tick:
  // Finance went 4.5 days without reporting while the Costs tab quietly served
  // its stale figures, and the LinkedIn Manager 2.8 days. Past double its own
  // interval an agent goes ahead of content for one tick. An article waits an
  // hour; nothing waits days.
  const STARVED_AT = 2;
  const starved = due
    .filter((e) => e[4] > STARVED_AT)
    // Worst relative to its own interval, so a 12h agent two days late still
    // outranks a 24h agent three days late.
    .sort((a, b) => b[4] - a[4]);

  // How many imaged, publishable articles this title is actually holding.
  // Not the bank: a piece with no picture cannot fill a slot, and counting it
  // is how a title looks stocked right up until the moment it publishes
  // nothing.
  const readyToPublish = await db.article.count({
    where: { status: { in: ["review", "approved"] }, qaPassed: true, imageUrl: { not: null } },
  });
  const target = Math.max(1, Math.round(Number(site.articlesPerDayTarget) || 3));
  const thin = readyToPublish < target;

  // A title with nothing queued has to post today, thin shelf or not.
  //
  // Housekeeping only pre-empts content when the shelf is healthy, and every
  // shelf has been thin since the 22 September restore, so the LinkedIn writer
  // last had a turn on the 22nd and the queues ran dry. On 24 September the
  // whole fleet posted NOTHING to any page, three days after the bridge went
  // live. The writer costs 3p and one tick, and its drafts expire five days
  // after their slot, so waiting for a full shelf is how a title goes quiet for
  // a week. It gets its turn when it has nothing queued and has not run for its
  // whole interval, which is once a day per title at most.
  const socialQueue = linkedInReady
    ? await db.linkedInPost.count({ where: { status: { in: ["draft", "approved"] }, postedAt: null } })
    : 0;
  const socialDry = linkedInReady && socialQueue === 0 && overdueBy("linkedin", 12) > 1;

  let worker = null;
  // Housekeeping never pre-empts content on a title that cannot fill tomorrow.
  //
  // Starved agents jump the queue so nothing waits days, which is right when
  // the shelf is full and wrong when it is bare: on 11 September Golf,
  // Barbering and Airport published NOTHING while each held six articles that
  // were finished but unillustrated, and the ticks that could have fixed that
  // went to link sweeps and cost reports. An SEO sweep can wait an hour. A
  // title with an empty shelf cannot.
  if (starved.length && !thin) worker = starved[0];
  else if (socialDry) worker = ["linkedin", runLinkedIn, "daily_queue"];
  else if (needsImage) worker = ["designer", runDesigner, "draft_ready"];
  else if (drafting) worker = ["editor", runEditor, "topic_commissioned"];
  // TOPIC SUPPLY MUST MATCH THE TARGET, or the day is capped before it starts.
  //
  // This was a flat < 3 topics and a 6-hour cooldown, which allows two
  // Researcher runs a day and in practice gave one. One run proposes six topics
  // and the Director commissions about four of them, so the ceiling was four
  // articles a day on every title regardless of what its target said. Fleet and
  // Golf are both set to five. On 19 August all three titles ran the Researcher
  // exactly once and Golf published nothing.
  //
  // The floor now follows the title's own target, and the cooldown is three
  // hours rather than six, so a five-a-day title can restock twice in a working
  // day instead of hoping four commissions all survive. The Researcher is on
  // Sonnet at roughly 10p a run, which is cheap against an unfilled slot.
  //
  // Still gated on BOTH: a title with a full topic shelf does not research, so
  // this cannot spin.
  else if (
    proposed < Math.max(3, Math.round(Number(site.articlesPerDayTarget) || 3)) &&
    hoursSince(lastResearch?.lastRunAt) > 3
  )
    worker = ["researcher", runResearcher, "tick"];
  // Thin titles fall back to starved housekeeping only once content has
  // nothing left to do, so an overdue agent still gets its turn eventually.
  else if (starved.length) worker = starved[0];
  else if (due.length) worker = due[0];

  if (worker) {
    const [key, fn, trigger] = worker;
    ran.push({ agent: key, ...(await fn(site, trigger)) });
  }

  const cost = ran.reduce((s, r) => s + (r.cost || 0), 0);
  return {
    stage: stage || "both",
    reaped,
    held,
    ...(stalled.freed ? { freedStalledDrafts: stalled.freed } : {}),
    ...(stalled.queued ? { draftsAwaitingEditor: stalled.queued } : {}),
    ...(directorSkipped ? { directorSkipped } : {}),
    ran: ran.map((r) => ({ agent: r.agent, ok: r.ok, summary: r.summary })),
    costUsd: Number(cost.toFixed(4)),
  };
}
