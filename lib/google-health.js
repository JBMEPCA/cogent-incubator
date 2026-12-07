// Which titles Google is indexing, and which it has gone cold on.
//
// On 7 Dec 2026 six of the fifteen titles had almost none of their new posts in
// Google: Airport, Farming, Dental, Gym, Barbering and Travel. Nothing was
// technically wrong on any of them, and nobody had noticed, because impressions
// fade quietly. Meanwhile the engine treated them exactly like the healthy
// ones, paying for trend pieces Google would never see.
//
// So every title is sorted once a day by asking Google directly (Search
// Console's URL inspection) about its own recent posts:
//   healthy   new posts are being indexed
//   watch     some are, some are not; nothing changes, but look
//   recovery  hardly any are: no automatic trend pieces, a few wire rewrites a
//             week instead of dozens, and researched guides (lib/recovery.js)
// A title leaves recovery by itself when Google starts indexing it again.
import { prisma } from "./prisma.js";
import { siteCredentials } from "./site.js";
import { getGoogleAccessToken, googlePost } from "./google.js";

const KEY = "google_health";
const SAMPLE = 12;
const MIN_SAMPLE = 4;
const day = (ms) => new Date(ms).toISOString().slice(0, 10);

/** The last check: { at, sites: { slug: { tier, indexed, sample, ... } } }. */
export async function readGoogleHealth() {
  const row = await prisma.globalSetting.findUnique({ where: { key: KEY } }).catch(() => null);
  try {
    return JSON.parse(row?.value || "null");
  } catch {
    return null;
  }
}

/** Slugs in recovery, or null when no check has ever been stored. */
export async function recoverySlugs() {
  const health = await readGoogleHealth();
  if (!health?.sites) return null;
  return new Set(Object.entries(health.sites).filter(([, s]) => s.tier === "recovery").map(([slug]) => slug));
}

/**
 * The tier for a share of posts indexed. Too small a sample keeps the last
 * verdict, and recovery is left at half, not at the 35% that enters it, so a
 * title on the line does not change rules every morning.
 *
 * Impressions settle the doubtful cases. Data Centre had 3 of 12 indexed on
 * 7 Dec 2026 while its impressions tripled to 710 a week: slow, not rejected.
 * Barbering had 6 of 12 with impressions down by more than half: going.
 */
export function tierFor(indexed, sample, previous, week = null, weekBefore = null) {
  if (sample < MIN_SAMPLE) return previous || "watch";
  const share = indexed / sample;
  if (share >= 0.7) return "healthy";
  const growing = week >= 200 && week >= (weekBefore || 0);
  const falling = week != null && weekBefore > 0 && week < weekBefore * 0.6;
  if (share < 0.35) return growing ? "watch" : "recovery";
  if (falling || (share < 0.5 && previous === "recovery")) return "recovery";
  return "watch";
}

async function checkSite(site, token, before) {
  const { creds } = await siteCredentials(site.id);
  const property = creds.google_analytics?.gscSiteUrl;
  const wp = creds.wordpress;
  if (!property || !wp?.url) return before || null;

  // Two to fourteen days old: today's posts have not had a fair chance yet.
  const recent = await prisma.$queryRaw`
    select "wpPostId" id from "Article"
    where "siteId" = ${site.id} and status::text = 'published' and "wpPostId" is not null
      and "publishedAt" between now() - interval '14 days' and now() - interval '2 days'
    order by "publishedAt" desc`;
  // Spread across the fortnight. A busy title's newest twelve are all two or
  // three days old, which measures speed rather than acceptance.
  const step = Math.max(1, recent.length / SAMPLE);
  const posts = Array.from({ length: Math.min(SAMPLE, recent.length) }, (_, i) => recent[Math.floor(i * step)]);
  let links = [];
  if (posts.length) {
    // Authenticated: the host turns away anonymous datacentre traffic.
    const res = await fetch(
      `${wp.url.replace(/\/$/, "")}/wp-json/wp/v2/posts?include=${posts.map((p) => p.id).join(",")}&per_page=100&_fields=link`,
      {
        headers: { authorization: `Basic ${Buffer.from(`${wp.username}:${wp.appPassword}`).toString("base64")}`, "user-agent": "CogentBot/1.0" },
        signal: AbortSignal.timeout(20000),
      }
    );
    if (!res.ok) throw new Error(`WordPress ${res.status}`);
    links = (await res.json()).map((p) => p.link);
  }

  const verdicts = await Promise.all(
    links.map((inspectionUrl) =>
      googlePost(token, "https://searchconsole.googleapis.com/v1/urlInspection/index:inspect", { inspectionUrl, siteUrl: property })
        .then((r) => r.inspectionResult?.indexStatusResult?.verdict || null)
        .catch(() => null)
    )
  );
  // An inspection that failed says nothing either way, so it is not counted.
  const known = verdicts.filter(Boolean);
  const indexed = known.filter((v) => v === "PASS").length;

  // Search Console runs about two days behind, so both weeks end there.
  const impressions = async (from, to) => {
    const r = await googlePost(token, `https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(property)}/searchAnalytics/query`, {
      startDate: day(Date.now() - from * 864e5),
      endDate: day(Date.now() - to * 864e5),
      dataState: "all",
    }).catch(() => null);
    return r ? r.rows?.[0]?.impressions || 0 : null;
  };
  const [week, weekBefore] = await Promise.all([impressions(8, 2), impressions(15, 9)]);

  const tier = tierFor(indexed, known.length, before?.tier, week, weekBefore);
  return {
    tier,
    indexed,
    sample: known.length,
    week,
    weekBefore,
    since: before?.tier === tier ? before.since : day(Date.now()),
  };
}

/** Check every live title and store the result. A title that errors keeps its last verdict. */
export async function refreshGoogleHealth() {
  const before = (await readGoogleHealth())?.sites || {};
  const token = await getGoogleAccessToken(["https://www.googleapis.com/auth/webmasters.readonly"]);
  const live = await prisma.site.findMany({
    where: { engineEnabled: true, status: { in: ["live", "cold_start"] } },
    select: { id: true, slug: true },
  });
  const sites = {};
  const errors = [];
  await Promise.all(
    live.map(async (site) => {
      try {
        const result = await checkSite(site, token, before[site.slug]);
        if (result) sites[site.slug] = result;
      } catch (e) {
        errors.push(`${site.slug}: ${e.message}`);
        if (before[site.slug]) sites[site.slug] = before[site.slug];
      }
    })
  );
  const value = JSON.stringify({ at: new Date().toISOString(), sites, errors });
  await prisma.globalSetting.upsert({ where: { key: KEY }, update: { value }, create: { key: KEY, value } });
  return { sites, errors };
}
