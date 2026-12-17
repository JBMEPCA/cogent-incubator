/**
 * Reporting for past issues, read from Mailchimp and cached briefly.
 *
 * This said "no cron and no local copy, caching would buy nothing" — which was
 * right about freshness and wrong about latency. A report is four Mailchimp
 * calls in two serial rounds, two of them pulling 200 records, and the page is
 * force-dynamic, so every single navigation to it paid the full round trip.
 * That is what made the newsletter page the slowest screen in the app.
 *
 * Fifteen minutes is well inside how often these numbers actually move: opens
 * and clicks on an issue sent yesterday do not change materially within a
 * quarter of an hour.
 */

import { unstable_cache } from "next/cache";
import { mc, BRIEFING_TITLE_MARK, isLeadsTitle } from "./newsletter";

// The audience id is the title's own, passed in rather than read from the
// environment: on a shared Mailchimp account a wrong list id does not error, it
// quietly reports another magazine's numbers as yours.

const pct = (v) => (typeof v === "number" ? v : null);

/**
 * Every issue this audience has been sent, newest first.
 *
 * /reports ignores list_id, so it is filtered here. That is not a nicety: on a
 * shared account the newest campaign is usually another magazine's.
 */
export async function issueHistory(audienceId, limit = 24) {
  const data = await mc(`/reports?count=200&type=regular&sort_field=send_time&sort_dir=DESC`);
  return (data.reports ?? [])
    .filter((r) => r.list_id === audienceId && r.emails_sent > 0)
    .slice(0, limit)
    .map((r) => {
      const hard = r.bounces?.hard_bounces ?? 0;
      const soft = r.bounces?.soft_bounces ?? 0;
      return {
        id: r.id,
        webId: r.web_id,
        title: r.campaign_title,
        subject: r.subject_line,
        sentAt: r.send_time,
        sent: r.emails_sent,
        delivered: r.emails_sent - hard - soft,
        openRate: pct(r.opens?.open_rate),
        uniqueOpens: r.opens?.unique_opens ?? 0,
        clickRate: pct(r.clicks?.click_rate),
        uniqueClicks: r.clicks?.unique_clicks ?? 0,
        hardBounces: hard,
        softBounces: soft,
        unsubscribed: r.unsubscribed ?? 0,
        complaints: r.abuse_reports ?? 0,
      };
    });
}

/**
 * Which stories people actually clicked.
 *
 * Grouped by destination, not by link. Every story in the template is linked
 * three times over, from its image, its headline and its read-more, so
 * Mailchimp reports three separate rows for one article. Left ungrouped, a
 * story's clicks are split three ways and it can rank below something less
 * popular that happened to be linked once.
 */
export async function topLinks(campaignId, limit = 8) {
  const d = await mc(`/reports/${campaignId}/click-details?count=200`);

  const byUrl = new Map();
  for (const u of d.urls_clicked ?? []) {
    // Tracking params differ per position; the article is the same article.
    const key = (u.url ?? "").split("?")[0].replace(/\/$/, "");
    const prev = byUrl.get(key) ?? { url: key, clicks: 0, total: 0, links: 0 };
    prev.clicks += u.unique_clicks ?? 0;
    prev.total += u.total_clicks ?? 0;
    prev.links += 1;
    byUrl.set(key, prev);
  }

  return [...byUrl.values()]
    .sort((a, b) => b.clicks - a.clicks || b.total - a.total)
    .slice(0, limit);
}

/** Subscriber count month by month. Shape varies by account age, so read it loosely. */
export async function growthHistory(audienceId, months = 12) {
  const d = await mc(`/lists/${audienceId}/growth-history?count=${months}&sort_field=month&sort_dir=DESC`);
  return (d.history ?? [])
    .map((h) => ({
      month: h.month,
      subscribed: h.subscribed ?? h.existing ?? 0,
      imports: h.imports ?? 0,
      optins: h.optins ?? 0,
      unsubscribed: h.unsubscribed ?? 0,
    }))
    .reverse();
}

/** Everything the page needs, with one failure never taking out the rest. */
async function buildNewsletterReport(audienceId) {
  const [list, issues] = await Promise.all([
    mc(`/lists/${audienceId}?fields=name,stats.member_count,stats.unsubscribe_count,stats.cleaned_count`).catch(() => null),
    issueHistory(audienceId).catch(() => []),
  ]);

  const [growth, links] = await Promise.all([
    growthHistory(audienceId).catch(() => []),
    issues[0] ? topLinks(issues[0].id).catch(() => []) : Promise.resolve([]),
  ]);

  const measurable = issues.filter((i) => i.sent > 0);
  const avg = (key) =>
    measurable.length
      ? measurable.reduce((s, i) => s + (i[key] ?? 0), 0) / measurable.length
      : null;

  return {
    audience: list?.name ?? null,
    subscribers: list?.stats?.member_count ?? 0,
    unsubscribes: list?.stats?.unsubscribe_count ?? 0,
    cleaned: list?.stats?.cleaned_count ?? 0,
    issues,
    growth,
    latestLinks: links,
    avgOpenRate: avg("openRate"),
    avgClickRate: avg("clickRate"),
    totalSent: issues.reduce((s, i) => s + i.sent, 0),
  };
}

/**
 * The cached entry point. Keyed on the audience, so two titles on the same
 * Mailchimp account never share an entry — the one mistake in this file that
 * would silently report another magazine's numbers as yours.
 */
export function newsletterReport(audienceId) {
  return unstable_cache(
    () => buildNewsletterReport(audienceId),
    ["newsletter-report", String(audienceId)],
    { revalidate: 900 }
  )();
}

// ---- the fleet view ----

const SEND_WINDOW_DAYS = 30;

/** Weighted by emails sent, so a 40-person send can't swing the average. */
function weighted(reports, field) {
  const sent = reports.reduce((s, r) => s + r.emails_sent, 0);
  if (!sent) return null;
  return reports.reduce((s, r) => s + (r[field] ?? 0) * r.emails_sent, 0) / sent;
}

async function buildFleetSendStats() {
  // One call for the whole fleet. The account is shared, so /reports already
  // holds every title's campaigns; splitting by list_id here is cheaper than
  // ten filtered calls and gives the same answer. 200 covers roughly ten weeks
  // at two sends a week per title.
  const data = await mc(
    `/reports?count=200&type=regular&sort_field=send_time&sort_dir=DESC` +
      `&fields=reports.list_id,reports.campaign_title,reports.subject_line,reports.send_time,reports.emails_sent,` +
      `reports.opens.open_rate,reports.clicks.click_rate,reports.unsubscribed,reports.bounces`
  );
  const since = Date.now() - SEND_WINDOW_DAYS * 864e5;
  const byList = {};
  for (const r of data.reports ?? []) {
    if (!r.emails_sent || isLeadsTitle(r.campaign_title)) continue;
    (byList[r.list_id] ??= []).push({
      title: r.campaign_title,
      subject: r.subject_line,
      sentAt: r.send_time,
      emails_sent: r.emails_sent,
      open: r.opens?.open_rate ?? null,
      click: r.clicks?.click_rate ?? null,
      unsubscribed: r.unsubscribed ?? 0,
      bounced: (r.bounces?.hard_bounces ?? 0) + (r.bounces?.soft_bounces ?? 0),
    });
  }

  const out = {};
  for (const [listId, all] of Object.entries(byList)) {
    const recent = all.filter((r) => new Date(r.sentAt).getTime() >= since);
    const last = all[0];
    out[listId] = {
      issues: recent.length,
      briefings: recent.filter((r) => r.title?.includes(BRIEFING_TITLE_MARK)).length,
      emails: recent.reduce((s, r) => s + r.emails_sent, 0),
      openRate: weighted(recent, "open"),
      clickRate: weighted(recent, "click"),
      unsubscribed: recent.reduce((s, r) => s + r.unsubscribed, 0),
      bounced: recent.reduce((s, r) => s + r.bounced, 0),
      last: last ? { sentAt: last.sentAt, subject: last.subject, sent: last.emails_sent, open: last.open } : null,
    };
  }
  return out;
}

/**
 * Sends per audience over the last thirty days, for every title at once:
 * { [audienceId]: { issues, briefings, emails, openRate, clickRate, ... } }.
 * Cached fifteen minutes like the per-title report, for the same reason.
 */
export function fleetSendStats() {
  return unstable_cache(buildFleetSendStats, ["fleet-send-stats"], { revalidate: 900 })();
}

export const FLEET_SEND_WINDOW_DAYS = SEND_WINDOW_DAYS;

// ---- the latest issue, per title ----

/**
 * The most recent issue each title sent, with the numbers that mean something.
 *
 * Deliberately NOT the same metrics as the thirty-day table above, which uses
 * Mailchimp's headline rates. Those count Apple Mail Privacy Protection and
 * corporate security scanners as readers, and on this fleet about 70% of all
 * recorded clicks are scanners rather than people. Golf's raw click rate read
 * 7.28% on an issue where 55 human beings clicked out of 4,791.
 *
 * So: delivered rather than sent, proxy-excluded opens, human clicks, and the
 * HARD bounce rate on its own because that is the number the send gate blocks
 * on. The older fields are kept as a fallback for any account or campaign where
 * Mailchimp has not filled the newer ones in.
 *
 * NOT unstable_cache. On 9 October that served the send gate eleven-day-old
 * reports, because Vercel freezes the function before a stale-while-revalidate
 * refresh can finish, and a panel whose whole purpose is "what went out this
 * morning" is the worst possible place to repeat that. A plain in-memory cache
 * expires honestly: a cold lambda pays one Mailchimp call.
 */
const LATEST_TTL_MS = 120_000;
let latestCache = null;

const rate = (part, whole) => (whole > 0 ? part / whole : null);

async function buildLatestIssues() {
  const data = await mc(
    `/reports?count=200&type=regular&sort_field=send_time&sort_dir=DESC` +
      `&fields=reports.id,reports.list_id,reports.campaign_title,reports.subject_line,reports.send_time,` +
      `reports.emails_sent,reports.bounces,reports.unsubscribed,reports.abuse_reports,reports.opens,reports.clicks`
  );
  const out = {};
  for (const r of data.reports ?? []) {
    if (!r.emails_sent || out[r.list_id] || isLeadsTitle(r.campaign_title)) continue; // sorted newest first, so the first one wins
    const hard = r.bounces?.hard_bounces ?? 0;
    const soft = r.bounces?.soft_bounces ?? 0;
    const delivered = r.emails_sent - hard - soft;
    const opens = r.opens?.proxy_excluded_unique_opens ?? r.opens?.unique_opens ?? 0;
    const clicks = r.clicks?.subscriber_clicks_human ?? r.clicks?.unique_subscriber_clicks ?? 0;
    out[r.list_id] = {
      id: r.id,
      subject: r.subject_line,
      sentAt: r.send_time,
      kind: r.campaign_title?.includes(BRIEFING_TITLE_MARK) ? "Monday briefing" : "Thursday weekly",
      sent: r.emails_sent,
      delivered,
      opens,
      openRate: r.opens?.proxy_excluded_open_rate ?? rate(opens, delivered),
      clicks,
      clickRate: r.clicks?.click_rate_human ?? rate(clicks, delivered),
      hardBounces: hard,
      hardRate: rate(hard, r.emails_sent),
      unsubscribed: r.unsubscribed ?? 0,
      complaints: r.abuse_reports ?? 0,
    };
  }
  return out;
}

/**
 * { [audienceId]: { subject, sentAt, kind, delivered, openRate, clickRate, … } }
 * for the newest issue on every list the account holds.
 */
export async function latestIssueStats() {
  if (latestCache && Date.now() - latestCache.at < LATEST_TTL_MS) return latestCache.value;
  const value = await buildLatestIssues();
  latestCache = { at: Date.now(), value };
  return value;
}

/** The gate blocks a title that goes over this on two issues running. */
export const MAX_HARD_BOUNCE_RATE = 0.02;
