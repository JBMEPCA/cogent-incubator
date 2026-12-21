import { forSite } from "./prisma";

// The UK Airport League Table: Airport Business Magazine's monthly ranking of
// every UK airport, for readers who work at airports and supply them.
// JB, 18 December 2026.
//
// The page is the child theme's (airport-business-magazine-website/child/inc/league.php);
// this keeps it fresh.
//
// Every figure comes from the UK Civil Aviation Authority's own files, read as
// they are published and never estimated:
//   - UK airport data, monthly: Table 09 (terminal passengers, this year and last),
//     Table 06 (air transport movements, this year and last) and Table 13
//     (freight tonnes; last year's comes from the same table a year earlier).
//   - Punctuality statistics, monthly: the Summary Analysis file, airport totals.
// The CAA publishes a month about six to seven weeks after it ends ("As of 16
// November 2026, September data is complete"). Punctuality usually comes out a
// few days earlier. An edition is built only when both are out for the same month.
//
// No model is used. The summary is written by code from the edition's own
// figures, and a final check refuses any sentence carrying a number that is not
// in the edition. If anything looks wrong, last month's table stays up and
// somebody is told.
//
// CAA terms (on every data page): the statistics may not be sold on, and the CAA
// must be credited wherever they are used. The page is free and carries the credit.

const UK = { timeZone: "Europe/London" };
const UA = { "user-agent": "Mozilla/5.0 (compatible; CogentBot/1.0)" };
const CAA = "https://www.caa.co.uk";
const AIRPORT_YEAR = (y) => `${CAA}/data-and-analysis/uk-aviation-market/airports/uk-airport-data/uk-airport-data-${y}/`;
const PUNCTUALITY_YEAR = (y) => `${CAA}/data-and-analysis/uk-aviation-market/flight-punctuality/uk-flight-punctuality-statistics/${y}/`;
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

export const CREDIT = "Source: UK Civil Aviation Authority, UK airport data and UK flight punctuality statistics.";

/** One entry per title with a league table. No entry, nothing runs. */
export const LEAGUE = {
  "airport-business-magazine": {
    free: 5, // rows anyone can see
    bigEnough: 100_000, // passengers a year earlier, to count among risers and fallers
    punctualFrom: 1_000, // planned flights, to be named most or least punctual
    fewest: { airports: 40, punctual: 20, pax: 10_000_000 },
  },
};

const KEYS = { run: "airport_league_run" };

/** Saved per title in EngineSetting. scripts/airport-league-trial.mjs swaps in a file. */
export function databaseStore(siteId) {
  const db = forSite(siteId);
  return {
    async get(name) {
      const row = await db.engineSetting.findUnique({ where: { key: KEYS[name] } });
      return row?.value ? JSON.parse(row.value) : null;
    },
    async set(name, data) {
      const value = JSON.stringify(data);
      await db.engineSetting.upsert({ where: { key: KEYS[name] }, create: { key: KEYS[name], value }, update: { value } });
    },
  };
}

export const ukIso = (d) => new Date(d).toLocaleDateString("en-CA", UK);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export const monthLabel = (m) => {
  const [y, n] = m.split("-").map(Number);
  return `${MONTHS[n - 1][0].toUpperCase()}${MONTHS[n - 1].slice(1)} ${y}`;
};
const yearBefore = (m) => `${Number(m.slice(0, 4)) - 1}${m.slice(4)}`;
const period = (m) => m.replace("-", "");

// ---- reading the CAA ----

/** The CAA site, read politely. Exported so a trial can swap in saved files. */
export async function caaGet(url) {
  for (let go = 0; go < 3; go++) {
    let res;
    try {
      res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(30_000) });
    } catch {
      await wait(5000);
      continue;
    }
    if (res.ok) return res.text();
    if (res.status === 404) return null;
    await wait(8000);
  }
  throw new Error(`the CAA site did not answer: ${url}`);
}

const decode = (s) => s.replace(/&amp;/g, "&").replace(/&nbsp;/g, " ").replace(/&#39;|&#x27;/g, "'").replace(/&quot;/g, '"');

/** [{href, text}] for every link on a page, text flattened. */
function links(html) {
  const out = [];
  for (const m of html.matchAll(/<a\s[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
    out.push({ href: decode(m[1]), text: decode(m[2].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim() });
  }
  return out;
}
const abs = (href) => (href.startsWith("http") ? href : CAA + href);

/** The newest month with a monthly airport data page, looking this year then last. */
export async function latestAirportMonth(get, now = new Date()) {
  const year = Number(ukIso(now).slice(0, 4));
  for (const y of [year, year - 1]) {
    const html = await get(AIRPORT_YEAR(y));
    if (!html) continue;
    const found = links(html)
      .map((l) => l.href.match(new RegExp(`/uk-airport-data-${y}/(${MONTHS.join("|")})-${y}/?$`)))
      .filter(Boolean)
      .map((m) => `${y}-${String(MONTHS.indexOf(m[1]) + 1).padStart(2, "0")}`);
    if (found.length) return found.sort().pop();
  }
  return null;
}

/** One month's airport data page: its CSV links by table number, and the date it says the month was complete. */
async function airportPage(get, month) {
  const [y, n] = month.split("-");
  const url = `${AIRPORT_YEAR(y)}${MONTHS[Number(n) - 1]}-${y}/`;
  const html = await get(url);
  if (!html) return null;
  const tables = {};
  for (const l of links(html)) {
    const m = l.text.match(/^Table (\d+[a-z]?)\b.*\(CSV/);
    if (m && /\/Documents\/Download\//.test(l.href)) tables[m[1]] = abs(l.href);
  }
  const text = decode(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ");
  const complete = (text.match(/As of (\d{1,2} \w+ \d{4}), \w+ data is complete/) || [])[1] || null;
  return { url, tables, complete };
}

/** The punctuality summary CSV for a month, or null if it is not out. */
async function punctualityLink(get, month) {
  const y = month.slice(0, 4);
  const url = PUNCTUALITY_YEAR(y);
  const html = await get(url);
  if (!html) return null;
  const l = links(html).find((x) => x.text.startsWith(`${period(month)} Punctuality Statistics Summary Analysis`) && /\(CSV/.test(x.text));
  return l ? { page: url, csv: abs(l.href) } : null;
}

/**
 * Everything one edition needs, as raw CSV text, or { missing } saying what is
 * not out yet. Nothing here is interpreted.
 */
export async function fetchMonth(get, month) {
  const here = await airportPage(get, month);
  if (!here) return { missing: `the CAA has not published airport data for ${monthLabel(month)}` };
  if (!here.complete) return { missing: `the CAA's ${monthLabel(month)} airport data is not marked complete yet` };
  for (const t of ["09", "06", "13"]) if (!here.tables[t]) return { missing: `Table ${t} is not on the ${monthLabel(month)} page` };
  const before = await airportPage(get, yearBefore(month));
  if (!before?.tables["13"]) return { missing: `last year's freight table for ${monthLabel(yearBefore(month))} was not found` };
  const punc = await punctualityLink(get, month);
  if (!punc) return { missing: `the CAA has not published punctuality statistics for ${monthLabel(month)}` };

  const files = {};
  for (const [k, u] of [["t09", here.tables["09"]], ["t06", here.tables["06"]], ["t13", here.tables["13"]], ["t13Before", before.tables["13"]], ["punc", punc.csv]]) {
    const body = await get(u);
    if (!body) throw new Error(`the CAA file for ${k} has gone: ${u}`);
    files[k] = body;
    await wait(1000);
  }
  return {
    month,
    complete: here.complete,
    files,
    sources: [
      { label: `UK airport data, ${monthLabel(month)}`, url: here.url },
      { label: `UK flight punctuality statistics, ${month.slice(0, 4)}`, url: punc.page },
    ],
  };
}

// ---- reading the files ----

/** CSV rows as objects keyed by the header. `skip` lines come before the header. */
export function readCsv(text, skip = 0) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  const t = text.replace(/^﻿/, "");
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (quoted) {
      if (c === '"' && t[i + 1] === '"') (cell += '"'), i++;
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") row.push(cell), (cell = "");
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && t[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell || row.length) row.push(cell), rows.push(row);
  const head = rows[skip].map((h) => h.trim());
  return rows.slice(skip + 1).filter((r) => r.some((x) => x.trim())).map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? "").trim()])));
}

const num = (s) => {
  const n = Number(String(s).replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
};
const pct = (now, before) => (before > 0 ? ((now - before) / before) * 100 : null);
const round1 = (n) => (n === null ? null : Math.round(n * 10) / 10);

const SMALL = new Set(["of", "and", "the"]);
/** The CAA's capitals, made readable and otherwise left as the CAA names it. */
export function displayName(caa) {
  return caa
    .toLowerCase()
    .replace(/\b[a-z]+/g, (w, at) => (at > 0 && SMALL.has(w) ? w : w[0].toUpperCase() + w.slice(1)))
    .replace(/\bSt\.(\w)/g, (m, c) => `St ${c.toUpperCase()}`)
    .replace(/ International Airport$/, " International");
}

/**
 * The edition, from the raw files. Pure, so the trial and the checks run the
 * same code. Throws if a file is not the month it should be.
 */
export function buildEdition(got, cfg, { built = new Date() } = {}) {
  const month = got.month;
  const p = period(month);
  const pBefore = period(yearBefore(month));
  const t09 = readCsv(got.files.t09);
  const t06 = readCsv(got.files.t06);
  const t13 = readCsv(got.files.t13);
  const t13b = readCsv(got.files.t13Before);
  const punc = readCsv(got.files.punc, 2);

  const wrong = (rows, field, want, name) => {
    const bad = rows.find((r) => r[field] !== want);
    if (bad) throw new Error(`${name} is for ${bad[field]}, not ${want}`);
  };
  wrong(t09, "this_period", p, "Table 09");
  wrong(t09, "last_period", pBefore, "Table 09's comparison");
  wrong(t06, "this_period", p, "Table 06");
  wrong(t06, "last_period", pBefore, "Table 06's comparison");
  wrong(t13, "reporting_period", p, "Table 13");
  wrong(t13b, "reporting_period", pBefore, "last year's Table 13");
  wrong(punc, "Reporting Period", p, "the punctuality file");

  const uk = (r) => !/Non UK/i.test(r.reporting_airport_group_name);
  const by = (rows, key = "reporting_airport_name") => new Map(rows.map((r) => [r[key].trim(), r]));
  const flights = by(t06);
  const freight = by(t13);
  const freightBefore = by(t13b);
  const onTime = by(punc.filter((r) => r["Origin Destination"].trim() === "AIRPORT TOTAL"), "Reporting Airport");

  const rows = t09.filter(uk).map((r) => {
    const name = r.reporting_airport_name.trim();
    const f = flights.get(name);
    const fr = freight.get(name);
    const frb = freightBefore.get(name);
    const pu = onTime.get(name);
    const row = {
      caa: name,
      name: displayName(name),
      pax: num(r.terminal_pax_this_period),
      paxLast: num(r.terminal_pax_last_period),
      paxCaa: num(r.terminal_pax_percent), // the CAA's own change, kept to check ours against
      flights: f ? num(f.total_atms_this_period) : null,
      flightsLast: f ? num(f.total_atms_last_period) : null,
      flightsCaa: f ? num(f.total_atms_percent) : null,
      freight: fr ? num(fr.total_freight) : 0,
      freightLast: frb ? num(frb.total_freight) : 0,
      onTime: null,
    };
    if (pu) {
      const bands = ["Flights more than 15 minutes early percent", "Flights 15 minutes early to 1 minute early percent", "Flights 0 (zero) to 15 minutes late percent"];
      row.onTime = bands.reduce((s, b) => s + num(pu[b]), 0);
      row.onTimeLast = num(pu["Previous Year month early to 15 mins late percent"]);
      row.delay = num(pu["Average Delay Minutes"]);
      row.cancelled = num(pu["Flights Cancelled Percent"]);
      row.planned = num(pu["Number Flights Matched"]) + num(pu["Number Flights Cancelled"]);
    }
    row.paxPct = pct(row.pax, row.paxLast);
    row.flightsPct = row.flights === null ? null : pct(row.flights, row.flightsLast);
    row.freightPct = row.freightLast >= 100 ? pct(row.freight, row.freightLast) : null;
    return row;
  });

  // Ranked on terminal passengers, this year and the same month last year.
  const rankBy = (key) => {
    const order = [...rows].filter((r) => r[key] > 0).sort((a, b) => b[key] - a[key] || a.name.localeCompare(b.name));
    return new Map(order.map((r, i) => [r.caa, i + 1]));
  };
  const now = rankBy("pax");
  const then = rankBy("paxLast");
  for (const r of rows) {
    r.rank = now.get(r.caa) || null;
    r.rankLast = then.get(r.caa) || null;
  }
  const ranked = rows.filter((r) => r.rank).sort((a, b) => a.rank - b.rank);

  const sum = (key) => ranked.reduce((s, r) => s + (r[key] || 0), 0);
  const totals = {
    airports: ranked.length,
    pax: sum("pax"),
    paxLast: sum("paxLast"),
    flights: sum("flights"),
    flightsLast: sum("flightsLast"),
    freight: sum("freight"),
    freightLast: sum("freightLast"),
  };
  totals.paxPct = pct(totals.pax, totals.paxLast);
  totals.flightsPct = pct(totals.flights, totals.flightsLast);
  totals.freightPct = pct(totals.freight, totals.freightLast);

  const sized = ranked.filter((r) => r.paxLast >= cfg.bigEnough && r.paxPct !== null);
  const risers = [...sized].sort((a, b) => b.paxPct - a.paxPct).filter((r) => r.paxPct > 0).slice(0, 5);
  const fallers = [...sized].sort((a, b) => a.paxPct - b.paxPct).filter((r) => r.paxPct < 0).slice(0, 5);
  const climbers = ranked.filter((r) => r.rankLast && r.rankLast - r.rank >= 2).sort((a, b) => b.rankLast - b.rank - (a.rankLast - a.rank)).slice(0, 5);
  const measured = ranked.filter((r) => r.onTime !== null && r.planned >= cfg.punctualFrom).sort((a, b) => b.onTime - a.onTime);
  const cargo = ranked.filter((r) => r.freight >= 1).sort((a, b) => b.freight - a.freight);

  const out = {
    month,
    label: monthLabel(month),
    complete: got.complete,
    built: ukIso(built),
    free: cfg.free,
    totals: tidyTotals(totals),
    rows: ranked.map(tidy),
    risers: risers.map((r) => r.caa),
    fallers: fallers.map((r) => r.caa),
    climbers: climbers.map((r) => r.caa),
    punctual: measured.map((r) => r.caa),
    cargo: cargo.map((r) => r.caa),
    punctualCount: ranked.filter((r) => r.onTime !== null).length,
    sources: got.sources,
    credit: CREDIT,
  };
  out.summary = summarise(out);
  return out;
}

const tidy = (r) => ({
  caa: r.caa,
  name: r.name,
  rank: r.rank,
  rankLast: r.rankLast,
  pax: r.pax,
  paxLast: r.paxLast,
  paxPct: round1(r.paxPct),
  paxCaa: round1(r.paxCaa),
  flights: r.flights,
  flightsLast: r.flightsLast,
  flightsPct: round1(r.flightsPct),
  flightsCaa: round1(r.flightsCaa),
  freight: Math.round(r.freight),
  freightLast: Math.round(r.freightLast),
  freightPct: round1(r.freightPct),
  onTime: round1(r.onTime),
  onTimeLast: round1(r.onTimeLast ?? null),
  delay: round1(r.delay ?? null),
  cancelled: round1(r.cancelled ?? null),
  planned: r.planned ?? null,
});
const tidyTotals = (t) => ({ ...t, freight: Math.round(t.freight), freightLast: Math.round(t.freightLast), paxPct: round1(t.paxPct), flightsPct: round1(t.flightsPct), freightPct: round1(t.freightPct) });

// ---- words ----

export const millions = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} million` : n.toLocaleString("en-GB"));
const signed = (n) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n).toFixed(1)}%`;
const moreLess = (n, what) => (Math.abs(n) < 0.05 ? `the same as ${what}` : `${Math.abs(n).toFixed(1)}% ${n > 0 ? "more" : "fewer"} than ${what}`);

/** Four or five plain sentences, every figure taken from the edition. */
export function summarise(e) {
  const row = (caa) => e.rows.find((r) => r.caa === caa);
  const last = monthLabel(yearBefore(e.month));
  const t = e.totals;
  const top = e.rows[0];
  const s = [];

  s.push(`The ${t.airports} UK airports reporting to the CAA handled ${millions(t.pax)} terminal passengers in ${e.label}, ${moreLess(t.paxPct, last)}.`);
  s.push(
    top.rankLast === 1
      ? `${top.name} stayed top with ${millions(top.pax)}, ahead of ${e.rows[1].name} and ${e.rows[2].name}.`
      : `${top.name} went top with ${millions(top.pax)}, up from number ${top.rankLast}, ahead of ${e.rows[1].name} and ${e.rows[2].name}.`
  );
  const up = e.risers.map(row)[0];
  const down = e.fallers.map(row)[0];
  if (up && down) s.push(`Among airports with at least 100,000 passengers a year earlier, ${up.name} grew fastest (${signed(up.paxPct)}) and ${down.name} fell furthest (${signed(down.paxPct)}).`);
  const fl = e.punctual.map(row);
  if (fl.length >= 2) s.push(`${fl[0].name} was the most punctual of the ${fl.length} larger airports measured, with ${fl[0].onTime.toFixed(1)}% of flights within 15 minutes of schedule; ${fl[fl.length - 1].name} was the least, at ${fl[fl.length - 1].onTime.toFixed(1)}%.`);
  s.push(`Airports moved ${Math.round(t.freight).toLocaleString("en-GB")} tonnes of freight (${signed(t.freightPct)}) on ${t.flights.toLocaleString("en-GB")} commercial flights (${signed(t.flightsPct)}).`);
  return s;
}

/** Every number written in the summary, as text, must be one the edition can show. */
export function summaryFault(e) {
  const allowed = new Set();
  const add = (n) => {
    if (n === null || n === undefined) return;
    allowed.add(String(n));
    allowed.add(Number(n).toLocaleString("en-GB"));
    allowed.add(Math.abs(n).toFixed(1));
    if (Math.abs(n) >= 1e6) allowed.add((n / 1e6).toFixed(1));
  };
  for (const v of Object.values(e.totals)) add(v);
  for (const r of e.rows) for (const k of ["pax", "paxPct", "rankLast", "onTime", "freight", "flights"]) add(r[k]);
  add(e.punctual.length);
  add(100000);
  add(15);
  add(e.month.slice(0, 4));
  add(yearBefore(e.month).slice(0, 4));
  for (const line of e.summary) {
    for (const n of line.match(/\d+(?:,\d{3})*(?:\.\d+)?/g) || []) if (!allowed.has(n)) return `the summary says ${n}, which is not in the table: "${line}"`;
  }
  return "";
}

/** Why an edition must not go out, or "". */
export function editionFault(e, cfg) {
  if (e.rows.length < cfg.fewest.airports) return `only ${e.rows.length} UK airports in the file`;
  if (e.totals.pax < cfg.fewest.pax) return `only ${e.totals.pax} terminal passengers in total`;
  if (e.punctualCount < cfg.fewest.punctual) return `punctuality for only ${e.punctualCount} airports`;
  if (!e.rows.some((r) => r.caa === "HEATHROW")) return "Heathrow is missing";
  if (new Set(e.rows.map((r) => r.caa)).size !== e.rows.length) return "an airport is listed twice";
  for (const r of e.rows) {
    if (r.paxCaa !== null && r.paxPct !== null && Math.abs(r.paxCaa - r.paxPct) > 0.11) return `${r.name}: our passenger change ${r.paxPct}% differs from the CAA's ${r.paxCaa}%`;
    if (r.flightsCaa !== null && r.flightsPct !== null && Math.abs(r.flightsCaa - r.flightsPct) > 0.11) return `${r.name}: our flights change ${r.flightsPct}% differs from the CAA's ${r.flightsCaa}%`;
    if (r.onTime !== null && (r.onTime < 0 || r.onTime > 100)) return `${r.name}: on-time share ${r.onTime}% is impossible`;
  }
  if (e.rows.length < e.free + 10) return "too few airports to keep any behind the sign-up";
  return summaryFault(e);
}

// ---- the site ----

async function loadEdition(wp, edition) {
  const res = await fetch(`${wp.url.replace(/\/$/, "")}/wp-json/airport/v1/league`, {
    method: "POST",
    headers: {
      authorization: `Basic ${Buffer.from(`${wp.username}:${wp.appPassword}`).toString("base64")}`,
      "content-type": "application/json",
      "user-agent": "Editorial/1.0",
    },
    body: JSON.stringify(edition),
    signal: AbortSignal.timeout(60_000),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok || !body?.ok) throw new Error(`the site refused the table: ${res.status} ${body?.message || ""}`.trim());
  return body;
}

export const publishTo = (wp) => (edition) => loadEdition(wp, edition);

/**
 * Look for a newer month and, if the CAA has published one, build, check and
 * publish it. Carries on from the last call: the files are kept once read.
 * `publish` is passed in so a trial can stop short of the site.
 */
export async function runLeague(site, cfg, store, { get = caaGet, now = new Date(), publish, progress = async () => {} }) {
  let run = (await store.get("run")) || {};
  const today = ukIso(now);
  const save = () => store.set("run", run);

  // One look at the CAA a day once the current month is out.
  if (run.checked === today && run.done === run.month) return { done: true, month: run.month, summary: `League table: ${monthLabel(run.month)} is the latest and is up` };
  // A month refused today stays refused today; the 16:00 check reports it once.
  if (run.checked === today && run.fault) return { done: false, month: run.month, summary: `League table held back: ${run.fault}` };

  await progress("looking for a new month on the CAA site");
  const latest = await latestAirportMonth(get, now);
  run.checked = today;
  if (!latest) {
    await save();
    throw new Error("could not find any monthly airport data on the CAA site; the page may have moved");
  }
  if (latest === run.done) {
    run.month = latest;
    await save();
    return { done: true, month: latest, summary: `League table: nothing newer than ${monthLabel(latest)}` };
  }
  if (run.month !== latest) run = { checked: today, month: latest, done: run.done || null, found: today };

  if (!run.got) {
    const got = await fetchMonth(get, latest);
    if (got.missing) {
      run.waiting = got.missing;
      await save();
      return { done: false, waiting: true, month: latest, summary: `League table: waiting, ${got.missing}` };
    }
    run.got = got;
    delete run.waiting;
    await save();
  }

  await progress(`building ${monthLabel(latest)}`);
  const edition = buildEdition(run.got, cfg, { built: now });
  const fault = editionFault(edition, cfg);
  if (fault) {
    run.fault = fault;
    await save();
    throw new Error(`League table for ${monthLabel(latest)} not published: ${fault}. The last table is still on the site.`);
  }

  await progress("publishing");
  const out = await publish(edition);
  run = { checked: today, month: latest, done: latest, published: today, link: out?.link || "", airports: edition.rows.length };
  await save();
  return { done: true, month: latest, summary: `League table published: ${edition.label}, ${edition.rows.length} airports` };
}

/**
 * Whether anything is overdue, for the 16:00 check. A month the CAA has put out
 * that is not on the site by then is overdue; a month still waiting for its
 * punctuality file is not.
 */
export function overdue(run, now = new Date()) {
  if (!run?.month || run.done === run.month) return "";
  // The punctuality file normally comes out first; three weeks behind is too long.
  if (run.waiting) return Date.parse(ukIso(now)) - Date.parse(run.found) > 21 * 864e5 ? `still waiting after three weeks: ${run.waiting}` : "";
  return run.fault || `${monthLabel(run.month)} is on the CAA site but not on ours yet`;
}
