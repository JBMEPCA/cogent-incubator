import { unstable_cache } from "next/cache";
import { siteCredentials } from "./site";
import { isGoogleConfigured, getGoogleAccessToken, googlePost } from "./google";

// How a trending article is doing once it is live: views from GA4, organic
// clicks, impressions and average position from Search Console, all for that
// one page since it was published.
//
// Neither source is instant. GA4 runs a few hours behind and Search Console a
// day or more, so a piece published this morning shows dashes until the data
// exists; a dash means "not reported yet", never zero.

const SCOPES = ["https://www.googleapis.com/auth/webmasters.readonly", "https://www.googleapis.com/auth/analytics.readonly"];
const day = (d) => new Date(d).toISOString().slice(0, 10);

/** The post's public URL, from WordPress. Cached for a day: a slug rarely changes. */
const postLink = (siteId, wpPostId) =>
  unstable_cache(
    async () => {
      const { creds } = await siteCredentials(siteId);
      if (!creds.wordpress) return null;
      const { fetchPostRaw } = await import("./wordpress");
      // Thrown, not returned as null: unstable_cache keeps a null for the full
      // day, so one refused request (the host's bot check does this now and
      // then) dropped that article from the totals until tomorrow. A throw is
      // not cached, so the next page load simply asks again.
      const link = (await fetchPostRaw(creds.wordpress, wpPostId)).link;
      if (!link) throw new Error("post has no link");
      return link;
    },
    ["trend-post-link", siteId, String(wpPostId)],
    { revalidate: 86400 }
  )().catch(() => null);

async function ga4Views(token, propertyId, path, since) {
  const res = await googlePost(token, `https://analyticsdata.googleapis.com/v1beta/properties/${String(propertyId).trim()}:runReport`, {
    dateRanges: [{ startDate: day(since), endDate: "today" }],
    metrics: [{ name: "screenPageViews" }],
    dimensionFilter: { filter: { fieldName: "pagePath", stringFilter: { matchType: "EXACT", value: path } } },
  });
  const v = res.rows?.[0]?.metricValues?.[0]?.value;
  return v == null ? 0 : Number(v);
}

async function gscPage(token, property, link, since) {
  const res = await googlePost(token, `https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(property)}/searchAnalytics/query`, {
    startDate: day(since),
    endDate: day(Date.now()),
    dataState: "all",
    dimensionFilterGroups: [{ filters: [{ dimension: "page", operator: "equals", expression: link }] }],
  });
  const r = res.rows?.[0];
  return r ? { clicks: r.clicks, impressions: r.impressions, position: Math.round(r.position * 10) / 10 } : null;
}

/** One live article's numbers. Cached ten minutes so the tab stays quick. */
const performanceFor = (siteId, articleId, wpPostId, publishedAt) =>
  unstable_cache(
    async () => {
      const link = await postLink(siteId, wpPostId);
      const out = { link, views: null, clicks: null, impressions: null, position: null };
      if (!link || !isGoogleConfigured()) return out;
      const { creds } = await siteCredentials(siteId);
      const ga = creds.google_analytics || {};
      const since = publishedAt || Date.now();
      let token;
      try {
        token = await getGoogleAccessToken(SCOPES);
      } catch {
        return out;
      }
      const [views, gsc] = await Promise.allSettled([
        ga.ga4PropertyId ? ga4Views(token, ga.ga4PropertyId, new URL(link).pathname, since) : Promise.resolve(null),
        ga.gscSiteUrl ? gscPage(token, ga.gscSiteUrl, link, since) : Promise.resolve(null),
      ]);
      if (views.status === "fulfilled") out.views = views.value;
      if (gsc.status === "fulfilled" && gsc.value) Object.assign(out, gsc.value);
      return out;
    },
    ["trend-perf", articleId],
    { revalidate: 600 }
  )();

/** Numbers for a list of live articles, side by side. */
export async function livePerformance(items) {
  const rows = await Promise.all(
    items.map((i) =>
      performanceFor(i.siteId, i.articleId, i.wpPostId, i.publishedAt ? new Date(i.publishedAt).getTime() : null).catch(() => ({}))
    )
  );
  return new Map(items.map((i, n) => [i.articleId, rows[n]]));
}


/**
 * Google Search Console clicks and impressions for the trending articles over
 * a window, as the panel at the top of the Trending tab shows them.
 *
 * One page-level query per title for the window, not one per article, then
 * each article matched to its page: by its live URL where WordPress gave one,
 * otherwise by its slug (the search term since 6 Oct, the headline before).
 * Domain properties throughout (sc-domain:), which count every version of the
 * address, so this is the fullest figure Search Console has. Cached ten minutes.
 *
 * items: [{ siteId, link, slugs }]. days: 7, 30, or null for all time.
 */
export async function trendingSearchTotals(items, days) {
  const key = ["trend-totals-v2", String(days || "all"), String(items.length), items.map((i) => i.link || i.slugs?.[0] || "").join("|").slice(0, 900)];
  return unstable_cache(
    async () => {
      const out = { clicks: 0, impressions: 0, matched: 0, total: items.length, failed: 0 };
      if (!items.length || !isGoogleConfigured()) return out;
      let token;
      try {
        token = await getGoogleAccessToken(SCOPES);
      } catch {
        return out;
      }
      const start = days ? day(Date.now() - days * 864e5) : "2026-09-01";
      const bySite = new Map();
      for (const i of items) {
        if (!bySite.has(i.siteId)) bySite.set(i.siteId, []);
        bySite.get(i.siteId).push(i);
      }
      const path = (u) => {
        try {
          return new URL(u).pathname.replace(/\/+$/, "").toLowerCase();
        } catch {
          return "";
        }
      };
      await Promise.all(
        [...bySite.entries()].map(async ([siteId, list]) => {
          const { creds } = await siteCredentials(siteId);
          const property = creds.google_analytics?.gscSiteUrl;
          if (!property) return;
          // Paged, and tried twice. A failure used to drop the whole title
          // from the totals without a word; now it is counted and the tab says
          // how many titles Search Console did not answer for.
          let rows = [];
          const query = async () => {
            const all = [];
            for (let startRow = 0; startRow < 200000; startRow += 25000) {
              const res = await googlePost(token, `https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(property)}/searchAnalytics/query`, {
                startDate: start,
                endDate: day(Date.now()),
                dimensions: ["page"],
                rowLimit: 25000,
                startRow,
                dataState: "all",
              });
              all.push(...(res.rows || []));
              if ((res.rows || []).length < 25000) break;
            }
            return all;
          };
          try {
            const got = await query().catch(() => query());
            rows = got.map((r) => ({ path: path(r.keys[0]), clicks: r.clicks, impressions: r.impressions }));
          } catch {
            out.failed++;
            return;
          }
          // A page can appear under more than one address (a trailing slash,
          // a query string); every row for the article's path counts.
          for (const i of list) {
            const own = i.link ? path(i.link) : null;
            const slugs = (i.slugs || []).filter(Boolean);
            const hits = rows.filter((r) => {
              if (own && r.path === own) return true;
              const leaf = r.path.split("/").pop();
              return slugs.some((sl) => leaf === sl || (sl.length > 20 && leaf.startsWith(sl.slice(0, 40))));
            });
            if (!hits.length) continue;
            out.matched++;
            for (const h of hits) {
              out.clicks += h.clicks;
              out.impressions += h.impressions;
            }
          }
        })
      );
      return out;
    },
    key,
    { revalidate: 600 }
  )();
}
