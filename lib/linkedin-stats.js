// How each title's LinkedIn page is doing: reach, engagement and followers.
//
// None of the ten pages has a token of our own — app 266128203 never cleared
// the Community Management API review, which is why posting goes through Make.
// Reading goes the same way. A Make scenario holds the page-admin connection
// and forwards one LinkedIn API path per webhook call:
//
//   Custom webhook  ->  LinkedIn "Make an API Call" (URL {{1.path}}, GET,
//                       headers LinkedIn-Version 202607 and
//                       X-Restli-Protocol-Version 2.0.0, and "Send unencoded
//                       query string parameters" on)
//                   ->  Webhook response (body {{2.body}})
//   error route     ->  Webhook response, 502, with LinkedIn's message
//
// That is Make scenario 8192526, "LinkedIn stats API (Cogent analytics)", built
// 26 Oct 2026; its address lives in GlobalSetting make_linkedin_api_url. The
// error route matters: an unhandled error switches an instant scenario off.
// Make's edge rewrites a 502 body to "error code: 502", so LinkedIn's reason
// is only readable in the scenario's history.
//
// Every refresh costs Make credits (five calls a title, three credits a call),
// so the numbers are cached in GlobalSetting and only refreshed when someone
// presses Refresh. It used to refresh itself once a day when the tab was
// opened; JB stopped that on 26 Oct 2026 because 150 credits a day was too
// much for a plan of 10,000 a month.
import { prisma, fleetRead, forSite } from "./prisma.js";
import { lookupOrganisation } from "./social-bridge.js";

const HOOK_KEY = "make_linkedin_api_url";
const CACHE_KEY = "linkedin_stats";
const ORG_KEY = "linkedin_org_id";
const PAGE_KEY = "linkedin_page_url";

// What one title costs to refresh: five Make calls at three credits each.
export const CREDITS_PER_TITLE = 15;

// Two 30-day windows: the month shown and the month before it, so 1M can carry
// a change figure the way the Google numbers do. LinkedIn keeps daily data for
// twelve months, so this is well inside what it will answer.
const DAILY_DAYS = 60;

// Make caps how many runs of one scenario may be going at once and turns the
// rest away with a 429. This is calls in flight across the whole refresh, not
// titles: counting titles let twenty calls out together (17 Dec 2026).
const CONCURRENCY = 4;

// A 429 from Make never reached LinkedIn, so it is safe to ask again. The
// waits double from one second, with jitter so the retries do not land together.
const MAX_ATTEMPTS = 6;

// Stop asking after this long, so whatever came back is saved before the
// page's maxDuration (300s) kills the request.
const BUDGET_MS = 240000;
const CALL_TIMEOUT_MS = 30000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const isMakeHook = (url) => Boolean(url) && /^https:\/\/hook\.[a-z0-9.-]*make\.com\//i.test(url);

export async function statsHook() {
  const row = await prisma.globalSetting.findUnique({ where: { key: HOOK_KEY } });
  const url = row?.value?.trim();
  return isMakeHook(url) ? url : null;
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

// Lets `limit` jobs run at once and queues the rest in order.
function limiter(limit) {
  let active = 0;
  const waiting = [];
  return async (fn) => {
    if (active < limit) active++;
    else await new Promise((r) => waiting.push(r)); // handed a finished job's slot
    try {
      return await fn();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}

// linkedInGet, asked again while Make says it is too busy. LinkedIn's own
// failures arrive as a 502 (see the error route above), so they are not retried.
async function getWithRetry(hook, path, deadline) {
  for (let attempt = 1; ; attempt++) {
    const left = deadline - Date.now();
    if (left <= 0) throw new Error("not asked, the refresh ran out of time");
    try {
      return await linkedInGet(hook, path, Math.min(CALL_TIMEOUT_MS, left));
    } catch (e) {
      const wait = 1000 * 2 ** (attempt - 1) * (0.75 + Math.random() / 2);
      if (e.status !== 429 || attempt >= MAX_ATTEMPTS || Date.now() + wait >= deadline) throw e;
      await sleep(wait);
    }
  }
}

// One LinkedIn GET through Make. Throws with whatever came back, because the
// usual failures — a missing scope, a version LinkedIn has retired — are named
// exactly in LinkedIn's own error text and nowhere else.
async function linkedInGet(hook, path, timeout) {
  const res = await fetch(hook, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path }),
    signal: AbortSignal.timeout(timeout),
  });
  const text = await res.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    // A scenario that errored before its Webhook response module answers with
    // Make's own plain "Accepted", which is not data and must not read as zero.
  }
  if (!res.ok || !body || typeof body !== "object") {
    throw Object.assign(new Error(`${res.status} ${text.slice(0, 160) || "empty reply"}`), { status: res.status });
  }
  if (body.status && body.status >= 400) {
    throw new Error(`LinkedIn ${body.status}: ${body.message || JSON.stringify(body).slice(0, 160)}`);
  }
  return body;
}

// ---------- which page is which title's ----------

// From the page URL the follow box already uses. A numeric /company/<id> is
// the id itself; a vanity name is resolved through the existing lookup
// scenario once and remembered, since a page's id never changes.
async function orgIdFor(site) {
  const db = forSite(site.id);
  const rows = await db.engineSetting.findMany({ where: { key: { in: [ORG_KEY, PAGE_KEY] } } });
  const get = (k) => rows.find((r) => r.key === k)?.value?.trim();
  if (get(ORG_KEY)) return get(ORG_KEY);

  const m = /linkedin\.com\/company\/([^/?#]+)/i.exec(get(PAGE_KEY) || "");
  if (!m) return null;
  let id = /^\d+$/.test(m[1]) ? m[1] : null;
  if (!id) {
    const org = await lookupOrganisation(decodeURIComponent(m[1]));
    id = org?.id ? String(org.id) : null;
  }
  if (id) {
    await db.engineSetting.upsert({
      where: { key: ORG_KEY },
      update: { value: id },
      create: { key: ORG_KEY, value: id },
    });
  }
  return id;
}

// ---------- fetching ----------

const dayKey = (ms) => new Date(ms).toISOString().slice(0, 10);

function share(s = {}) {
  return {
    impressions: s.impressionCount || 0,
    uniqueImpressions: s.uniqueImpressionsCount || 0,
    clicks: s.clickCount || 0,
    likes: s.likeCount || 0,
    comments: s.commentCount || 0,
    shares: s.shareCount || 0,
  };
}

// The follower count, from the lifetime demographic breakdown. Every follower
// is counted in each facet they have filled in, so each facet's sum is a floor
// and the largest is the closest to the page's own figure. networkSizes would
// give it exactly, but is out of reach through Make (see fetchTitle).
function followerTotal(body) {
  const el = body?.elements?.[0];
  if (!el) return null;
  const sums = Object.values(el)
    .filter(Array.isArray)
    .map((rows) =>
      rows.reduce((n, r) => n + (r.followerCounts?.organicFollowerCount || 0) + (r.followerCounts?.paidFollowerCount || 0), 0),
    );
  return sums.length ? Math.max(...sums) : null;
}

// Which fields of a day each daily call fills in.
const DAY_FIELDS = {
  daily: ["impressions", "uniqueImpressions", "clicks", "likes", "comments", "shares"],
  followers: ["followersGained"],
  pages: ["pageViews"],
};

// When the snapshot's figure for one call was fetched, or null if it has none.
// Snapshots from before `asOf` was kept only have their error list to go on.
function goodSince(prior, key, fetchedAt) {
  if (!prior) return null;
  if (prior.asOf) return prior.asOf[key] || null;
  return prior.error || prior.errors?.some((e) => e.startsWith(`${key}:`)) ? null : fetchedAt || null;
}

const onDay = (ms) =>
  new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/London" });

/**
 * One title's figures. `get` fetches a LinkedIn path; `last` is the snapshot
 * being replaced, whose figure is kept for any call that fails.
 */
async function fetchTitle(get, site, last) {
  const orgId = await orgIdFor(site);
  if (!orgId) return { orgId: null, error: "No LinkedIn page URL is set for this title." };

  // Encoded once, here. The scenario sends the query string exactly as given
  // ("Send unencoded query string parameters" is on), because LinkedIn wants
  // the URN's colons encoded but Rest.li's parentheses left bare, and Make's
  // own encoding gets one or the other wrong. The same is why nothing below
  // puts a URN in the path: Make encodes paths a second time, so networkSizes
  // (the one endpoint with the URN in its path) cannot be reached at all.
  const urn = encodeURIComponent(`urn:li:organization:${orgId}`);
  const end = Date.now();
  const start = new Date(end - DAILY_DAYS * 864e5);
  start.setUTCHours(0, 0, 0, 0);
  // LinkedIn pages daily results ten to a page unless told otherwise.
  const interval = `timeIntervals=(timeRange:(start:${start.getTime()},end:${end}),timeGranularityType:DAY)&count=100`;
  const shareBase = `/rest/organizationalEntityShareStatistics?q=organizationalEntity&organizationalEntity=${urn}`;
  const followerBase = `/rest/organizationalEntityFollowerStatistics?q=organizationalEntity&organizationalEntity=${urn}`;

  // Each call settles on its own: a page that refuses page-view statistics
  // should still show its impressions and followers.
  const calls = {
    lifetime: `${shareBase}`,
    daily: `${shareBase}&${interval}`,
    followers: `${followerBase}&${interval}`,
    audience: followerBase,
    pages: `/rest/organizationPageStatistics?q=organization&organization=${urn}&${interval}`,
  };
  const keys = Object.keys(calls);
  const settled = await Promise.allSettled(keys.map((k) => get(calls[k])));
  const got = Object.fromEntries(keys.map((k, i) => [k, settled[i]]));
  const ok = (k) => (got[k].status === "fulfilled" ? got[k].value : null);

  // A different page's old figures are not this page's.
  const saved = last?.titles?.[site.slug];
  const prior = saved?.orgId === orgId ? saved : null;
  const asOf = Object.fromEntries(
    keys.map((k) => [k, got[k].status === "fulfilled" ? end : goodSince(prior, k, last?.fetchedAt)]),
  );
  const failed = keys.filter((k) => got[k].status === "rejected");
  const kept = failed.filter((k) => asOf[k]);
  const errors = failed.map((k) => {
    const note = asOf[k]
      ? `showing the figure from ${onDay(asOf[k])}`
      : k === "lifetime"
        ? `no earlier figure, so All time counts only the last ${DAILY_DAYS} days`
        : "no earlier figure to show";
    return `${k}: ${got[k].reason.message} (${note})`;
  });

  // One row per day in the window, so a day LinkedIn left out reads as zero
  // rather than collapsing the chart's spacing.
  const days = new Map();
  for (let t = start.getTime(); t <= end; t += 864e5) {
    days.set(dayKey(t), { date: dayKey(t), ...share(), followersGained: 0, pageViews: null });
  }
  for (const el of ok("daily")?.elements || []) {
    const d = days.get(dayKey(el.timeRange?.start));
    if (d) Object.assign(d, share(el.totalShareStatistics));
  }
  for (const el of ok("followers")?.elements || []) {
    const d = days.get(dayKey(el.timeRange?.start));
    const g = el.followerGains || {};
    if (d) d.followersGained = (g.organicFollowerGain || 0) + (g.paidFollowerGain || 0);
  }
  const pages = ok("pages");
  if (pages) {
    for (const d of days.values()) d.pageViews = 0;
    for (const el of pages.elements || []) {
      const d = days.get(dayKey(el.timeRange?.start));
      if (d) d.pageViews = el.totalPageStatistics?.views?.allPageViews?.pageViews || 0;
    }
  }

  // Days the old snapshot covered keep its figures where the new call failed.
  for (const k of kept.filter((k) => DAY_FIELDS[k])) {
    for (const old of prior.daily || []) {
      const d = days.get(old.date);
      if (d) for (const f of DAY_FIELDS[k]) d[f] = old[f];
    }
  }

  const lifetime = ok("lifetime");
  return {
    orgId,
    lifetime: lifetime ? share(lifetime.elements?.[0]?.totalShareStatistics) : kept.includes("lifetime") ? prior.lifetime : null,
    followers: kept.includes("audience") ? prior.followers : followerTotal(ok("audience")),
    daily: Object.keys(DAY_FIELDS).some((k) => asOf[k]) ? [...days.values()] : [],
    asOf,
    errors,
    error: failed.length === keys.length && !kept.length ? "LinkedIn returned nothing for this page." : null,
  };
}

let refreshing = null;

/**
 * Fetch every title afresh and cache the result. One refresh at a time. A
 * figure that could not be fetched keeps its last good value.
 *
 * `slugs` refreshes just those titles and keeps the rest of the snapshot, so
 * fixing one page's setup costs that page's calls rather than the fleet's.
 * The snapshot's age is left alone then, since the others are no fresher.
 */
export async function refreshLinkedInStats({ slugs } = {}) {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    const hook = await statsHook();
    if (!hook) throw new Error("GlobalSetting make_linkedin_api_url is not set.");
    const sites = await prisma.site.findMany({
      where: slugs ? { slug: { in: slugs } } : undefined,
      orderBy: { createdAt: "asc" },
      select: { id: true, slug: true, name: true },
    });
    const last = await cachedLinkedInStats();
    const deadline = Date.now() + BUDGET_MS;
    const slot = limiter(CONCURRENCY);
    const get = (path) => slot(() => getWithRetry(hook, path, deadline));
    const results = await mapLimit(sites, CONCURRENCY, async (site) => {
      try {
        return [site.slug, await fetchTitle(get, site, last)];
      } catch (e) {
        return [site.slug, { orgId: null, error: e.message, errors: [], daily: [] }];
      }
    });
    const value = slugs && last
      ? { ...last, titles: { ...last.titles, ...Object.fromEntries(results) } }
      : { fetchedAt: Date.now(), titles: Object.fromEntries(results) };
    await prisma.globalSetting.upsert({
      where: { key: CACHE_KEY },
      update: { value: JSON.stringify(value) },
      create: { key: CACHE_KEY, value: JSON.stringify(value) },
    });
    return value;
  })().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

export async function cachedLinkedInStats() {
  const row = await prisma.globalSetting.findUnique({ where: { key: CACHE_KEY } });
  try {
    return row ? JSON.parse(row.value) : null;
  } catch {
    return null;
  }
}

/** How old the snapshot is, as words. */
export function freshness(cache) {
  if (!cache) return { label: null };
  const m = Math.round((Date.now() - cache.fetchedAt) / 60000);
  const h = Math.round(m / 60);
  return { label: m < 60 ? `${m} min ago` : h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago` };
}

// ---------- shaping for the page ----------

// Same keys as lib/periods.js, so the page's own period filter drives this
// view too. LinkedIn runs about a day behind, so Today is its latest day.
export const PERIODS = [
  { key: "today", label: "Today", days: 1 },
  { key: "7d", label: "7D", days: 7 },
  { key: "1m", label: "1M", days: 30 },
  { key: "all", label: "All time", days: null },
];

const METRICS = ["impressions", "uniqueImpressions", "clicks", "likes", "comments", "shares", "followersGained", "pageViews"];

function sumDays(daily, from, to) {
  const out = Object.fromEntries(METRICS.map((m) => [m, 0]));
  let pageDays = 0;
  for (const d of daily.slice(from, to)) {
    for (const m of METRICS) out[m] += d[m] || 0;
    if (d.pageViews != null) pageDays++;
  }
  if (!pageDays) out.pageViews = null;
  return out;
}

// Interactions over impressions, worked out here rather than taken from
// LinkedIn's own `engagement` field: that one is only given for whole ranges
// and counts follows too, so it would not sum or compare across periods.
export const engagementRate = (m) =>
  m.impressions ? ((m.clicks + m.likes + m.comments + m.shares) / m.impressions) * 100 : null;

/**
 * Every title's figures for one period, plus the period before it where there
 * is one. `posts` comes from our own queue — posts the engine put out — so a
 * post someone made by hand on LinkedIn is in the reach figures but not the
 * count.
 */
export async function linkedInPeriod(cache, periodKey) {
  const period = PERIODS.find((p) => p.key === periodKey) || PERIODS.find((p) => p.key === "1m");
  const since = period.days ? new Date(Date.now() - period.days * 864e5) : null;
  const before = period.days ? new Date(Date.now() - 2 * period.days * 864e5) : null;

  const db = fleetRead();
  const [nowPosts, prevPosts] = await Promise.all([
    db.linkedInPost.groupBy({
      by: ["siteId"],
      where: { postedAt: since ? { gte: since } : { not: null } },
      _count: { _all: true },
    }),
    before
      ? db.linkedInPost.groupBy({ by: ["siteId"], where: { postedAt: { gte: before, lt: since } }, _count: { _all: true } })
      : [],
  ]);
  const count = (rows) => Object.fromEntries(rows.map((r) => [r.siteId, r._count._all]));
  const postsNow = count(nowPosts);
  const postsPrev = count(prevPosts);

  const sites = await prisma.site.findMany({ select: { id: true, slug: true } });
  const idOf = Object.fromEntries(sites.map((s) => [s.slug, s.id]));

  const titles = {};
  for (const [slug, t] of Object.entries(cache?.titles || {})) {
    const daily = t.daily || [];
    let now;
    let prev = null;
    let trend = [];
    if (period.days) {
      // Today is LinkedIn's latest reported day: its own today stays empty
      // until the next morning, so the window ends at the last day with
      // anything in it rather than on a row that is bound to read zero.
      let n = daily.length;
      if (period.days === 1) {
        while (n > 1 && !(daily[n - 1].impressions || daily[n - 1].followersGained || daily[n - 1].pageViews)) n--;
      }
      now = sumDays(daily, Math.max(0, n - period.days), n);
      if (n >= 2 * period.days) prev = sumDays(daily, n - 2 * period.days, n - period.days);
      // A one-day window has no shape to draw, so Today charts the last month.
      trend = daily.slice(-(period.days === 1 ? 30 : period.days));
    } else {
      // All time: LinkedIn's lifetime totals for reach, the follower count
      // itself for gains (every follower was gained at some point), and the
      // page views LinkedIn has given us day by day — it has no lifetime
      // figure that is cheap to ask for, so that one is left blank.
      now = { ...(t.lifetime || sumDays(daily, 0, daily.length)), followersGained: t.followers ?? 0, pageViews: null };
      trend = daily;
    }
    const id = idOf[slug];
    titles[slug] = {
      orgId: t.orgId,
      error: t.error,
      errors: t.errors || [],
      followers: t.followers,
      now: { ...now, posts: postsNow[id] || 0 },
      prev: prev ? { ...prev, posts: postsPrev[id] || 0 } : null,
      trend,
    };
  }
  return { period, titles };
}
