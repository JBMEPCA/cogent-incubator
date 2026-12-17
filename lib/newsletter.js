/**
 * Smart SME Weekly — build and send.
 *
 * Split of responsibilities:
 *   - the Newsletter Manager agent CHOOSES the ten articles and the running order
 *   - deterministic code does everything else, because a model picking stories is
 *     useful and a model assembling HTML is a liability
 *
 * Nothing here writes copy. Headlines and standfirsts come straight from
 * WordPress, so the newsletter can never disagree with the article it links to.
 */

import crypto from "node:crypto";
import { runAgent } from "./agents/runtime";
import { wordmarkFor, mastheadDisplayWidth } from "./brand/wordmarks";
// newsletterStatus() calls forSite() and this import was missing, so the Engine
// Room's newsletter panel threw a ReferenceError rather than rendering.
import { forSite } from "./prisma";
import { isPaused } from "./automations";
import { withoutRepeats } from "./same-story";
import { NEWSLETTERS, getPicks, usablePicks, fillAround, upcomingSend, issueBeingSent } from "./newsletter-picks";
import { markCarried, newsletterBanner } from "./newsletter-ads";
import { titleBrief, userAgent } from "./voice";
import {
  renderShell,
  renderSections,
  spliceSections,
  campaignId,
  SECTION_KEYS,
  strip,
  decode,
} from "./newsletter-template";

// The audience is per title and arrives as the `mailchimp` credential. There is
// deliberately no default: one hardcoded list id shared across a fleet is how a
// second magazine's issue goes out to the first magazine's subscribers.
// Template and logo are named per title so two magazines cannot share, or
// overwrite, one another's Mailchimp assets.

const STORY_COUNT = NEWSLETTERS.thursday.slots;
const MAX_PER_CATEGORY = 2;

// A send is refused outright above these. Both are share-of-emails-sent on the
// previous issue.
const MAX_BOUNCE_RATE = 0.02;
const MAX_COMPLAINT_RATE = 0.001;
// How many complaints have to sit behind that rate before it stops a send. A
// rate computed from a single click is not a rate. See lastIssueHealth.
const MIN_COMPLAINTS_TO_BLOCK = 3;

// The API key is fleet-wide (one Mailchimp account), the audience is not.
// The agent string this host accepts from a datacentre.
//
// On 20 August 2026 the weekly issue died on a 403 fetching its own candidate
// list, while lib/wordpress.js read 40 posts from the same site four minutes
// earlier. The difference was this header: "CogentBot/1.0" is waved through and
// the descriptive userAgent(site, ...) string is refused. Every outbound call in
// this file now uses the one that works, because the failure is invisible until
// a Thursday and the cost of it is a whole week.
const SITE_AGENT = "CogentBot/1.0";

export function isNewsletterConfigured(mailchimp) {
  return Boolean(process.env.MAILCHIMP_API_KEY && process.env.ANTHROPIC_API_KEY && mailchimp?.audienceId);
}

export function isNewsletterEnabled() {
  // Kill switch. Set NEWSLETTER_ENABLED=false to halt without touching code.
  return process.env.NEWSLETTER_ENABLED !== "false";
}

// ---- Mailchimp ----

// Named mailchimpCreds, not creds, because runNewsletter takes a { creds }
// parameter that shadows this for its whole body. On 20 August the weekly issue
// SENT to 2,021 people and then threw "a is not a function": the last line of
// the success path called creds().admin to build an edit link, and inside that
// function creds is the site credentials object, not this.
//
// The run was recorded as failed on an issue that had gone out, which is the
// dangerous kind of wrong - the obvious next move is to send it again.
//
// The dry run could never have caught it: ?dry=1 returns before this line, so
// the one broken statement is the one the rehearsal skips.
function mailchimpCreds() {
  const key = process.env.MAILCHIMP_API_KEY?.trim().replace(/^["']|["']$/g, "");
  if (!key) return null;
  const dc = key.split("-").pop();
  return {
    base: `https://${dc}.api.mailchimp.com/3.0`,
    admin: `https://${dc}.admin.mailchimp.com`,
    auth: "Basic " + Buffer.from(`anystring:${key}`).toString("base64"),
  };
}

export async function mc(path, init) {
  const c = mailchimpCreds();
  if (!c) throw new Error("MAILCHIMP_API_KEY is not set");
  const res = await fetch(`${c.base}${path}`, {
    ...init,
    headers: { Authorization: c.auth, "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  if (res.status === 204) return null;
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON error body */
  }
  if (!res.ok) {
    const fields = data?.errors?.map((e) => `${e.field}: ${e.message}`).join("; ");
    throw new Error(`Mailchimp ${res.status}: ${data?.detail ?? data?.title ?? text}${fields ? ` [${fields}]` : ""}`);
  }
  return data;
}

/**
 * The wordmark, hosted by Mailchimp so no client has to fetch it from us.
 * The account holds 10,000+ files and the endpoint pages OLDEST first, so this
 * must sort descending or it never sees anything uploaded this decade.
 */
// ---- lead pinning ----

// An editor's override of the agent's lead, for one issue only.
//
// The agent re-ranks from scratch every run, so "make X the lead" cannot be
// held in a conversation — the next run forgets it. This is where that decision
// lives between being made and being sent. It is CONSUMED by a real send, so a
// pin set for one Thursday cannot silently lead every issue after it.
const LEAD_PIN_KEY = "newsletter_lead_pin";

export async function getLeadPin(site) {
  const row = await forSite(site.id).engineSetting.findUnique({ where: { key: LEAD_PIN_KEY } });
  return row?.value ?? null;
}

export async function setLeadPin(site, articleId) {
  const db = forSite(site.id);
  if (!articleId) return db.engineSetting.deleteMany({ where: { key: LEAD_PIN_KEY } });
  return db.engineSetting.upsert({
    where: { key: LEAD_PIN_KEY },
    create: { key: LEAD_PIN_KEY, value: String(articleId) },
    update: { value: String(articleId) },
  });
}

/**
 * Move the pinned article to the front, keeping ten stories.
 *
 * If the agent already chose it, this is a reorder. If it did not, the pinned
 * article displaces the LAST story rather than the agent's lead-in-waiting,
 * which keeps the strongest nine the agent found.
 */
// The pin is a running order, not just a lead. "1295" pins the lead exactly as
// before; "1295,1310,1277" also pins the two editor's picks; a blank position
// ("1295,,1277") is left to the agent. Every position the editor did not name
// is filled from the agent's choice, in the agent's order.
//
// Added 16 September 2026, when JB reviewed the proofs and moved the picks
// round on all four titles. The agent re-ranks from scratch at send time, so a
// lead-only pin would have sent a different issue from the one he approved.
export const parsePins = (value) =>
  String(value ?? "")
    .split(",")
    .map((s) => s.trim())
    .slice(0, STORY_COUNT);

function applyLeadPin(stories, candidates, pinValue) {
  const ids = parsePins(pinValue);
  if (!ids.some(Boolean)) return { stories, pinned: false };
  const byId = new Map(candidates.map((c) => [String(c.id), c]));
  for (const s of stories) byId.set(String(s.id), s);

  // A pin for an article that cannot be found is ignored, not fatal: a missing
  // override should cost the running order, never the issue.
  const missing = ids.filter((id) => id && !byId.has(id));
  const pinnedIds = new Set(ids.filter((id) => id && byId.has(id)));
  const fill = stories.filter((s) => !pinnedIds.has(String(s.id)));

  const out = [];
  for (let i = 0; i < STORY_COUNT; i++) {
    const id = ids[i];
    const next = id && byId.has(id) ? byId.get(id) : fill.shift();
    if (next) out.push(next);
  }
  return {
    stories: out,
    pinned: Boolean(ids[0] && byId.has(ids[0])),
    pinnedCount: pinnedIds.size,
    missing: missing.length ? missing.join(",") : undefined,
  };
}

/**
 * The wordmark's URL if it has already been uploaded, without uploading one.
 *
 * Paginated, because "the newest 50 files" is not the same question as "does
 * this file exist". The Mailchimp account is shared with every other CIM title
 * and holds ten thousand images, so a weekly wordmark is pushed off the first
 * page within days — and the caller then uploaded another copy. The account had
 * smart-sme-wordmark.png through smart-sme-wordmark.04.png, one per issue,
 * because Mailchimp silently renames a duplicate rather than rejecting it.
 *
 * The file name carries a hash of the image. With a fixed name, a title whose
 * logo changed kept finding its OLD file and never uploaded the new one, so a
 * redesign could never reach the newsletter (September 2026 mastheads).
 */
function logoName(site, pngBase64) {
  const hash = crypto.createHash("sha1").update(String(pngBase64 || "")).digest("hex").slice(0, 10);
  return `${site?.slug || "title"}-wordmark-${hash}.png`;
}

async function findLogo(LOGO_NAME) {
  const PAGE = 1000;
  for (let offset = 0; offset < 20000; offset += PAGE) {
    const list = await mc(
      `/file-manager/files?count=${PAGE}&offset=${offset}&fields=files.name,files.full_size_url`
    );
    const files = list.files ?? [];
    const hit = files.find((f) => f.name === LOGO_NAME);
    if (hit) return hit.full_size_url;
    if (files.length < PAGE) break; // last page
  }
  return null;
}

export async function ensureLogo(site, pngBase64) {
  // No mark means no masthead, never another title's.
  if (!pngBase64) return "";
  const LOGO_NAME = logoName(site, pngBase64);
  const hit = await findLogo(LOGO_NAME);
  if (hit) return hit;
  const up = await mc("/file-manager/files", {
    method: "POST",
    body: JSON.stringify({ name: LOGO_NAME, file_data: pngBase64 }),
  });
  return up.full_size_url;
}

/**
 * The shell, stored once and reused. Story slots ship EMPTY: each campaign
 * supplies its own, so editing the chrome never rewrites a past issue.
 */
async function ensureTemplate(site, html) {
  const TEMPLATE_NAME = `${site?.name || "Title"} Weekly`;
  const existing = await mc("/templates?type=user&count=1000&fields=templates.id,templates.name");
  const hit = existing.templates?.find((t) => t.name === TEMPLATE_NAME);
  if (hit) {
    await mc(`/templates/${hit.id}`, {
      method: "PATCH",
      body: JSON.stringify({ name: TEMPLATE_NAME, html }),
    });
    return hit.id;
  }
  const created = await mc("/templates", {
    method: "POST",
    body: JSON.stringify({ name: TEMPLATE_NAME, html }),
  });
  return created.id;
}

/**
 * How the previous issue actually landed. A send is refused if it went badly,
 * so a deliverability problem stops the series instead of compounding weekly.
 */
// The shortest gap allowed between two issues to one audience.
//
// There was no guard at all. Every check in runNewsletter is about whether a
// send CAN happen - config, sending domain, the previous issue's bounce rate -
// and none about whether one already had. On 20 August the issue sent to 2,021
// people and then threw on a later line, so the agent showed BLOCKED with a
// "Wake Newsletter Manager now" button next to it. Pressing that would have
// sent the same issue to the same 2,021 people a second time.
//
// 72 hours rather than 6 days, so a deliberate mid-week send is still possible
// and only an accidental repeat is caught. force:true overrides it outright.
const MIN_GAP_HOURS = 72;

/**
 * The account's recent campaign reports, fetched once per run.
 *
 * This list is the same for every title — it is the whole ACCOUNT's history,
 * filtered by list_id at each call site — and it costs about twenty seconds to
 * pull. The weekly job asked for it twice per title, so a fleet run spent most
 * of its wall clock re-downloading identical data: three titles took 202s of a
 * 300s ceiling, and five titles would not have finished at all. A run that
 * exceeds maxDuration does not fail loudly; the titles it never reached simply
 * get no issue that week.
 *
 * Invalidated immediately after any send, so the repeat-send guard below can
 * never read a cache that predates the issue it is checking for.
 */
const REPORTS_TTL_MS = 5 * 60 * 1000;
let reportsCache = null;

// The shared cache was serving reports from 24 September on 5 October.
//
// unstable_cache is stale-while-revalidate: past its TTL it hands back the old
// value and refreshes in the background. On Vercel the function is frozen the
// moment it responds, so that background refresh never finished, and the entry
// never moved again. Eleven days of a send gate reading eleven-day-old numbers,
// which is worse than no gate at all because it reports a clean answer: on
// 5 October it passed Dental and Farming, both of which had breached the bounce
// ceiling on their last TWO issues and should have been stopped.
//
// So the shared cache is gone. The five-minute in-memory copy stays, because
// several callers ask for this inside one request, and the API call it guards is
// now a fraction of what it was: only the fields anything actually reads, rather
// than 200 full report objects. Freshness is the whole job of this call.
const REPORT_FIELDS = [
  "reports.id",
  "reports.list_id",
  "reports.campaign_title",
  "reports.subject_line",
  "reports.send_time",
  "reports.emails_sent",
  "reports.abuse_reports",
  "reports.unsubscribed",
  "reports.bounces",
  "reports.opens",
  "reports.clicks",
].join(",");

async function recentReports() {
  if (reportsCache && Date.now() - reportsCache.at < REPORTS_TTL_MS) return reportsCache.reports;
  const d = await mc(
    `/reports?count=200&type=regular&sort_field=send_time&sort_dir=DESC&fields=${encodeURIComponent(REPORT_FIELDS)}`
  );
  const reports = d.reports ?? [];
  reportsCache = { at: Date.now(), reports };
  return reports;
}

function invalidateReportsCache() {
  reportsCache = null;
}

// The Monday briefing and the Thursday weekly are two products on one list,
// told apart by campaign title. Each guard only counts its own kind: a Monday
// 14:00 send is 67 hours before Thursday 09:05, inside the 72-hour window, so
// a shared guard would have cancelled every Thursday issue.
export const BRIEFING_TITLE_MARK = "Monday Briefing";
// The contract list (lib/contract-leads-email.js) is a third kind, sent on a
// Tuesday to the few who asked for it. It must be invisible to both guards, or
// Tuesday's list would cancel Thursday's issue, and to the health check, where
// one bad address among forty readers would read as a 2.5% bounce rate.
export const LEADS_TITLE_MARK = "Contract List";
export const isLeadsTitle = (t) => String(t || "").includes(LEADS_TITLE_MARK);
const isBriefingTitle = (t) => String(t || "").includes(BRIEFING_TITLE_MARK);

/** When this audience last received an issue of this kind, or null. */
export async function lastIssueSentAt(audienceId, { kind = "weekly" } = {}) {
  const mine = (title) => !isLeadsTitle(title) && (kind === "briefing" ? isBriefingTitle(title) : !isBriefingTitle(title));
  // /reports only lists campaigns that have FINISHED sending, and it is cached
  // on top of that. A campaign still going out is invisible to it.
  //
  // On 27 August 2026 that sent The Fleet Magazine's first ever issue twice, to
  // the same 1,000 people, two minutes apart: the scheduled run was mid-send, a
  // second run asked this guard whether anything had gone recently, and reports
  // truthfully said no. The audience is the thing being protected, so the
  // question has to be "is one in flight OR just gone", not "has one landed".
  //
  // /campaigns shows a campaign the moment it is created, whatever its status,
  // and is read uncached for exactly that reason.
  const [reports, live] = await Promise.all([
    recentReports(),
    mc(`/campaigns?list_id=${audienceId}&count=5&sort_field=create_time&sort_dir=DESC`).catch(() => null),
  ]);

  const times = [];
  const finished = reports.find((x) => x.list_id === audienceId && x.send_time && mine(x.campaign_title));
  if (finished) times.push(new Date(finished.send_time).getTime());

  // save and schedule count too: a draft this engine created moments ago is
  // about to become a send, and a second run must not start another.
  const IN_FLIGHT = ["save", "schedule", "scheduled", "sending", "sent"];
  for (const c of live?.campaigns ?? []) {
    if (!IN_FLIGHT.includes(c.status)) continue;
    if (!mine(c.settings?.title)) continue;
    const when = c.send_time || c.create_time;
    if (when) times.push(new Date(when).getTime());
  }

  return times.length ? new Date(Math.max(...times)) : null;
}

// An editor's override of the send gate, for one window only.
//
// The gate stops a title whose last two issues both bounced over the ceiling,
// and that is usually right. It is not always right: a title that took a
// thousand fresh addresses and burned the dead ones off on first contact is
// mailing a list Mailchimp has already cleaned, and the figures that blocked it
// describe a list that no longer exists. JB, 5 October 2026, on Dental and
// Farming: send them anyway.
//
// So the decision is recorded against the title with an expiry rather than
// taken out of the code. While it is live the gate warns instead of blocking,
// and every run says so in its summary, which is the difference between an
// override and a hole. It expires by itself; nothing has to remember to put the
// gate back.
export const HEALTH_OVERRIDE_KEY = "health_override";

/** The expiry if this title is currently cleared to send through a block. */
export async function healthOverride(site) {
  if (!site?.id) return null;
  const row = await forSite(site.id).engineSetting.findUnique({ where: { key: HEALTH_OVERRIDE_KEY } });
  if (!row?.value) return null;
  const until = new Date(row.value);
  if (Number.isNaN(until.getTime()) || until.getTime() <= Date.now()) return null;
  return until;
}

/** Clear it, or set it to expire at `until`. */
export async function setHealthOverride(site, until) {
  const db = forSite(site.id);
  if (!until) return db.engineSetting.deleteMany({ where: { key: HEALTH_OVERRIDE_KEY } });
  const value = new Date(until).toISOString();
  return db.engineSetting.upsert({
    where: { key: HEALTH_OVERRIDE_KEY },
    create: { key: HEALTH_OVERRIDE_KEY, value },
    update: { value },
  });
}

export async function lastIssueHealth(audienceId) {
  // /reports ignores list_id: passing it returns the newest campaign on the
  // ACCOUNT, which on a shared account is whichever magazine sent last. That had
  // Smart SME refusing to send because a LuxBMA e-shot bounced. Filter here.
  //
  // 200 rather than 50 because the account is busy: the other magazines sent 50
  // campaigns in roughly three weeks, so at 50 a fortnight's gap would push our
  // last issue out of the window and this would report "first send" and skip
  // the deliverability check entirely.
  const reports = await recentReports();
  const mine = reports.filter((x) => x.list_id === audienceId && x.emails_sent && !isLeadsTitle(x.campaign_title));
  const r = mine[0];
  if (!r) return { ok: true, first: true };

  const hard = r.bounces?.hard_bounces ?? 0;
  const soft = r.bounces?.soft_bounces ?? 0;
  const complaints = r.abuse_reports ?? 0;
  // HARD bounces only, JB's decision on 18 September 2026. A soft bounce is a
  // full inbox or a server that was briefly down: the address is real and
  // Mailchimp retries it. Counting those put Fleet (2.84%) and Airport (2.34%)
  // over the line after the lists doubled, and stopped both titles. A hard
  // bounce is an address that does not exist, which is what hurts the sender's
  // reputation, so the 2% ceiling now applies to that alone.
  const bounceRate = hard / r.emails_sent;
  const complaintRate = complaints / r.emails_sent;

  // A dirty list cleans ITSELF in one send, so one bad issue must not lock a
  // title out for ever. Mailchimp moves every hard bounce to "cleaned" as the
  // issue goes out, and a cleaned address is never mailed again: the addresses
  // that caused the rate are gone before the next issue is built. Barbering's
  // first send on 21 September 2026 hard-bounced 66 of 1,000 freshly imported
  // addresses, all 66 were cleaned that day, and on the old rule the title
  // could never send again - the only report it had would fail the gate every
  // Thursday for ever, with nothing a human could do about it.
  //
  // So a single issue over the ceiling is a WARNING, and two consecutive issues
  // over it are a block. Twice means the addresses that fail are not being
  // burned off, which is a list that keeps making bad addresses rather than one
  // dirty import, and that is the thing worth stopping for.
  //
  // Complaints are not softened. Nothing removes a complainer automatically and
  // one issue of it is enough to hurt the sending domain.
  const prev = mine[1];
  const prevBounceRate = prev?.emails_sent ? (prev.bounces?.hard_bounces ?? 0) / prev.emails_sent : 0;
  const repeatedBounce = bounceRate > MAX_BOUNCE_RATE && prevBounceRate > MAX_BOUNCE_RATE;

  const reasons = [];
  if (repeatedBounce)
    reasons.push(
      `bounce rate ${(bounceRate * 100).toFixed(2)}% after ${(prevBounceRate * 100).toFixed(2)}% on the issue before it`
    );
  // Complaints are still not softened the way bounces are, but the rate needs
  // enough behind it to mean anything. One reader hitting "report spam" instead
  // of unsubscribe is 0.108% of a 927-send issue and 0.014% of Smart SME's
  // 6,951, so on the rate alone the SMALLEST title is the one locked out, for
  // the single click that does the least harm. Barbering was blocked exactly
  // that way on 24 September 2026: one complaint, zero hard bounces, 34.3%
  // opens, and no issue it could ever send that would clear the gate.
  //
  // Under the floor it is a warning and the issue goes. Over it the rate blocks
  // as before, because several complaints on one issue is a pattern rather than
  // one annoyed reader.
  const overComplaintRate = complaintRate > MAX_COMPLAINT_RATE;
  if (overComplaintRate && complaints >= MIN_COMPLAINTS_TO_BLOCK)
    reasons.push(`complaint rate ${(complaintRate * 100).toFixed(3)}% across ${complaints} complaints`);

  const warnings = [];
  if (overComplaintRate && complaints < MIN_COMPLAINTS_TO_BLOCK)
    warnings.push(
      `last issue drew ${complaints} complaint${complaints === 1 ? "" : "s"} on ${r.emails_sent} sends (${(complaintRate * 100).toFixed(3)}%), over the ceiling but under the ${MIN_COMPLAINTS_TO_BLOCK}-complaint floor; sending`
    );
  if (bounceRate > MAX_BOUNCE_RATE && !repeatedBounce)
    warnings.push(
      `last issue hard-bounced ${(bounceRate * 100).toFixed(2)}%, those addresses are cleaned off the list; sending, and it blocks if it happens again`
    );

  return {
    ok: reasons.length === 0,
    reasons,
    warnings,
    campaign: r.campaign_title,
    emailsSent: r.emails_sent,
    bounceRate,
    complaintRate,
    opens: r.opens?.open_rate,
  };
}

/**
 * Everything the Engine Room needs to show about the newsletter, in one call.
 * Read live rather than cached: this is a single-user app and the numbers are
 * only ever looked at when the page is open.
 */
export async function newsletterStatus(siteId, mailchimp) {
  const db = forSite(siteId);
  if (!isNewsletterConfigured(mailchimp)) return { configured: false };
  const audienceId = mailchimp.audienceId;


  const [list, reports] = await Promise.all([
    mc(`/lists/${audienceId}?fields=name,stats.member_count,marketing_permissions,double_optin`),
    // /reports IGNORES list_id. Passing it here looked like a filter and was
    // not one, so count=1 returned the newest campaign on the whole ACCOUNT and
    // the Engine Room showed another magazine's e-shot as the last Smart SME
    // issue: "Bar Magazine India, 32,777 sent" against an 875-member list.
    // lastIssueHealth() and issueHistory() both fetch a batch and filter in JS
    // for exactly this reason; this was the one call that trusted the param.
    recentReports(),
  ]);

  const r = reports.find((x) => x.list_id === audienceId && !isLeadsTitle(x.campaign_title));
  return {
    configured: true,
    enabled: isNewsletterEnabled(),
    audience: list.name,
    members: list.stats?.member_count ?? 0,
    // Both of these silently swallow recipients on an imported list, so the
    // Engine Room says so rather than leaving it to be discovered on a Thursday.
    gdprPermissions: list.marketing_permissions === true,
    doubleOptIn: list.double_optin === true,
    last: r
      ? {
          subject: r.subject_line,
          sentAt: r.send_time,
          sent: r.emails_sent,
          openRate: r.opens?.open_rate ?? null,
          clickRate: r.clicks?.click_rate ?? null,
          bounces: (r.bounces?.hard_bounces ?? 0) + (r.bounces?.soft_bounces ?? 0),
          complaints: r.abuse_reports ?? 0,
        }
      : null,
  };
}

/**
 * Is the From domain actually fit to send from?
 *
 * Mailchimp will happily send from a domain that is merely verified, but
 * without DKIM the mail is far likelier to be filtered, and the first issue to
 * a cold list is the worst possible moment to find that out. So this insists on
 * authenticated, not just verified.
 */
export async function sendingDomainReady(fromEmail) {
  const domain = (fromEmail.split("@")[1] ?? "").toLowerCase();
  // count=200, because this endpoint returns TEN by default and says nothing
  // about the rest. The account's domains are listed alphabetically, so adding
  // news.airportbusinessmagazine.com, news.barberingbusiness.com and
  // news.golfresortmagazine.com pushed news.smartsme.co.uk to twelfth — and a
  // send that had worked every Thursday for months began reporting the domain
  // as "not registered with Mailchimp". The title that breaks is not the one
  // being added, and nothing about it changed.
  //
  // A subdomain is covered by its authenticated parent. The 17 Nov 2026 titles
  // send from news@news.<domain>, like the rest of the fleet, but Mailchimp
  // verified and authenticated them at the ROOT (playbook §13): their DKIM
  // records sit at both k2._domainkey.<domain> and k2._domainkey.news.<domain>.
  // An exact-match check reported all five as "not registered" and every send
  // skipped. The exact domain still wins when it is registered itself.
  const d = await mc("/verified-domains?count=200");
  const all = d.domains ?? [];
  const hit =
    all.find((x) => x.domain.toLowerCase() === domain) ||
    all.find((x) => domain.endsWith(`.${x.domain.toLowerCase()}`) && x.verified && x.authenticated);
  if (!hit) return { ok: false, why: `${domain} is not registered with Mailchimp` };
  if (!hit.verified) return { ok: false, why: `${domain} is not verified` };
  if (!hit.authenticated) return { ok: false, why: `${domain} is verified but DKIM is not authenticated yet` };
  return { ok: true, domain };
}

// ---- candidates ----

/** Everything published, newest first, with the fields the email needs. */
export async function fetchCandidates(wp, limit = 40, site = null, include = null, slugs = null) {
  const base = String(wp?.url || "").replace(/\/$/, "");
  if (!base) throw new Error("No WordPress credential for this title, so there are no articles to build an issue from.");
  // `include` fetches named posts, for a pinned story that has aged out of the
  // newest-forty window between the proof and the send. `slugs` does the same
  // by URL slug, for the Monday briefing's most-read list from GA4.
  const only = include?.length
    ? `&include=${include.map((id) => encodeURIComponent(id)).join(",")}`
    : slugs?.length
      ? `&slug=${slugs.map((s) => encodeURIComponent(s)).join(",")}`
      : "";
  const url = `${base}/wp-json/wp/v2/posts?per_page=${limit}${only}&_embed=wp:featuredmedia,wp:term&orderby=date&order=desc`;
  // This host rejects server fetches with no user agent. `site` is threaded in
  // rather than read from a module scope it never had: userAgent(site) was an
  // outright ReferenceError here, so the weekly issue died fetching its own
  // candidates — the first step of the job.
  // AUTHENTICATED, and retried. This was the only WordPress read in the app
  // that went out without credentials, and on 20 August 2026 it cost a weekly
  // issue: the host returned 403 and the newsletter died on the first step of
  // its job, with 2,021 subscribers expecting it.
  //
  // The host blocks datacentre traffic that cannot identify itself. Every other
  // read here carries the application password and is waved through, which is
  // why publishing to the same site worked all that morning while this failed.
  // A user agent alone is not identification.
  //
  // The content-type check matters as much as the status: sg-security answers a
  // challenge with 200 and an HTML captcha page, which JSON.parse then rejects
  // with something that reads nothing like a blocked request.
  const auth = Buffer.from(`${wp.username}:${wp.appPassword}`).toString("base64");
  let posts = null;
  let lastStatus = 0;
  let lastBody = "";
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await fetch(url, {
      headers: {
        authorization: `Basic ${auth}`,
        // Deliberately the SAME agent string as lib/wordpress.js fetchPosts,
        // which read 40 live posts from this host four minutes before this call
        // was refused. Two requests to one site from one datacentre, one waved
        // through and one 403d, differing in the agent and the _embed - so both
        // were aligned rather than guessed at one at a time.
        "user-agent": SITE_AGENT,
      },
    });
    lastStatus = res.status;
    const ct = res.headers.get("content-type") || "";
    if (res.ok && ct.includes("json")) {
      posts = await res.json();
      break;
    }
    lastBody = (await res.text()).replace(/<[^>]+>/g, " ").replace(/s+/g, " ").trim().slice(0, 180);
    if (attempt < 3) await new Promise((r) => setTimeout(r, attempt * 1500));
  }
  // The body, not just the status. A bare "WordPress returned 403" says nothing
  // about whether it was the host, a WAF rule or WordPress itself, and that
  // guess cost a second deploy cycle on the morning an issue was already missed.
  if (!posts) throw new Error(`WordPress returned ${lastStatus} for the candidate list: ${lastBody || "(empty body)"}`);

  return posts
    .map((p) => {
      const media = p._embedded?.["wp:featuredmedia"]?.[0];
      const sizes = media?.media_details?.sizes ?? {};
      return {
        id: p.id,
        // strip, not decode. Interview titles carry a franchise eyebrow span
        // ("<span class="franchise-eyebrow">SME Leaders:</span> ..."), and the
        // title goes straight into the Mailchimp subject line and preview text.
        // decode only unescapes entities, so the subject would have gone out as
        // raw markup. The body was safe because the template strips it again.
        title: strip(p.title?.rendered ?? ""),
        link: p.link,
        date: p.date,
        excerpt: strip(p.excerpt?.rendered ?? ""),
        category: decode(p._embedded?.["wp:term"]?.[0]?.[0]?.name ?? "News"),
        tags: (p._embedded?.["wp:term"]?.[1] ?? []).map((t) => t.slug),
        imageLead: sizes.large?.source_url ?? sizes.full?.source_url ?? media?.source_url ?? "",
        imageThumb: sizes.medium?.source_url ?? sizes.large?.source_url ?? media?.source_url ?? "",
        imageSquare: sizes.thumbnail?.source_url ?? sizes.medium?.source_url ?? media?.source_url ?? "",
      };
    })
    .filter((p) => p.imageLead && p.imageThumb); // every slot needs a picture
}

/**
 * Deterministic fallback and safety net: round-robin the categories in order of
 * how recently each was published to, at most MAX_PER_CATEGORY from any one.
 */
export function selectStories(posts, count = STORY_COUNT, maxPerCat = MAX_PER_CATEGORY) {
  const byCat = new Map();
  for (const p of posts) {
    if (!byCat.has(p.category)) byCat.set(p.category, []);
    byCat.get(p.category).push(p);
  }
  const cats = [...byCat.keys()].sort(
    (a, b) => new Date(byCat.get(b)[0].date) - new Date(byCat.get(a)[0].date)
  );
  const picked = [];
  for (let round = 0; round < maxPerCat && picked.length < count; round++) {
    for (const c of cats) {
      if (picked.length >= count) break;
      const next = byCat.get(c)[round];
      if (next) picked.push(next);
    }
  }
  for (const p of posts) {
    if (picked.length >= count) break;
    if (!picked.includes(p)) picked.push(p);
  }
  // Drop repeats of a story already in the list, then top back up from what is
  // left rather than send a short issue: a thin newsletter is worse than one
  // carrying an echo.
  const deduped = withoutRepeats(picked);
  if (deduped.length < count) {
    for (const p of posts) {
      if (deduped.length >= count) break;
      if (!deduped.includes(p)) deduped.push(p);
    }
  }
  return deduped.slice(0, count);
}

function spreadIsAcceptable(stories) {
  const counts = {};
  for (const s of stories) counts[s.category] = (counts[s.category] ?? 0) + 1;
  return Object.values(counts).every((n) => n <= MAX_PER_CATEGORY);
}

// ---- the agent ----

const SYSTEM = (site) => `${titleBrief(site)}

You are the Newsletter Manager.

Each week you choose which ten articles go into the weekly email and in what order.

How to choose:
- Slot 1 is the lead and gets a large image. Pick the article most likely to make one of the busy readers named above stop and read: something with a deadline, a cost, a legal obligation or a decision they have to make. Prefer consequence over novelty.
- Slots 2 to 10 are a mixed run. Vary the subject matter so consecutive slots are not on the same theme.
- Never take more than two articles from any one category.
- Favour articles a reader can act on this week over general explainers.
- Ignore how recent something is except as a tie breaker. A strong evergreen guide beats a weak news item.

Reply with ONLY a JSON object, no prose and no code fence:
{"order":[id,id,id,id,id,id,id,id,id,id],"leadReason":"one short sentence"}
using the numeric ids given to you, exactly ten, no repeats.`;

/**
 * Runs the Newsletter Manager. Returns the ten chosen stories in running order.
 * A malformed or non-compliant answer falls back to the deterministic spread
 * rather than failing the week.
 */
async function chooseIssue(site, think, progress, candidates) {
  const menu = candidates
    .map((c) => `${c.id} | ${c.category} | ${c.title} | ${c.excerpt.slice(0, 120)}`)
    .join("\n");

  await progress(`choosing 10 from ${candidates.length} articles`);

  const raw = await think({
    system: SYSTEM(site),
    user: `Articles available (id | category | headline | standfirst):\n\n${menu}\n\nChoose ten and order them.`,
    // Thinking and output share this budget, and the output itself is tiny —
    // ten ids and a sentence. 1500 was enough until it wasn't: Golf's run on
    // 25 Aug 2026 spent the lot reasoning about a 23-article shortlist and
    // returned truncated JSON, which fails the whole issue rather than
    // degrading. The headroom costs nothing on a run that does not use it.
    maxTokens: 6000,
    // Ranking a menu of forty headlines is not a job for the expensive model.
    // Measured on the real list: sonnet 7.5s, opus 11.1s, and sonnet gave the
    // better justification for its lead.
    model: "claude-sonnet-5",
  });

  try {
    const json = JSON.parse(raw.replace(/^```(?:json)?|```$/gm, "").trim());
    const byId = new Map(candidates.map((c) => [c.id, c]));
    const picked = (json.order ?? []).map((id) => byId.get(id)).filter(Boolean);
    const byIdOnce = [...new Map(picked.map((p) => [p.id, p])).values()];
    // Deduping by id was not enough: two different write-ups of one story are
    // two ids, and both pass. 7 December, Smart SME.
    const unique = withoutRepeats(byIdOnce);

    if (unique.length === STORY_COUNT && spreadIsAcceptable(unique)) {
      return { stories: unique, leadReason: json.leadReason ?? "", source: "agent" };
    }
    return {
      stories: selectStories(candidates),
      leadReason: "",
      source: `fallback (agent returned ${unique.length} stories, spread ${spreadIsAcceptable(unique) ? "ok" : "breached"})`,
    };
  } catch {
    return { stories: selectStories(candidates), leadReason: "", source: "fallback (unparseable reply)" };
  }
}

// ---- preflight ----

/**
 * Has this article's page been taken down? Only a definite 404 or 410 counts:
 * a refusal or a timeout says nothing about the article, and checkLinks below
 * still has the final say on those.
 */
export async function isGone(story) {
  try {
    const r = await fetch(story.link, { headers: { "user-agent": SITE_AGENT } });
    return r.status === 404 || r.status === 410;
  } catch {
    return false;
  }
}

/** Every link must resolve before ten thousand people get sent it. */
async function checkLinks(stories, site = null) {
  const dead = [];
  await Promise.all(
    stories.map(async (s) => {
      try {
        // HEAD first, then GET. A HEAD is cheap and enough to prove a page is
        // there, but some WAF rules refuse the method outright, and a link
        // wrongly called dead blocks the whole issue: every one of the ten
        // stories was reported dead on 20 August by a check that was being
        // refused rather than answered.
        let r = await fetch(s.link, { method: "HEAD", headers: { "user-agent": SITE_AGENT } });
        if (!r.ok) r = await fetch(s.link, { headers: { "user-agent": SITE_AGENT } });
        if (!r.ok) dead.push(`${s.link} -> ${r.status}`);
      } catch (e) {
        dead.push(`${s.link} -> ${e.message}`);
      }
    })
  );
  return dead;
}

function validateSections(sections) {
  const problems = [];
  for (const key of SECTION_KEYS) {
    const html = sections[key];
    if (!html || html.trim().length < 50) problems.push(`${key} is empty`);
    if (/undefined|null|\[object/.test(html ?? "")) problems.push(`${key} contains a broken value`);
    if (/src=""/.test(html ?? "")) problems.push(`${key} has an image with no source`);
    // The tagging rule, enforced rather than documented. Anyone adding a link to
    // a slot later gets a refused send instead of a month of traffic quietly
    // landing in Direct where it cannot be told apart from bookmarks.
    for (const href of untaggedLinks(html ?? "")) {
      problems.push(`${key} has an untagged link: ${href}`);
    }
  }
  return problems;
}

/** Outbound http(s) links in a fragment that are missing utm_source. */
function untaggedLinks(html) {
  const found = [];
  for (const m of html.matchAll(/href="(https?:[^"]+)"/gi)) {
    // Rendered HTML, so & is escaped; unescape before looking for the parameter.
    if (!/[?&]utm_source=/.test(m[1].replace(/&amp;/g, "&"))) found.push(m[1]);
  }
  return found;
}

// ---- orchestration ----

export function issueDate(now) {
  return now.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
}

/**
 * Build and send this week's issue. Fails CLOSED: any problem aborts before a
 * campaign is created, so a bad week is a missing email rather than a broken one.
 */
export async function runNewsletter(
  site,
  { creds, dryRun = false, logoBase64 = null, force = false, testEmails = null } = {}
) {
  const mailchimp = creds?.mailchimp;
  if (!site?.newsletterEnabled) return { skipped: "newsletter switched off for this title" };
  if (!isNewsletterEnabled()) return { skipped: "NEWSLETTER_ENABLED=false" };
  if (await isPaused("pause_newsletters")) return { skipped: "paused in App settings" };
  if (!isNewsletterConfigured(mailchimp)) {
    return { skipped: "needs MAILCHIMP_API_KEY, ANTHROPIC_API_KEY and this title's audience id" };
  }

  const from = mailchimp.fromEmail;
  if (!from) return { skipped: "no from address on this title's Mailchimp credential" };
  const domain = await sendingDomainReady(from);
  if (!domain.ok) return { skipped: `cannot send as ${from}: ${domain.why}` };

  const health = await lastIssueHealth(mailchimp.audienceId);
  const override = health.ok ? null : await healthOverride(site);
  if (!health.ok && !override) {
    return { skipped: `previous issue unhealthy: ${health.reasons.join(", ")}`, health };
  }
  if (override)
    console.warn(
      `newsletter ${site.slug}: sending through a block on an editor override until ${override.toISOString()} (${health.reasons.join(", ")})`
    );
  // A warning sends, but it must not send silently: this is what a title looks
  // like one bad issue before it stops.
  for (const w of health.warnings || []) console.warn(`newsletter ${site.slug}: ${w}`);

  const audienceId = mailchimp.audienceId;
  // Refuse a repeat before anything is built or spent.
  if (!force) {
    const sentAt = await lastIssueSentAt(audienceId);
    const hours = sentAt ? (Date.now() - sentAt.getTime()) / 36e5 : Infinity;
    if (hours < MIN_GAP_HOURS) {
      return {
        skipped: `an issue already went to this audience ${Math.round(hours)} hours ago; refusing to send again inside ${MIN_GAP_HOURS}h`,
        lastSentAt: sentAt,
      };
    }
  }

  return runAgent(site, "newsletter", "weekly_issue", `Build and send the ${site.name} weekly issue`, async ({ think, progress, say }) => {
    let candidates = await fetchCandidates(creds?.wordpress, 40, site);
    if (candidates.length < STORY_COUNT) {
      throw new Error(`only ${candidates.length} articles with images available, need ${STORY_COUNT}`);
    }

    // Stories the team ticked on /newsletters for this issue. With none, every
    // line below behaves exactly as it did before ticks existed.
    const rehearsal = dryRun || Boolean(testEmails?.length);
    const ticks = await getPicks(site.id, "thursday", rehearsal ? upcomingSend("thursday") : issueBeingSent("thursday"));
    let picked = [];
    if (ticks.length) {
      const older = ticks.filter((id) => !candidates.some((c) => String(c.id) === id));
      const extra = older.length ? await fetchCandidates(creds?.wordpress, older.length, site, older).catch(() => []) : [];
      const usable = await usablePicks(ticks, [...candidates, ...extra], isGone);
      picked = usable.picked;
      await progress(`${picked.length} stories ticked by the team`);
      if (usable.dropped.length)
        await progress(`ticked ${usable.dropped.join(", ")} no longer available, filling automatically`);
      // Not back in through the agent either: a page that is gone is gone.
      candidates = candidates.filter((c) => !usable.dropped.includes(String(c.id)));
    }

    // Nothing left to choose once every slot is ticked, so the agent is not asked.
    const chosen =
      picked.length >= STORY_COUNT
        ? { stories: [], leadReason: "", source: "the team" }
        : await chooseIssue(site, think, progress, candidates);
    let { stories } = chosen;
    let { leadReason, source } = chosen;
    if (picked.length) {
      stories = fillAround(picked, stories, candidates, STORY_COUNT, MAX_PER_CATEGORY);
      leadReason = "ticked by the team";
      if (picked.length < STORY_COUNT) source = `the team (${picked.length}) and ${source}`;
    }

    const pinValue = await getLeadPin(site);
    // Pinned posts outside the newest forty are fetched by id, so a running
    // order approved on Wednesday still sends on Thursday after three more
    // articles have gone live. The agent's menu is left exactly as it was.
    let pool = candidates;
    // Ticks are the newer instruction and win over a pin outright.
    const pinInUse = picked.length ? null : pinValue;
    const outside = parsePins(pinInUse).filter((id) => id && !candidates.some((c) => String(c.id) === id));
    if (outside.length) {
      const extra = await fetchCandidates(creds?.wordpress, outside.length, site, outside).catch(() => []);
      pool = [...candidates, ...extra];
    }
    const pin = applyLeadPin(stories, pool, pinInUse);
    stories = pin.stories;
    if (pin.pinned) await progress(`lead pinned by editor: ${stories[0].title.slice(0, 60)}`);
    if (pin.pinnedCount > 1) await progress(`${pin.pinnedCount} positions pinned by the editor`);
    if (pin.missing) await progress(`pinned lead ${pin.missing} is no longer in the window, using the agent's`);

    await progress("checking every link resolves");
    const dead = await checkLinks(stories, site);
    if (dead.length) throw new Error(`dead links, refusing to send: ${dead.join("; ")}`);

    // One id for the whole issue, shared by the stories and the chrome, so a
    // week's traffic can be read as a single campaign in GA4. Named utm- to keep
    // it clear of the Mailchimp campaign object created further down.
    const now = new Date();
    const utmCampaign = campaignId(now);
    // Drawn width of this title's masthead, scaled by its shape.
    const logoWidth = mastheadDisplayWidth(wordmarkFor(site.slug));

    const sections = renderSections(stories, { campaign: utmCampaign, site });
    // A paid banner booked for this week sits at the top of the issue, above
    // "This week's top story" (lib/newsletter-ads.js; JB, 4 Nov 2026).
    // It goes through the same validation as the stories, so an untagged or
    // broken banner stops the send like anything else would.
    const siteBase = creds?.wordpress?.url ? String(creds.wordpress.url).replace(/\/$/, "") : null;
    const banner = await newsletterBanner(site, siteBase, { campaign: utmCampaign, now }).catch((e) => ({ skipped: String(e.message || e) }));
    if (banner?.html) {
      sections.lead = banner.html + sections.lead;
      await progress("carrying a booked newsletter banner above the lead");
    } else if (banner?.skipped) {
      await progress(`booked newsletter banner left out: ${banner.skipped}`);
    }
    const problems = validateSections(sections);
    if (problems.length) throw new Error(`render failed validation: ${problems.join("; ")}`);

    if (dryRun) {
      // The proof is the whole point of a dry run: a story list cannot show a
      // broken image, a headline that wraps badly, or a lead with no standfirst.
      // Nothing here writes to Mailchimp — the logo is looked up, never
      // uploaded, and no campaign or template is created.
      await progress("rendering the proof");
      // The wordmark is looked up, never uploaded. A title that has not sent
      // yet has no file in Mailchimp, and a proof must not be the thing that
      // creates one — so fall back to the public badge the outreach mail uses.
      const logoUrl =
        (logoBase64 && (await findLogo(logoName(site, logoBase64)))) ||
        (process.env.APP_URL
          ? new URL(`/api/brand/logo/${site.slug}?kind=masthead`, process.env.APP_URL).toString()
          : "");
      const proofHtml = spliceSections(
        renderShell({ site, issueDate: issueDate(now), logoUrl, logoWidth, campaign: utmCampaign }),
        sections
      );
      return {
        summary: `Dry run: ${stories.length} stories chosen by ${source}`,
        stories: stories.map((s) => ({ id: s.id, title: s.title, category: s.category })),
        leadReason: pin.pinned ? "lead pinned by the editor" : leadReason,
        ticked: picked.map((p) => p.id),
        leadPinned: pin.pinned,
        pinnedCount: pin.pinnedCount || 0,
        pinsMissing: pin.missing || null,
        subject: stories[0].title.slice(0, 145),
        previewText: stories[1]?.title.slice(0, 145) ?? "",
        fromName: `${site.authorName || "The editor"} | ${site.name}`,
        html: proofHtml,
      };
    }

    await progress("building the campaign in Mailchimp");
    const logoUrl = await ensureLogo(site, logoBase64);
    const templateId = await ensureTemplate(
      site,
      renderShell({ site, issueDate: issueDate(now), logoUrl, logoWidth, campaign: utmCampaign })
    );

    const lead = stories[0];
    const campaign = await mc("/campaigns", {
      method: "POST",
      body: JSON.stringify({
        type: "regular",
        recipients: { list_id: audienceId },
        settings: {
          subject_line: lead.title.slice(0, 145),
          preview_text: stories[1]?.title.slice(0, 145) ?? "",
          title: `${site.name} Weekly - ${issueDate(now)}`,
          from_name: `${site.authorName || "The editor"} | ${site.name}`,
          // Mailchimp has one address field: this is both the From and where
          // replies go. news@ forwards to jb@ so they land in Gmail.
          reply_to: from,
          auto_footer: false,
        },
      }),
    });

    await mc(`/campaigns/${campaign.id}/content`, {
      method: "PUT",
      body: JSON.stringify({ template: { id: templateId, sections } }),
    });

    // A proof to named humans, not to the audience.
    //
    // This is the only way to see what Mailchimp will actually send: the merge
    // tags in the footer resolve, the template renders through their pipeline,
    // and it arrives in a real client rather than a browser. The draft is
    // deleted afterwards so it cannot be mistaken for a scheduled issue, and
    // the lead pin is NOT consumed — nothing went to a subscriber, so the
    // editor's choice still has an issue to lead.
    if (testEmails?.length) {
      await progress(`sending a proof to ${testEmails.join(", ")}`);
      await mc(`/campaigns/${campaign.id}/actions/test`, {
        method: "POST",
        body: JSON.stringify({ test_emails: testEmails, send_type: "html" }),
      });
      await mc(`/campaigns/${campaign.id}`, { method: "DELETE" });
      return {
        summary: `Proof sent to ${testEmails.length} address(es): lead "${lead.title.slice(0, 60)}"`,
        proofSentTo: testEmails,
        stories: stories.map((s) => ({ id: s.id, title: s.title, category: s.category })),
        leadPinned: pin.pinned,
      };
    }

    await mc(`/campaigns/${campaign.id}/actions/send`, { method: "POST" });

    // Only once it has really gone: a proof or a failed send must leave the
    // banner booked for the next issue.
    if (banner?.deliverableId) await markCarried(banner.deliverableId, campaign.id).catch(() => {});

    // An issue just went out, so every cached answer about "when did this
    // audience last receive one" is now wrong. Clearing here is what makes the
    // cache safe: the repeat-send guard re-reads from Mailchimp rather than
    // from a snapshot taken before this send.
    invalidateReportsCache();

    // Consumed, not kept: an override is for one issue. Cleared only after the
    // send actually happened, so a failed run keeps the editor's choice for the
    // retry rather than quietly reverting to the agent's.
    // A pin that ticks overruled was for this issue too, so it goes as well.
    if (pin.pinned || pin.pinnedCount || (picked.length && pinValue)) await setLeadPin(site, null);

    await say(
      "director",
      `${site.name} Weekly sent`,
      `${stories.length} stories, lead "${lead.title}". Selection by ${source}.`
    );

    return {
      summary: `Sent: lead "${lead.title.slice(0, 60)}" (${source})`,
      campaignId: campaign.id,
      editUrl: `${mailchimpCreds().admin}/campaigns/edit?id=${campaign.web_id}`,
      stories: stories.map((s) => ({ id: s.id, title: s.title, category: s.category })),
      leadReason,
    };
  });
}
