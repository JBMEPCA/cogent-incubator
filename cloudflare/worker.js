// The engine's clock.
//
// GitHub Actions held this job and does not keep time: on a free private repo
// scheduled runs are dropped rather than queued, and the publishing engine
// managed 3 runs on 2 August against a cron asking for 15, then none at all
// before 08:42 the next morning. Cloudflare fires cron triggers on its own
// schedule, so this Worker exists purely to hit the endpoints GitHub was
// supposed to hit, on time.

// Which app the clock drives, and therefore the cutover switch.
//
// There is exactly ONE clock, so this is also what prevents the old
// single-title app and the fleet app both publishing to the same WordPress:
// moving the engine means repointing this, not running a second worker.
//
// No fallback. The default used to be the OLD app - deliberately, during the
// migration - which turned a wiped BASE_URL into nineteen silent hours of the
// cron ticking a dead deployment. A worker that does not know where its engine
// lives refuses to tick, loudly, instead of guessing.
const baseUrl = (env) => {
  if (!env.BASE_URL) throw new Error("BASE_URL is not set on this worker - refusing to tick the wrong app");
  return env.BASE_URL.replace(/[/]$/, "");
};

// Order matters. Publishing frees slots before the schedule is refilled, and
// the Director commissions before the worker goes looking for something to do.
//
// The two agent stages are deliberately separate requests. The Vercel function
// limit is a hard 60s and the Director alone costs 12-27s, which left too
// little for the Editor's 35-54s draft: on a combined tick it was killed every
// time. One request each means one full budget each.
//
// backlink-outreach only puts approved mail on the wire, which is cheap and
// wanted promptly. Finding mentions and chasing replies belong to the Backlink
// Manager and arrive through the agent stage above, so they are not listed here.
//
// The feed scan is listed twice on purpose. A Vercel invocation is capped at
// 60s and gets through roughly 15 sources, so the GitHub workflow always called
// it twice an hour and the second pass collects what the first ran out of time
// for. When the first has already drained the queue the second is cheap and
// adds nothing.
const STEPS = [
  "/api/cron/publish-due",
  "/api/cron/fill-schedule",
  "/api/cron/post-linkedin",
  "/api/cron/agents?stage=director",
  "/api/cron/agents?stage=worker",
  "/api/cron/backlink-outreach",
  // Link-win detection. The route throttles itself to once per title per 24h,
  // so the hourly call is a no-op thirteen times out of fourteen — but without
  // a caller it ran only when the Backlink Manager won its contended 12-hour
  // agent slot, and its own throttle was bypassed entirely.
  "/api/cron/check-backlinks",
  // The interview franchise. Reads the inbox, moves people to match what they
  // actually said, sends the questions to anyone who agreed and has waited, and
  // asks for the backlink a day after a piece goes live. Nothing watched this
  // queue at all before 1 Sep 2026: a row sat on "asked" whether the person had
  // ignored us or answered the same afternoon, and the first three replies were
  // only found because somebody went looking by hand. Hourly is right because
  // the delays are measured in hours, and a tick with nothing to do costs one
  // Gmail query.
  "/api/cron/interviews",
  // Photos for people. A story about a person that went out under a name card
  // gets one email to the company asking for a headshot, and the photo goes on
  // the story when they reply (lib/headshots.js). Hourly, like interviews, and
  // for the same reason: it is waiting on a human's inbox.
  "/api/cron/headshots",
  // Advertising enquiries from every title's inbox into /enquiries, unassigned
  // at "new" (lib/enquiry-capture.js). Hourly, because someone asking to buy
  // should be picked up the same morning. One Gmail search per title.
  "/api/cron/enquiries",
  // Trending Topics: Google's "Trending now" feed per market and Search
  // Console spikes, matched to the title that should cover them. Also on the
  // half-past trigger, because a spike is worth catching within the hour.
  "/api/cron/trending",
  // Supplier pages for anything published outside the app's publish routes
  // (hand-built scripts, the WordPress editor). Added 19 Nov 2026 after a
  // BrightHR story built by hand never reached the BrightHR page.
  "/api/cron/supplier-catchup",
  // ONE call, not two. Listed twice with no comment, unlike every other line
  // here, and not a harmless repeat: the route divides a fixed budget across the
  // fleet and advances a rotation, so the second call does a second full slice.
  // Feed parsing is the most CPU-bound thing the engine does, and at 28 ticks a
  // day that duplicate was the largest single consumer of Vercel Fluid Active
  // CPU — enough, with the 60s-to-300s maxDuration raise of the same day, to
  // pass the Hobby allowance and pause every project on the team for twelve
  // hours on 19 Nov 2026. HALF_PAST omits scanning for the same reason.
  "/api/cron/scan-feeds",
];

// Jobs that are not hourly. They live here rather than in a GitHub workflow for
// exactly the reason the hourly steps do: a weekly cron that silently does not
// fire is worse than no cron, and a missed Thursday is a missed issue.
//
// Gated on UK wall clock rather than UTC, the same way lib/agents/hours.js does
// it, so 09:05 stays 09:05 either side of the BST switch and this never needs
// touching twice a year. The hourly trigger spans 06:00-19:00 UTC, which covers
// UK 07:00, 09:00 and 19:00 in both BST and GMT. Any hour added here has to
// clear that window in GMT as well, or it will quietly never fire in winter.
const UK = "Europe/London";
const ukPart = (date, opts) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: UK, ...opts }).format(date);

function scheduledExtras(now) {
  const extra = [];
  const hour = Number(ukPart(now, { hour: "numeric", hour12: false }));
  const weekday = ukPart(now, { weekday: "short" }); // Mon, Tue, …

  // The SEO Analyst, at either end of the working day. Twice daily is what the
  // GitHub workflow asked for; its recommendations sit as pending suggestions
  // until JB approves them, so an extra sweep costs tokens and changes nothing
  // on its own. UK 07:00 and 19:00 both fall inside the 06:00-19:00 UTC trigger
  // window in BST and in GMT, which is why those two hours and not 06:00.
  if (hour === 7 || hour === 19) extra.push("/api/cron/seo-audit");

  // And the sweep that applies what the audit found, an hour behind each run
  // so it is working on a fresh list. Left unapplied, the suggestions banked
  // up to 807 by 25 August: the audit proposes about twenty links per title
  // per run, and nobody clicks twenty links a day for ever. Only the
  // mechanical kinds apply themselves; titles and copy still wait for a human.
  if (hour === 8 || hour === 20) extra.push("/api/cron/seo-apply");

  // The Monday briefing, approved by JB on 18 September 2026 for 14:00 on
  // Mondays. UK 14:00 is 13:00 UTC in BST and 14:00 UTC in GMT, both inside
  // the 06:00-19:00 UTC trigger window.
  if (hour === 14 && weekday === "Mon") extra.push("/api/cron/briefing");

  // The catch-up pass, two hours after each send.
  //
  // Asked for by JB on 3 December, after a Thursday where six of ten titles
  // went unsent and nobody knew until he looked. It needs no new logic: both
  // routes already refuse any audience that has had its issue, so running them
  // again sends only what is genuinely missing and reports the rest as skipped.
  // That makes a missed issue self-healing within two hours instead of waiting
  // for somebody to count the campaigns.
  if (hour === 11 && weekday === "Thu") extra.push("/api/cron/newsletter?catchup=1");
  if (hour === 16 && weekday === "Mon") extra.push("/api/cron/briefing?catchup=1");

  // One Instagram post a day at midday UK, for titles that have switched it on
  // (lib/instagram.js). The route skips every title that has not.
  if (hour === 12) extra.push("/api/cron/post-instagram");

  // The import spread across the morning rather than crammed into one tick.
  //
  // One request per title was the right shape and still too much for a single
  // run: each one 524s at about 100 seconds while the app carries on working,
  // so ten titles is nearly twenty minutes of worker time and the tick dies
  // long before the end of the list. On Tuesday 29 September it reached Smart
  // SME, Fleet, Golf, Dental and Farming, and Barbering, Airport, Gym, Nursery
  // and Senior Living got nothing at all. Nothing failed and nothing said so:
  // the five that were skipped simply did not grow, which is invisible until
  // somebody compares list sizes.
  //
  // Two titles a tick, on every tick from 09:00 to 15:00, is more slots than
  // there are titles. A title that has had its weekly allowance stops being
  // due, so the later ticks cost one cheap call and expand to nothing.
  if ((weekday === "Tue" || weekday === "Fri") && hour >= 9 && hour <= 15) {
    extra.push("/api/cron/subscriber-drip?mode=import");
  }

  // The contract list (lib/contract-leads.js, switched in App settings). Every
  // morning it reads the day's public notices, which is a few seconds' work and
  // means the day itself starts with the week in hand. On Tuesday (FM Weekly),
  // Wednesday (Smart SME), Thursday (Stadium) and Friday (MEPCA) it also
  // checks, publishes and emails the list. That outlasts one request, because
  // the government's register makes callers wait, so it has eight goes and each
  // carries on from the last. The 16:00 call only asks whether it finished: a
  // long request ends in a 524 that nobody is told about, and this one does not.
  const listDay = weekday === "Tue" || weekday === "Wed" || weekday === "Thu" || weekday === "Fri";
  if (hour === 8 || (listDay && hour >= 9 && hour <= 15)) extra.push("/api/cron/contract-leads");
  if (listDay && hour === 16) extra.push("/api/cron/contract-leads?check=1");

  // Inspection Watch (lib/inspection-watch.js, switched in App settings). Three
  // times a day it reads the nursery report cards Ofsted has published since,
  // about two seconds each. On the first Monday of the month it builds and
  // publishes the edition, with every hour from 09:00 to 15:00 to finish, and
  // the 16:00 call only asks whether it did.
  const firstMonday = weekday === "Mon" && Number(ukPart(now, { day: "numeric" })) <= 7;
  if ([7, 13, 19].includes(hour) || (firstMonday && hour >= 9 && hour <= 15)) extra.push("/api/cron/inspection-watch");
  if (firstMonday && hour === 16) extra.push("/api/cron/inspection-watch?check=1");

  // Dental Inspection Watch (lib/dental-inspection-watch.js, its own switch).
  // CQC's site is slower, about fifteen seconds a report, so it reads at 08,
  // 14 and 18, away from Nursery's hours; the build shares the first Monday.
  if ([8, 14, 18].includes(hour) || (firstMonday && hour >= 9 && hour <= 15)) extra.push("/api/cron/dental-inspection-watch");
  if (firstMonday && hour === 16) extra.push("/api/cron/dental-inspection-watch?check=1");

  // Fleet prices (lib/fleet-prices.js, switched in App settings). Every evening
  // it reads the contracts signed that day, in the hours the contract list
  // leaves the register alone. On the first Monday of the month it picks, proves
  // and publishes the list, with every hour from 09:00 to 15:00 to finish, and
  // the 16:00 call only asks whether it did.
  if ([17, 18].includes(hour) || (firstMonday && hour >= 9 && hour <= 15)) extra.push("/api/cron/fleet-prices");
  if (firstMonday && hour === 16) extra.push("/api/cron/fleet-prices?check=1");

  // The UK Airport League Table (lib/airport-league.js, switched in App
  // settings). The CAA puts out each month on no fixed day, so it looks once a
  // day and builds the table the day both files are out. The later hours only
  // carry on a month that was found and not finished; otherwise they cost one
  // database read. The 16:00 call only asks whether anything is overdue.
  if (hour >= 10 && hour <= 15) extra.push("/api/cron/airport-league");
  if (hour === 16) extra.push("/api/cron/airport-league?check=1");

  // The Haircut Price Tracker (lib/barber-prices.js, switched in App settings).
  // On the first Thursday of the month it rereads about 180 barbershop websites,
  // politely, with every hour from 10:00 to 15:00 to finish; the call that reads
  // the last one publishes the list. The 16:00 call only asks whether it did.
  const firstThursday = weekday === "Thu" && Number(ukPart(now, { day: "numeric" })) <= 7;
  if (firstThursday && hour >= 10 && hour <= 15) extra.push("/api/cron/barber-prices");
  if (firstThursday && hour === 16) extra.push("/api/cron/barber-prices?check=1");

  // The Farm Grants Tracker (lib/farm-grants.js, switched in App settings).
  // Mondays: the first call reads the government pages and publishes the list,
  // and the later hours only try again if it could not. The 16:00 call says
  // what needs a person.
  if (weekday === "Mon" && hour >= 9 && hour <= 15) extra.push("/api/cron/farm-grants");
  if (weekday === "Mon" && hour === 16) extra.push("/api/cron/farm-grants?check=1");

  // The Green Fee Tracker (lib/green-fees.js, switched in App settings). On the
  // first Wednesday of the month it rereads about 200 golf course websites,
  // politely, a few dozen a call, so it has every hour from 08:00 to 15:00 to
  // get through them; the call that reads the last one publishes the list. The
  // 16:00 call only asks whether it did.
  const firstWednesday = weekday === "Wed" && Number(ukPart(now, { day: "numeric" })) <= 7;
  if (firstWednesday && hour >= 8 && hour <= 15) extra.push("/api/cron/green-fees");
  if (firstWednesday && hour === 16) extra.push("/api/cron/green-fees?check=1");

  // Three more monthly trackers on one shared method (lib/watched-list.js), each
  // with its own switch in App settings and its own day, with every hour from
  // 09:00 to 15:00 to finish: gym fees on the first Tuesday, shop floor pay on
  // the second Tuesday, retirement villages on the second Wednesday. The 16:00
  // call only asks whether the list went up.
  const dayOfMonth = Number(ukPart(now, { day: "numeric" }));
  const trackers = [
    ["gym_fees", weekday === "Tue" && dayOfMonth <= 7],
    ["retail_pay", weekday === "Tue" && dayOfMonth > 7 && dayOfMonth <= 14],
    ["village_tracker", weekday === "Wed" && dayOfMonth > 7 && dayOfMonth <= 14],
  ];
  for (const [list, due] of trackers) {
    if (due && hour >= 9 && hour <= 15) extra.push(`/api/cron/watched-lists?list=${list}`);
    if (due && hour === 16) extra.push(`/api/cron/watched-lists?list=${list}&check=1`);
  }

  // The UK Data Centre Pipeline (lib/dc-pipeline-auto.js, switched in App
  // settings): the last Monday of the month, the same way.
  const lastMonday = weekday === "Mon" && dayOfMonth + 7 > new Date(Date.UTC(Number(ukPart(now, { year: "numeric" })), Number(ukPart(now, { month: "numeric" })), 0)).getUTCDate();
  if (lastMonday && hour >= 9 && hour <= 15) extra.push("/api/cron/dc-pipeline");
  if (lastMonday && hour === 16) extra.push("/api/cron/dc-pipeline?check=1");

  if (hour === 9) {
    // The daily verification pass is gone. MillionVerifier ran to minus eleven
    // credits, every run answered "only -11 verification credits left, need
    // 200", and behind that gate the drip starved: no address could become
    // import-ready, so three of four lists had not grown since August.
    // JB, 10 September: the data list is the list, and the verifier is not
    // something this operation needs or can afford.

    // Two chances a week at the allowance, not two thousand a week for
    // everybody. How many a title may take is a per-title setting the route
    // reads (drip.weeklyTarget, Smart SME 2000 and the rest 1000), so a title on
    // a thousand spends it on Tuesday and finds nothing left to do on Friday.
    // The second run also means a Tuesday that fails costs that title a few
    // days rather than a whole week.

    // The weekly issue. Last in the list so the import and any publishing have
    // already happened by the time it picks its ten stories.
    //
    // Resumed 3 Aug 2026: news.smartsme.co.uk is verified and its DKIM records are
    // published. Safe to leave on even while Mailchimp finishes checking them,
    // because the route refuses to send from a domain that is not authenticated
    // and says so. The worst case is a skipped week, not a badly signed first send.
    if (weekday === "Thu") extra.push("/api/cron/newsletter");
  }

  return extra;
}

// The half-past tick, added 7 August 2026.
//
// It exists first for punctuality: four of the seven slots in lib/schedule.js
// sit on the half hour (07:30, 10:30, 13:30, 16:30) and an hourly clock could
// not reach them, so those articles went out 36 minutes late, which was 10 of
// the last 14 posts.
//
// It also lifts the throughput ceiling, which is the reason the calendar had no
// buffer at all. A tick runs the Director plus exactly ONE worker, and an
// article needs one tick to draft and another to source its image, so fourteen
// ticks a day capped output at seven articles against a calendar asking for
// seven. There was no slack anywhere, and one quiet day emptied the week.
// Twenty-eight ticks lifts the ceiling to about fourteen.
//
// Feed scanning is deliberately absent: the wire already holds 2,400 unread
// items, so scanning twice an hour would add cost and no content.
const HALF_PAST = [
  "/api/cron/publish-due",
  "/api/cron/fill-schedule",
  "/api/cron/post-linkedin",
  "/api/cron/agents?stage=director",
  "/api/cron/agents?stage=worker",
  "/api/cron/trending",
];

// The press desk, on its own trigger every five minutes, day and night.
//
// JB, 21 September 2026: a release sent to press@ goes live within the hour.
// The engine's ticks above only run at :05 and :35 inside UK office hours, so
// an evening release would sit until morning. This trigger runs nothing else:
// no agent stage, no publishing calendar, just the one route, which costs a
// Gmail query per title when there is no new mail.
const PRESS = ["/api/cron/press"];

/**
 * One import request per title, rather than one for the fleet.
 *
 * Measured on live audiences 11 September 2026: Mailchimp's batch endpoint runs
 * at roughly 90s per 500 members, so one title's thousand takes about three
 * minutes. Five of them in a single invocation is fifteen minutes against a 300s
 * limit — the route was killed part way every time, which is why Golf and
 * Airport imported that morning and Smart SME and Fleet did not. It read as a
 * clean run either way.
 *
 * The route's own ?mode=due says which titles have allowance and queue left, so
 * this never hardcodes a slug and a new title joins by existing. If that call
 * fails the fleet-wide path is used unchanged: a slow sweep beats no sweep.
 */
const MAX_DRIP_PER_TICK = 2;

async function expandDrip(env, path) {
  try {
    const res = await fetch(`${baseUrl(env)}/api/cron/subscriber-drip?mode=due`, {
      headers: { Authorization: `Bearer ${env.CRON_SECRET}` },
    });
    if (!res.ok) return [path];
    const { due } = await res.json();
    if (!Array.isArray(due)) return [path];
    // Nothing due is a real answer, not a failure: every title has already had
    // its week's worth. Returning no steps is how that stays silent.
    return due.slice(0, MAX_DRIP_PER_TICK).map((slug) => `${path}&site=${encodeURIComponent(slug)}`);
  } catch {
    return [path];
  }
}

/**
 * One request per title for the two newsletter routes, same as the drip.
 *
 * Ten titles in one invocation outgrew the 300s limit and it always killed the
 * one that sorted last: Senior Living 22 October, Dental 29 October, Dental
 * again 5 November. Each time nine issues went out, the tenth did not, and
 * nothing said so until somebody counted. On 5 November it died before
 * Mailchimp was called, so there was not even a draft left behind to send.
 *
 * Falling back to the fleet-wide path when the listing fails is deliberate:
 * nine issues out of ten beats none, and that is the behaviour we already had.
 */
async function expandPerTitle(env, path) {
  const [base] = path.split("?");
  try {
    const res = await fetch(`${baseUrl(env)}${base}?due=1`, {
      headers: { Authorization: `Bearer ${env.CRON_SECRET}` },
    });
    if (!res.ok) return [path];
    const { due } = await res.json();
    if (!Array.isArray(due) || !due.length) return [path];
    const catchup = path.includes("catchup=1") ? "&catchup=1" : "";
    return due.map((slug) => `${base}?site=${encodeURIComponent(slug)}${catchup}`);
  } catch {
    return [path];
  }
}

/**
 * How long one step may hold the loop, and how long the whole sweep may take.
 *
 * Thursday 26 November: six titles sent between 09:17 and 09:19 and the other
 * four were never attempted. Nothing errored and nothing was logged, because a
 * fetch with no timeout cannot fail, it can only wait. One title's request hung,
 * the sequential loop stopped behind it, and the worker was eventually killed
 * with three titles still unplanned-for and no record that they existed.
 *
 * 150s per step is comfortably past Cloudflare's own ~100s patience, so a
 * LONG_RUNNING route still gets its usual 524 and carries on working at the
 * app end. What it stops is waiting for ever on a request that will never
 * answer. 12 minutes for the sweep leaves room inside the worker's lifetime to
 * report, which is the part that was missing: a step we never reached is now
 * named rather than silently absent.
 */
const STEP_TIMEOUT_MS = 150_000;
// 12 minutes was too tight and it cost six newsletters on 3 December. The
// sweep spent 9.9 of those minutes on the twelve steps that run before the
// newsletter (the backlink sweep alone took 140s, the researcher 72s), the
// fourth title finished 12.1 minutes in, and the budget cut the remaining six
// off mid-queue. A budget is meant to be a backstop for a sweep that has gone
// wrong, not something that fires on an ordinary Thursday.
const SWEEP_BUDGET_MS = 25 * 60_000;

// The steps that cannot simply run late. A newsletter happens twice a week,
// goes to 60,000 people and cannot be retried automatically; everything else
// in the sweep can wait an hour without anyone noticing. Ordering the plan so
// these go first is the real fix: the budget and the per-step timeout only
// decide how a bad sweep ends, this decides what survives one.
const FIRST = ["/api/cron/newsletter", "/api/cron/briefing"];
const criticalFirst = (plan) => [
  ...plan.filter((p) => FIRST.some((f) => p.startsWith(f))),
  ...plan.filter((p) => !FIRST.some((f) => p.startsWith(f))),
];

async function runAll(env, now = new Date(), steps = null) {
  const startedAt = Date.now();
  const planned = steps || [...STEPS, ...scheduledExtras(now)];

  const plan = [];
  for (const path of planned) {
    if (path.startsWith("/api/cron/subscriber-drip?mode=import")) {
      plan.push(...(await expandDrip(env, path)));
    } else if (FIRST.some((f) => path.startsWith(f))) {
      plan.push(...(await expandPerTitle(env, path)));
    } else {
      plan.push(path);
    }
  }

  const ordered = criticalFirst(plan);
  const results = [];
  for (const [i, path] of ordered.entries()) {
    // Out of time. Say which steps never ran rather than letting the worker be
    // killed with them unmentioned, which is exactly how four newsletters went
    // missing on 26 November.
    if (Date.now() - startedAt > SWEEP_BUDGET_MS) {
      for (const skipped of ordered.slice(i)) {
        results.push({ path: skipped, error: "not reached: the sweep ran out of time" });
      }
      break;
    }
    try {
      const res = await fetch(baseUrl(env) + path, {
        headers: { Authorization: `Bearer ${env.CRON_SECRET}` },
        // Without this a hung request stalls every step behind it.
        signal: AbortSignal.timeout(STEP_TIMEOUT_MS),
      });
      results.push({ path, status: res.status, body: (await res.text()).slice(0, 300) });
    } catch (e) {
      // One bad step must not take the rest down with it: a LinkedIn outage
      // should never be the reason an article failed to publish.
      const timedOut = e?.name === "TimeoutError" || e?.name === "AbortError";
      results.push({
        path,
        error: timedOut ? `no answer in ${STEP_TIMEOUT_MS / 1000}s, moved on` : String(e).slice(0, 200),
      });
    }
  }

  // Tell a human. These results used to be collected and then discarded by the
  // scheduled handler, so a step failing every hour looked identical to a step
  // succeeding and the only sign of a dead sweep was silence. The app's alert
  // route dedupes (one email per failing step per few hours) and emails; the
  // POST is fire-and-fail-quietly because the alarm must never be what breaks
  // the engine — but its own failure is recorded in the results it reports on.
  // 524 means Cloudflare stopped waiting, not that anything broke. The agent
  // routes run to a 300s maxDuration by design and Cloudflare's patience is
  // about 100, so a busy fleet returns 524 while the work carries on and
  // finishes — on 26 August every title of the 09:35 tick completed minutes
  // after this alarm had already been emailed. Alerting on it trains the
  // reader to ignore the alerts, which costs more than the alert is worth.
  //
  // Nothing is hidden by this: an agent that genuinely fails records its own
  // failure against the run, and a tick that never arrives shows as no runs at
  // all. Both are read out of the database in the daily update.
  // Every route the app gives a 300s maxDuration outlives Cloudflare's ~100s
  // patience by design. Measured 26 August: the worker stage 94s, and
  // backlink-outreach 207s returning HTTP 200 while this worker had already
  // emailed to say it had failed. Naming them explicitly, so a NEW route that
  // starts timing out is still treated as the fault it probably is.
  // subscriber-drip joined this list on 11 September, when it went to 300s:
  // five titles uploading a thousand members each is minutes of Mailchimp calls,
  // and at 60s it had been giving up after the first title.
  const LONG_RUNNING = [
    "/api/cron/agents",
    "/api/cron/backlink-outreach",
    "/api/cron/newsletter",
    "/api/cron/briefing",
    "/api/cron/seo-apply",
    "/api/cron/subscriber-drip",
    "/api/cron/press",
    // Since 13 Oct 2026 the trending refresh also writes, pictures and publishes
    // what it commissions, so it runs to its 300s like the agent stage.
    "/api/cron/trending",
    // Reads each title's new posts with a short model call per post; up to 240s.
    "/api/cron/supplier-catchup",
    "/api/cron/contract-leads",
    "/api/cron/inspection-watch",
    "/api/cron/dental-inspection-watch",
    "/api/cron/fleet-prices",
    "/api/cron/barber-prices",
    "/api/cron/green-fees",
    "/api/cron/watched-lists",
    "/api/cron/dc-pipeline",
  ];
  const stillWorking = (r) => r.status === 524 && LONG_RUNNING.some((path) => r.path.startsWith(path));
  const failures = results.filter((r) => (r.error || r.status >= 400) && !stillWorking(r));
  if (failures.length) {
    try {
      await fetch(baseUrl(env) + "/api/cron/alert", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.CRON_SECRET}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ source: "cloudflare-worker", failures }),
      });
    } catch (e) {
      results.push({ path: "/api/cron/alert", error: String(e).slice(0, 200) });
    }
  }

  return results;
}

const handler = {
  async scheduled(event, env, ctx) {
    // waitUntil keeps the invocation alive for the whole chain. These endpoints
    // are slow by nature, but waiting on a subrequest is I/O rather than CPU,
    // which is what the free plan meters.
    //
    // Two triggers, told apart by event.cron: the hourly one runs the full
    // engine including the feed scan, the half-past one runs publishing and a
    // second agent tick.
    const halfPast = event.cron?.startsWith("35 ");
    // Every five minutes since 27 Oct 2026 (wrangler.toml), written as a list
    // starting at two past so it never coincides with the :05/:35 ticks.
    const press = event.cron?.startsWith("2,7,12,");
    ctx.waitUntil(runAll(env, new Date(event.scheduledTime), press ? PRESS : halfPast ? HALF_PAST : null));
  },

  // Manual trigger, the equivalent of GitHub's workflow_dispatch. Behind the
  // same secret, so knowing the URL is not enough to run the engine.
  async fetch(request, env) {
    if (!env.CRON_SECRET || request.headers.get("authorization") !== `Bearer ${env.CRON_SECRET}`) {
      return new Response("Unauthorized", { status: 401 });
    }
    return Response.json(await runAll(env));
  },
};

export default handler;
