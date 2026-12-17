// Reading Find a Tender, the government's register of public contracts.
//
// Pure data: no model, no database, no Mailchimp. lib/contract-leads.js turns
// what this returns into a title's weekly list.
//
// Every figure a reader sees (value, deadline, length, winner) is read from the
// notice here and never passes through a model, so a model cannot get one wrong.
//
// Contains public sector information licensed under the Open Government Licence
// v3.0, which asks for the credit the page already carries.

const API = "https://www.find-tender.service.gov.uk/api/1.0/ocdsReleasePackages";
const AGENT = "CogentBot/1.0";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = (d) => new Date(d).toISOString().slice(0, 19);

/** Thrown when the caller's time runs out. Not a fault: the next tick carries on. */
export class OutOfTime extends Error {}

/**
 * One call. The service allows short bursts and then answers 429 asking for two
 * minutes, so this waits as told, but never past the caller's deadline.
 */
async function get(url, deadline) {
  for (let attempt = 0; ; attempt++) {
    if (Date.now() > deadline) throw new OutOfTime("out of time");
    const res = await fetch(url, {
      headers: { "user-agent": AGENT, accept: "application/json" },
      signal: AbortSignal.timeout(40_000),
    });
    if (res.ok) return res.json();
    if ((res.status === 429 || res.status >= 500) && attempt < 6) {
      const pause = (Number(res.headers.get("retry-after")) || (res.status === 429 ? 130 : 5)) * 1000;
      if (Date.now() + pause > deadline) throw new OutOfTime(`Find a Tender asked for a ${Math.round(pause / 1000)}s wait`);
      await wait(pause);
      continue;
    }
    throw new Error(`Find a Tender ${res.status}: ${(await res.text()).slice(0, 160)}`);
  }
}

/** Everything published or changed between two moments, handed over a page at a time. */
export async function eachPage(from, to, deadline, onPage) {
  let url = `${API}?limit=100&updatedFrom=${stamp(from)}&updatedTo=${stamp(to)}`;
  let releases = 0;
  while (url) {
    const page = await get(url, deadline);
    const list = page.releases || [];
    releases += list.length;
    await onPage(list);
    url = list.length ? page.links?.next : null;
  }
  return releases;
}

/** The newest release for one procurement, straight from the official record. */
export async function latestRelease(ocid, deadline) {
  const page = await get(`${API}/${encodeURIComponent(ocid)}`, deadline);
  return [...(page.releases || [])].sort((a, b) => new Date(b.date) - new Date(a.date))[0] || null;
}

export const noticeUrl = (id) => `https://www.find-tender.service.gov.uk/Notice/${id}`;

const squash = (s) =>
  String(s || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/**
 * The buyer's figure, and whether it includes VAT. Some buyers type 0, 1 or
 * 0.02 to get past a required box, so anything that small counts as not stated.
 */
const STATED = 1000;
function money(v) {
  if (v && v.currency && v.currency !== "GBP") return { value: 0, gross: false };
  if (v?.amount >= STATED) return { value: v.amount, gross: false };
  if (v?.amountGross >= STATED) return { value: v.amountGross, gross: true };
  return { value: 0, gross: false };
}

const codesOf = (r) =>
  [
    r.tender?.classification,
    ...[...(r.tender?.items || []), ...(r.awards || []).flatMap((a) => a.items || [])].flatMap((i) => [
      i.classification,
      ...(i.additionalClassifications || []),
    ]),
  ]
    .filter((c) => c?.id)
    .map((c) => String(c.id));

// A buyer sometimes leaves a notice open and says in the text that it is dead.
const DEAD =
  /no longer (proceed|going|being|required|available)|will not (be )?(launch|proceed|tender|progress)|(has|have) been (cancel|withdraw|abandon|paused)|(is|was|are) (cancel|withdrawn|abandoned)|decided not to/i;

/** What stage this release puts the procurement at: open, soon, won, gone or same. */
export function stageOf(r) {
  const tags = r.tag || [];
  const has = (re) => tags.some((t) => re.test(t));
  const t = r.tender || {};
  if (has(/cancel|termination/i) || /cancel|withdrawn|unsuccessful/i.test(t.status || "")) return "gone";
  if (has(/implementation|contractAmendment/)) return "same";
  if (has(/award|contract/i)) return (r.awards || []).some((a) => a.suppliers?.length) ? "won" : "gone";
  if (DEAD.test(squash(t.description).slice(0, 900))) return "gone";
  if (has(/^planning/)) return "soon";
  // An older-style correction can arrive with no status. If it does not say it
  // is still taking bids, it is not listed as taking bids.
  if (has(/^tender/)) return t.status === "active" && t.tenderPeriod?.endDate ? "open" : "gone";
  return "same";
}

const MONTH_MS = 2_629_800_000;

/** "3 to 5 years" where the buyer can extend, "18 months", or "" if not given. */
export function lengthOf(period) {
  const { startDate, endDate, maxExtentDate, durationInDays } = period || {};
  const months = (a, b) => Math.round((new Date(b) - new Date(a)) / MONTH_MS);
  const first = startDate && endDate ? months(startDate, endDate) : durationInDays ? Math.round(durationInDays / 30.4375) : 0;
  if (!(first > 0)) return "";
  const last = startDate && maxExtentDate ? Math.max(first, months(startDate, maxExtentDate)) : first;
  const years = first % 12 === 0 && last % 12 === 0;
  const unit = years ? 12 : 1;
  const top = last / unit;
  return `${last > first ? `${first / unit} to ${top}` : top} ${years ? "year" : "month"}${top === 1 ? "" : "s"}`;
}

/** The parts of a release worth keeping, or null when there is nothing to list. */
export function slim(r) {
  const stage = stageOf(r);
  const t = r.tender || {};
  const award = (r.awards || []).find((a) => a.suppliers?.length);
  const title = squash(t.title || award?.title);
  if (!r.ocid || !title) return null;

  const buyer = (r.parties || []).find((p) => (p.roles || []).includes("buyer"));
  const lots = (t.lots || []).filter((l) => !/cancel|withdrawn/i.test(l.status || ""));
  const won = stage === "won";
  const period = won ? award?.contractPeriod || r.contracts?.[0]?.period : lots[0]?.contractPeriod;
  const awardSum = money(award?.value);
  const winners = [...new Set((r.awards || []).flatMap((a) => (a.suppliers || []).map((s) => squash(s.name))))].filter(Boolean);

  return {
    ocid: r.ocid,
    id: r.id,
    date: r.date,
    stage,
    title,
    buyer: squash(r.buyer?.name || buyer?.name),
    desc: squash(t.description || award?.description).slice(0, 1400),
    ...(won ? (awardSum.value ? awardSum : money(r.contracts?.[0]?.value)) : money(t.value)),
    end: t.tenderPeriod?.endDate || "",
    start: period?.startDate || "",
    length: lengthOf(period),
    // Lots can run for different times; then any one length is untrue.
    mixed: new Set(lots.map((l) => lengthOf(l.contractPeriod))).size > 1,
    lots: lots.length,
    // The buyer's own mark that the work suits a small firm.
    small: lots.some((l) => l.suitability?.sme === true),
    town: squash(buyer?.address?.locality),
    postcode: squash(buyer?.address?.postalCode).toUpperCase(),
    region: [
      ...new Set(
        [...(t.items || []).flatMap((i) => (i.deliveryAddresses || []).map((d) => d.region)), buyer?.address?.region].filter(Boolean)
      ),
    ].slice(0, 6),
    winners: winners.slice(0, 4),
    winnerCount: winners.length,
    // A notice can name who is expected to win before anything is signed.
    signed: (r.contracts || []).length > 0 || award?.status === "active",
    codes: [...new Set(codesOf(r))].slice(0, 8),
  };
}

/** Does this notice belong to the trade? Either the words or the official code. */
export const matches = (n, { words, codes }) => words.test(n.title) || n.codes.some((c) => codes.test(c));

/** The stored picture of one procurement after another release arrives. */
export function merge(old, next) {
  if (!next) return old || null;
  if (old && new Date(old.date) > new Date(next.date)) return old;
  if (next.stage === "same") return old || null;
  return next;
}

const plain = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Buyers publish the same contract twice. Keep the newest. */
export function withoutRepeats(notices) {
  const seen = new Set();
  return [...notices]
    .sort((a, b) => new Date(b.date) - new Date(a.date))
    .filter((n) => {
      const marks = [`${plain(n.buyer)}|${plain(n.title)}`];
      if (n.value && n.end) marks.push(`${plain(n.buyer)}|${n.value}|${n.end}|${n.codes[0]}`);
      if (marks.some((m) => seen.has(m))) return false;
      marks.forEach((m) => seen.add(m));
      return true;
    });
}

const SMALL = /^(and|the|of|for)$/i;
const INITIALS = /^([A-Z&]{2,3}|[A-Z]*\d[A-Z\d]*)$/;

/** "CLEANTEC SERVICES LIMITED" is how the register writes it, not how people do. */
export function firmName(raw) {
  const s = squash(raw).replace(/[\s,]+(limited|ltd|llp|plc)\.?$/i, "");
  if (s !== s.toUpperCase() && s !== s.toLowerCase()) return s;
  return s
    .split(" ")
    .map((w, i) => {
      if (i && SMALL.test(w)) return w.toLowerCase();
      if (INITIALS.test(w) && !SMALL.test(w) && w !== "CO") return w;
      return w.toLowerCase().replace(/(^|[-('])([a-z])/g, (m, a, b) => a + b.toUpperCase());
    })
    .join(" ");
}

export function winnerText(n) {
  const [first] = n.winners;
  if (!first) return "";
  const others = n.winnerCount - 1;
  return others > 0 ? `${firmName(first)} and ${others} other${others > 1 ? "s" : ""}` : firmName(first);
}

/** Where each postcode is, from the Office for National Statistics' public list. */
export async function locate(postcodes) {
  const want = [...new Set(postcodes.filter(Boolean))];
  const out = new Map();
  for (let i = 0; i < want.length; i += 100) {
    const res = await fetch("https://api.postcodes.io/postcodes?filter=latitude,longitude", {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": AGENT },
      body: JSON.stringify({ postcodes: want.slice(i, i + 100) }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`postcodes ${res.status}`);
    for (const r of (await res.json()).result || [])
      if (r.result?.latitude) out.set(r.query, { lat: +r.result.latitude.toFixed(3), lng: +r.result.longitude.toFixed(3) });
  }
  return out;
}
