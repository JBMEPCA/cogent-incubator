/**
 * Stories the team has ticked for one eNewsletter, chosen on /newsletters.
 *
 * Saved per title and per send DATE, in EngineSetting, so Monday's ticks can
 * never reach Thursday and last week's can never reach this week. Nothing has
 * to clear them afterwards: a date that has passed is simply never read again.
 *
 * The order is the running order. The first tick leads the issue, which also
 * makes it the subject line.
 */

import { forSite, fleetRead } from "./prisma";
import { isSameStory } from "./same-story";

// sendHour is UK wall clock and mirrors cloudflare/worker.js. Ticks close then.
export const NEWSLETTERS = {
  monday: { label: "Monday", slots: 4, weekday: 1, sendHour: 14 },
  thursday: { label: "Thursday", slots: 10, weekday: 4, sendHour: 9 },
};

/** Can this article run in the Monday briefing at all? Thursday takes anything with a picture. */
export const canRunMonday = (p) => p && p.imageLead && !(p.tags || []).includes("guest-perspective");

const keyFor = (kind, date) => `newsletter_picks:${kind}:${date}`;

// ---- which issue ----

function london(now) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/London",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value])
  );
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  return { date, hour: Number(parts.hour), weekday: new Date(`${date}T12:00:00Z`).getUTCDay() };
}

const addDays = (date, n) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

/** The next issue still open for ticking. Today's counts until its send hour. */
export function upcomingSend(kind, now = new Date()) {
  const { weekday, sendHour } = NEWSLETTERS[kind];
  const t = london(now);
  const ahead = (weekday - t.weekday + 7) % 7;
  return addDays(t.date, ahead === 0 && t.hour >= sendHour ? 7 : ahead);
}

/**
 * The issue a real send belongs to. An issue that missed its slot and goes out
 * up to two days late is still that issue, so it keeps its ticks; from day
 * three a send belongs to the next one.
 */
export function issueBeingSent(kind, now = new Date()) {
  const t = london(now);
  const since = (t.weekday - NEWSLETTERS[kind].weekday + 7) % 7;
  return addDays(t.date, since <= 2 ? -since : 7 - since);
}

// ---- storage ----

const parseIds = (value) =>
  String(value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^\d+$/.test(s));

export async function getPicks(siteId, kind, date) {
  const row = await forSite(siteId).engineSetting.findUnique({ where: { key: keyFor(kind, date) } });
  return parseIds(row?.value).slice(0, NEWSLETTERS[kind].slots);
}

export async function savePicks(siteId, kind, date, ids) {
  const db = forSite(siteId);
  const key = keyFor(kind, date);
  if (!ids.length) return db.engineSetting.deleteMany({ where: { key } });
  const value = ids.join(",");
  return db.engineSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
}

/** How many stories each title has ticked for one issue, by site id. */
export async function pickCounts(kind, date) {
  const rows = await fleetRead().engineSetting.findMany({ where: { key: keyFor(kind, date) } });
  return Object.fromEntries(rows.map((r) => [r.siteId, parseIds(r.value).length]));
}

/** Is an older-style pinned running order waiting (scripts/pin-lead.mjs)? Ticks replace it. */
export async function hasPin(siteId, kind) {
  const key = kind === "monday" ? "briefing_pin" : "newsletter_lead_pin";
  return Boolean(await forSite(siteId).engineSetting.findUnique({ where: { key } }));
}

// ---- at build time ----

/**
 * The ticked stories that can actually run, in order.
 *
 * `available` is what WordPress returned for them, and it only returns
 * published posts, so anything unpublished or deleted is already absent.
 * `isGone` catches the last case: listed, but the page itself answers 404. A
 * dead link stops a whole issue, and a tick must never be what does that.
 */
export async function usablePicks(ids, available, isGone) {
  const byId = new Map(available.map((p) => [String(p.id), p]));
  const found = ids.map((id) => byId.get(id)).filter(Boolean);
  const gone = await Promise.all(found.map(isGone));
  const picked = found.filter((_, i) => !gone[i]);
  const kept = new Set(picked.map((p) => String(p.id)));
  return { picked, dropped: ids.filter((id) => !kept.has(id)) };
}

/**
 * Ticked stories first, then the automatic choice in its own order.
 *
 * A tick is an instruction, so it is never dropped as a repeat or for its
 * category. What fills in around it still has to behave: no second write-up of
 * a ticked story, and no more than `maxPerCat` from one category counting the
 * ticks. Each pass relaxes one rule, because a full issue beats a tidy one.
 */
export function fillAround(picked, auto, reserve, count, maxPerCat) {
  const out = picked.slice(0, count);
  const used = new Set(out.map((p) => String(p.id)));
  const underCap = (p) => out.filter((o) => o.category === p.category).length < maxPerCat;
  const isNew = (p) => !out.some((o) => isSameStory(o.title, p.title));
  const take = (list, ok) => {
    for (const p of list) {
      if (out.length >= count) return;
      if (used.has(String(p.id)) || !ok(p)) continue;
      out.push(p);
      used.add(String(p.id));
    }
  };
  take(auto, (p) => isNew(p) && underCap(p));
  take(reserve, (p) => isNew(p) && underCap(p));
  take([...auto, ...reserve], isNew);
  take([...auto, ...reserve], () => true);
  return out;
}
