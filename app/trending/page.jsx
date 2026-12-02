import Link from "next/link";
import FleetNav from "@/app/components/FleetNav";
import SubTabs, { FLEET_ANALYTICS_TABS } from "@/app/components/SubTabs";
import SiteMark from "@/app/components/SiteMark";
import { prisma, fleetRead } from "@/lib/prisma";
import { WINDOW_HOURS, parseNews, TREND_COST_CAP_USD, TREND_PASS_ESTIMATE_USD, autoCommissionOn, feedStatus } from "@/lib/trending";
import TrendCard from "./TrendCard";
import RefreshButton from "./RefreshButton";
import AutoToggle from "./AutoToggle";
import PushLiveButton from "./PushLiveButton";
import WithdrawButton from "./WithdrawButton";
import { livePerformance, trendingSearchTotals } from "@/lib/trending-performance";
import { risingCandidates, rankRising, risingSort } from "@/lib/rising-articles";
import { sourcesForRows } from "@/lib/article-sources";
import RisingArticles from "./RisingArticles";
import { ShowMore, ShowMoreRows } from "./ShowMore";

export const dynamic = "force-dynamic";
// Refresh now runs as a server action on this page and shares its budget.
export const maxDuration = 300;

// A trend still in Google's feed has lastSeenAt bumped on every refresh, which
// runs twice an hour; anything seen inside the last 75 minutes is still live.
const LIVE_MINUTES = 75;

function ago(d) {
  const mins = Math.round((Date.now() - new Date(d).getTime()) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  return hrs < 24 ? `${hrs}h ago` : `${Math.round(hrs / 24)}d ago`;
}

function ukTime(d) {
  if (!d) return "—";
  return new Date(d).toLocaleString("en-GB", { timeZone: "Europe/London", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

// What a commissioned piece is actually doing. "Written" used to cover both a
// piece QA had passed and one it had held, with the difference in small grey
// text beside it, so a held piece read as done and nobody knew why it never
// went live.
function stage(a, spentUsd = 0) {
  if (!a) return { label: "Gone", chip: "chip-general", note: null };
  if (a.status === "published") return { label: "Live", chip: "chip-audience", note: null };
  // Parked for one of two reasons, and they need different things from a
  // person, so say which.
  const atCeiling = spentUsd + TREND_PASS_ESTIMATE_USD > TREND_COST_CAP_USD;
  // Read from the article itself: a passed piece with no picture was parked
  // by the picture desk, which the old two-way label called "no readable
  // sources" (Poundland and Co-op Live, Nov 2026, both QA-passed).
  if (a.status === "idea") {
    const why = !a.body
      ? "No readable sources"
      : a.qaPassed && !a.imageUrl
        ? "No picture passed the gate"
        : atCeiling
          ? "Held by QA at the 40p ceiling"
          : "Held by QA";
    return { label: "Parked", chip: "chip-monetise", note: why };
  }
  if (a.status === "drafting") return { label: a.body ? "Repairing" : "Writing", chip: "chip-content", note: null };
  if (!a.qaPassed) return { label: "Held by QA", chip: "chip-monetise", note: atCeiling ? "At the ceiling · Preview to fix" : "Preview shows why" };
  if (!a.imageUrl) return { label: "Needs a picture", chip: "chip-monetise", note: null };
  return { label: "Ready", chip: "chip-audience", note: a.scheduledFor ? `Publishing ${ukTime(a.scheduledFor)}` : "Publishing next tick" };
}

// Spend shown in pence against the ceiling, from the agents' own run costs.
const USD_PER_GBP = 1.33;
function Cost({ usd }) {
  if (usd == null) return null;
  const pence = Math.round((usd / USD_PER_GBP) * 100);
  const cap = Math.round((TREND_COST_CAP_USD / USD_PER_GBP) * 100);
  const over = pence >= cap;
  return (
    <span className="num" title={`$${usd.toFixed(2)} of AI spend on this article`} style={{ fontSize: 13, fontWeight: 600, color: over ? "var(--neon-amber)" : "var(--text)", whiteSpace: "nowrap" }}>
      {pence < 100 ? `${pence}p` : `£${(pence / 100).toFixed(2)}`}
      <span style={{ opacity: 0.6 }}> / {cap}p</span>
    </span>
  );
}

/** Pence or pounds from USD, at the same rate as the 40p ceiling. */
function gbp(usd) {
  if (usd == null) return "—";
  const p = (usd / USD_PER_GBP) * 100;
  return p < 100 ? `${Math.round(p)}p` : `£${(p / 100).toFixed(2)}`;
}

const RANGES = [
  { key: "7d", label: "7D", days: 7 },
  { key: "1m", label: "1M", days: 30 },
  { key: "all", label: "All time", days: null },
];

function TrendingSummary({ s, hrefForRange }) {
  const n = (v) => (v == null ? "—" : Number(v).toLocaleString("en-GB"));
  // The five numbers JB asked for (23 Oct 2026), over one chosen window.
  // Clicks and impressions are Google Search Console, the domain property,
  // for every article commissioned from a trend. Posts and cost are the
  // trending articles published, and the AI spend incurred, in the window.
  const stats = [
    { label: "Organic clicks", value: n(s.clicks) },
    { label: "Impressions", value: n(s.impressions) },
    { label: "Total cost", value: gbp(s.cost) },
    { label: "Per article cost", value: s.posts ? gbp(s.cost / s.posts) : "—" },
    { label: "Total posts", value: n(s.posts) },
  ];
  return (
    <section className="panel trend-summary" style={{ padding: 18, marginBottom: 24 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap", marginBottom: 14 }}>
        <h3 style={{ margin: 0, fontSize: 14 }}>Trending articles</h3>
        <nav className="trend-range" aria-label="Period">
          {RANGES.map((r) => (
            <Link key={r.key} href={hrefForRange(r.key)} className={`fleet-nav-btn${s.range === r.key ? " is-active" : ""}`} scroll={false}>
              {r.label}
            </Link>
          ))}
        </nav>
      </div>
      <div className="trend-summary-grid">
        {stats.map((x) => (
          <div key={x.label}>
            <div className="stat-value" style={{ fontSize: 26 }}>{x.value}</div>
            <div className="stat-label">{x.label}</div>
          </div>
        ))}
      </div>
      <p className="micro" style={{ margin: "12px 0 0", opacity: 0.85 }}>
        Clicks and impressions: Google Search Console, all versions of each site. Google reports a day or more behind.
        {s.unmatched ? ` ${s.unmatched} live trending article${s.unmatched === 1 ? " has" : "s have"} no search data in this period yet.` : ""}
        {s.failedTitles ? ` ⚠ Search Console did not answer for ${s.failedTitles} title${s.failedTitles === 1 ? "" : "s"}, so the totals are short.` : ""}
      </p>
    </section>
  );
}

export default async function TrendingPage({ searchParams }) {
  const params = (await searchParams) || {};
  const showAll = params.all === "1";
  const only = typeof params.site === "string" ? params.site : null;
  const since = new Date(Date.now() - WINDOW_HOURS * 36e5);

  const sites = await prisma.site.findMany({
    where: { status: { in: ["live", "cold_start"] } },
    orderBy: { name: "asc" },
  });

  const feed = await feedStatus();
  const [topics, commissioned, latest, hidden, rising] = await Promise.all([
    prisma.trendingTopic.findMany({
      // Google Trends and stories trending on a title's own wire. Search
      // Console movers have their own section now.
      where: { source: { in: ["google_trends", "news_cluster"] }, lastSeenAt: { gte: since }, status: { in: showAll ? ["new", "irrelevant"] : ["new"] } },
      include: { site: { select: { slug: true, name: true, status: true, markAccent: true, accentHex: true, markUrl: true } } },
      orderBy: [{ lastSeenAt: "desc" }],
      take: 200,
    }),
    // Every commissioned trend, not the newest 150: the summary is "all time",
    // and with 35 parked pieces in the newest 150 the oldest live articles
    // (October's, which carry most of the clicks) fell off the end. On 2 Dec
    // 2026 the tab showed 115 posts and 58 clicks for 220 live articles.
    prisma.trendingTopic.findMany({
      where: { status: "commissioned" },
      include: { site: true },
      orderBy: { commissionedAt: "desc" },
    }),
    prisma.trendingTopic.findFirst({ orderBy: { lastSeenAt: "desc" }, select: { lastSeenAt: true } }),
    prisma.trendingTopic.count({ where: { lastSeenAt: { gte: since }, status: "irrelevant" } }),
    risingCandidates(params.rrange).catch((e) => ({ dates: [], rows: [], errors: [e.message] })),
  ]);

  // Articles are tenanted; this is the fleet view, so read them across titles.
  const articleIds = commissioned.map((t) => t.articleId).filter(Boolean);
  const articles = articleIds.length
    ? await fleetRead().article.findMany({
        where: { id: { in: articleIds } },
        select: { id: true, title: true, status: true, scheduledFor: true, publishedAt: true, qaPassed: true, imageUrl: true, wpPostId: true, body: true },
      })
    : [];
  const articleById = new Map(articles.map((a) => [a.id, a]));

  // What each commissioned article has cost so far, from the agents' runs.
  const spend = articleIds.length
    ? await fleetRead().agentRun.groupBy({ by: ["articleId"], where: { articleId: { in: articleIds } }, _sum: { costUsd: true } })
    : [];
  const costById = new Map(spend.map((r) => [r.articleId, r._sum.costUsd || 0]));

  // Once live, a piece leaves the commissioning list for the Live articles
  // table, which is about how it is doing rather than where it has got to.
  const isLive = (t) => articleById.get(t.articleId)?.status === "published";
  const inProgress = commissioned.filter((t) => !isLive(t));
  const liveAll = commissioned
    .filter(isLive)
    .sort((x, y) => new Date(articleById.get(y.articleId).publishedAt) - new Date(articleById.get(x.articleId).publishedAt));
  // The Live articles table shows the newest 150; the summary counts them all.
  const live = liveAll.slice(0, 150);
  const perf = live.length
    ? await livePerformance(
        live.map((t) => {
          const a = articleById.get(t.articleId);
          return { siteId: t.siteId, articleId: a.id, wpPostId: a.wpPostId, publishedAt: a.publishedAt };
        })
      )
    : new Map();

  // The summary panel: one period, chosen by ?range= (7d, 1m, all).
  const range = RANGES.some((r) => r.key === params.range) ? params.range : "all";
  const rangeDays = RANGES.find((r) => r.key === range).days;
  const rangeStart = rangeDays ? new Date(Date.now() - rangeDays * 864e5) : null;
  const slugOf = (x) => String(x || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const search = await trendingSearchTotals(
    liveAll.map((t) => {
      const a = articleById.get(t.articleId);
      return { siteId: t.siteId, link: perf.get(t.articleId)?.link || null, slugs: [slugOf(t.term), slugOf(a?.title)] };
    }),
    rangeDays
  );
  // Spend in the window: AI runs on trending articles that started in it.
  const periodSpend = articleIds.length
    ? await fleetRead().agentRun.aggregate({
        where: { articleId: { in: articleIds }, ...(rangeStart ? { startedAt: { gte: rangeStart } } : {}) },
        _sum: { costUsd: true },
      })
    : { _sum: { costUsd: 0 } };
  const summary = {
    range,
    clicks: search.clicks,
    impressions: search.impressions,
    unmatched: Math.max(0, search.total - search.matched),
    cost: periodSpend._sum.costUsd || 0,
    posts: liveAll.filter((t) => !rangeStart || new Date(articleById.get(t.articleId).publishedAt) >= rangeStart).length,
    failedTitles: search.failed || 0,
  };
  // Rising Articles as shown, and where each of its articles came from.
  const risingShown = rankRising(rising, params.rsort);
  const risingSources = await sourcesForRows(risingShown.rows).catch(() => ({}));

  // Rising Articles' own sort and period, kept apart from the summary's period.
  const hrefForRising = ({ sort, range }) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (typeof v === "string" && k !== "rsort" && k !== "rrange") q.set(k, v);
    const nextRange = range ?? params.rrange ?? "7d";
    const nextSort = risingSort(sort ?? params.rsort, nextRange);
    if (nextRange !== "7d") q.set("rrange", nextRange);
    if (nextSort !== "rising") q.set("rsort", nextSort);
    const qs = q.toString();
    return qs ? `/trending?${qs}` : "/trending";
  };
  const hrefForRange = (key) => {
    const q = new URLSearchParams();
    if (only) q.set("site", only);
    if (showAll) q.set("all", "1");
    if (key !== "all") q.set("range", key);
    const qs = q.toString();
    return qs ? `/trending?${qs}` : "/trending";
  };

  const liveCutoff = Date.now() - LIVE_MINUTES * 60000;
  // Matched first, then still live, then biggest. Volume leads within that
  // because it is the reason to act: fit has already been floored at match
  // time, so every matched card is a genuine fit. A trend that has dropped out
  // of Google's feed is still worth seeing for a day, but not first.
  const cards = topics
    .map((t) => ({
      id: t.id,
      source: t.source,
      market: t.market,
      term: t.term,
      traffic: t.traffic,
      trafficNum: t.trafficNum || 0,
      spike: t.spike,
      position: t.position,
      relevance: t.relevance || 0,
      angle: t.angle,
      keywords: t.keywords,
      why: t.why,
      news: parseNews(t),
      siteSlug: t.site?.slug || null,
      site: t.site || null,
      live: new Date(t.lastSeenAt).getTime() >= liveCutoff,
      seen: `first seen ${ago(t.firstSeenAt)}`,
    }))
    .sort(
      (a, b) =>
        Number(Boolean(b.siteSlug)) - Number(Boolean(a.siteSlug)) ||
        Number(b.live) - Number(a.live) ||
        b.trafficNum - a.trafficNum ||
        b.relevance - a.relevance
    );

  const siteOptions = sites.map((s) => ({ slug: s.slug, name: s.name }));
  // One list across every title, filtered by a pill row rather than split into
  // a section per title: per-title sections put one card in each and left most
  // of the page empty.
  // One card per title per term. A global title follows several markets, and
  // "pga tour" trending in both GB and the US is one story for Golf Resort,
  // not two; the bigger market's card is the one kept.
  const seenCard = new Set();
  const matched = cards
    .filter((c) => c.siteSlug)
    .filter((c) => {
      const key = `${c.siteSlug}|${c.term.toLowerCase()}`;
      if (seenCard.has(key)) return false;
      seenCard.add(key);
      return true;
    });
  const counts = new Map();
  for (const c of matched) counts.set(c.siteSlug, (counts.get(c.siteSlug) || 0) + 1);
  const filterSites = sites.filter((s) => counts.has(s.slug));
  const shown = only ? matched.filter((c) => c.siteSlug === only) : matched;
  const unmatched = cards.filter((c) => !c.siteSlug);
  const hrefFor = (slug) => {
    const q = new URLSearchParams();
    if (slug) q.set("site", slug);
    if (showAll) q.set("all", "1");
    if (params.range && params.range !== "all") q.set("range", params.range);
    const qs = q.toString();
    return qs ? `/trending?${qs}` : "/trending";
  };

  return (
    <main className="fleet-wrap">
      <header className="fleet-head">
        <div>
          <span className="micro">Cogent Incubator</span>
          <h1>Trending Topics</h1>
        </div>
        <div className="fleet-head-right">
          <FleetNav />
        </div>
      </header>

      <SubTabs items={FLEET_ANALYTICS_TABS} active="/trending" />

      <div style={{ maxWidth: 1360, margin: "0 auto", width: "100%", minWidth: 0 }}>
        <section className="panel panel-glow stagger" style={{ marginBottom: 24 }}>
          <div className="trend-intro">
            <div style={{ flex: 1, minWidth: 260 }}>
              <h2 style={{ margin: "0 0 6px", fontSize: 18 }}>What people are searching for and reporting right now</h2>
              <p style={{ color: "var(--muted)", fontSize: 14, margin: 0, maxWidth: 720 }}>
                Google&rsquo;s live trending searches, and stories three or more outlets have run on a title&rsquo;s own
                wire in the last day and a half, matched to the title whose readers would care.
                Commission one and it is written from the publishers&rsquo; reporting, checked, and published
                as soon as it passes, without waiting for a slot.
              </p>
            </div>
            <div className="trend-intro-side">
              <div className="trend-intro-actions">
                <AutoToggle on={await autoCommissionOn()} />
                <RefreshButton />
              </div>
              <span className="micro">
                last checked {latest ? `${ago(latest.lastSeenAt)} (${ukTime(latest.lastSeenAt)})` : "never"} · refreshes every 30 min
              </span>
              {/* Where the trends came from on the last refresh. Amber when the
                  feed is down to Google's RSS top ten, which is how the full
                  feed broke unnoticed for a week in November 2026. */}
              {(() => {
                const f = feed?.feed?.GB || Object.values(feed?.feed || {})[0];
                if (!f) return null;
                return (
                  <span className="micro" style={{ color: feed.degraded ? "var(--neon-amber)" : undefined }}>
                    {feed.degraded ? "⚠ " : ""}source: {f.source} · {f.count} trends
                  </span>
                );
              })()}
              {/* The news pulse: broad searches per title over the last 12
                  hours, clustered with each title's wire (lib/news-pulse.js). */}
              {feed?.pulse && (
                <span className="micro">
                  news pulse: {feed.pulse.google || 0} Google News articles
                  {" · GDELT "}
                  {feed.pulse.gdeltRefused && !feed.pulse.gdelt ? "refused this time" : `${feed.pulse.gdelt || 0} articles`}
                </span>
              )}
              <Link href={showAll ? "/trending" : "/trending?all=1"} className="micro">
                {showAll ? "Show only matched topics" : `Show everything trending (${hidden} not matched to a title)`}
              </Link>
            </div>
          </div>
        </section>

        <TrendingSummary s={summary} hrefForRange={hrefForRange} />

        {!matched.length && (
          <section className="panel" style={{ marginBottom: 24 }}>
            <p style={{ margin: 0, color: "var(--muted)", fontSize: 14 }}>
              Nothing in the last {WINDOW_HOURS} hours fits a title yet. Most of what trends is sport and
              celebrity; the matches come in bursts when business news breaks.
            </p>
          </section>
        )}

        {matched.length > 0 && (
          <nav className="trend-filters" aria-label="Filter by title">
            <Link href={hrefFor(null)} className={`fleet-nav-btn${!only ? " is-active" : ""}`}>
              All titles · {matched.length}
            </Link>
            {filterSites.map((s) => (
              <Link key={s.slug} href={hrefFor(s.slug)} className={`fleet-nav-btn${only === s.slug ? " is-active" : ""}`}>
                <SiteMark site={s} size={18} showStatus={false} />
                {s.name} · {counts.get(s.slug)}
              </Link>
            ))}
          </nav>
        )}

        {shown.length > 0 && (
          <ShowMore className="trend-list">
            {shown.map((t) => (
              <TrendCard key={t.id} topic={t} sites={siteOptions} />
            ))}
          </ShowMore>
        )}

        {showAll && unmatched.length > 0 && (
          <section style={{ marginBottom: 28 }}>
            <h2 style={{ margin: "0 0 12px", fontSize: 16 }}>Trending, but no title&rsquo;s readers would care</h2>
            <ShowMore className="trend-list">
              {unmatched.map((t) => (
                <TrendCard key={t.id} topic={t} sites={siteOptions} />
              ))}
            </ShowMore>
          </section>
        )}

        <RisingArticles data={risingShown} sources={risingSources} sites={sites} trendUrls={[...perf.values()].map((m) => m?.link).filter(Boolean)} hrefFor={hrefForRising} />

        <section className="panel" style={{ padding: 18, marginBottom: 24 }}>
          <h3 style={{ margin: "0 0 4px", fontSize: 14 }}>Commissioned from trends</h3>
          <p className="micro" style={{ margin: "0 0 14px" }}>being written, checked and published · moves to Live articles once it is up</p>
          {inProgress.length ? (
            <ShowMore>
              {inProgress.map((t) => {
                const a = articleById.get(t.articleId);
                const spentUsd = a ? costById.get(a.id) || 0 : 0;
                const { label, chip, note } = stage(a, spentUsd);
                return (
                  <div key={t.id} className="commission-row">
                    <div className="commission-title">
                      {t.site && <SiteMark site={t.site} size={24} showStatus={false} />}
                      <div style={{ minWidth: 0 }}>
                        <div className="commission-headline">{a?.title || t.angle || t.term}</div>
                        <div className="micro">“{t.term}” · {ukTime(t.commissionedAt)}</div>
                      </div>
                    </div>
                    <div className="commission-stage">
                      <span className={`chip ${chip}`}>{label}</span>
                      {note && <span className="commission-note">{note}</span>}
                    </div>
                    <div className="commission-cost">{a && <Cost usd={spentUsd} />}</div>
                    <div className="commission-actions">
                      {t.site && a && a.status !== "published" && (
                        <PushLiveButton
                          topicId={t.id}
                          siteSlug={t.site.slug}
                          siteName={t.site.name}
                          needsDraft={a.status === "drafting" || a.status === "idea" || !a.qaPassed}
                          needsPicture={!a.imageUrl}
                        />
                      )}
                      {t.site && a && (
                        <Link href={`/s/${t.site.slug}/content/article/${a.id}?from=trending`} className="commission-link" title="See the article, its picture and the QA report">
                          Preview
                        </Link>
                      )}
                      {a && a.status !== "published" && <WithdrawButton topicId={t.id} />}
                    </div>
                  </div>
                );
              })}
            </ShowMore>
          ) : (
            <p style={{ color: "var(--muted)", fontSize: 13, margin: 0 }}>Nothing in progress.</p>
          )}
        </section>

        <section className="panel" style={{ padding: 18, marginBottom: 24 }}>
          <h3 style={{ margin: "0 0 4px", fontSize: 14 }}>Live articles</h3>
          <p className="micro" style={{ margin: "0 0 14px" }}>
            since each went live · views from GA4 (a few hours behind) · search figures from Search Console (a day or more behind, so new pieces show dashes)
          </p>
          {live.length ? (
            <div style={{ overflowX: "auto" }}>
              <table className="live-table" style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                <thead>
                  <tr>
                    {["Article", "Article views", "Organic clicks", "Impressions", "Position", "Cost", ""].map((h, n) => (
                      <th key={n} className="micro" style={{ textAlign: n === 0 ? "left" : "right", padding: "0 0 8px 14px", paddingLeft: n === 0 ? 0 : 14, fontWeight: 400, color: "var(--muted)", borderBottom: "1px solid var(--line)" }}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  <ShowMoreRows colSpan={7}>
                  {live.map((t) => {
                    const a = articleById.get(t.articleId);
                    const m = perf.get(a.id) || {};
                    const num = (v) => (v == null ? "—" : Number(v).toLocaleString("en-GB"));
                    const cell = { padding: "11px 0 11px 14px", borderBottom: "1px solid var(--line)", textAlign: "right", whiteSpace: "nowrap" };
                    return (
                      <tr key={t.id}>
                        <td className="live-article" style={{ ...cell, textAlign: "left", paddingLeft: 0, whiteSpace: "normal" }}>
                          <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                            {t.site && <SiteMark site={t.site} size={22} showStatus={false} />}
                            <div style={{ minWidth: 0 }}>
                              <div>{a.title}</div>
                              <div className="micro">“{t.term}” · live {ukTime(a.publishedAt)}</div>
                            </div>
                          </div>
                        </td>
                        <td className="num live-metric" data-label="Views" style={{ ...cell, fontWeight: 700 }}>{num(m.views)}</td>
                        <td className="num live-metric" data-label="Clicks" style={cell}>{num(m.clicks)}</td>
                        <td className="num live-metric" data-label="Impr." style={{ ...cell, color: "var(--muted)" }}>{num(m.impressions)}</td>
                        <td className="num live-metric" data-label="Pos." style={{ ...cell, color: "var(--muted)" }}>{m.position == null ? "—" : m.position.toFixed(1)}</td>
                        <td className="live-metric" data-label="Cost" style={cell}><Cost usd={costById.get(a.id) || 0} /></td>
                        <td className="live-action" style={cell}>
                          {m.link ? (
                            <a href={m.link} target="_blank" rel="noreferrer noopener" className="btn" style={{ padding: "5px 12px", fontSize: 12, textDecoration: "none" }}>
                              View article ↗
                            </a>
                          ) : (
                            <span className="micro">link unavailable</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  </ShowMoreRows>
                </tbody>
              </table>
            </div>
          ) : (
            <p style={{ color: "var(--muted)", fontSize: 13, margin: 0 }}>Nothing live from a trend yet.</p>
          )}
        </section>
      </div>
    </main>
  );
}
