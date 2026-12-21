import { forSite } from "./prisma";
import { SCHEMES, WALES, WALES_DATES, WATCHED } from "./farm-grants-schemes";

// The Farm Grants Tracker: Smart Farming News's weekly list of the farm grants
// and schemes taking applications across the UK, with each one's official
// closing date and link. For farmers and farm managers. JB, 18 December 2026
// ("just grants": AHDB's terms forbid republishing its prices).
//
// The page is the child theme's (smart-farming-news-website/child/inc/grants.php);
// this keeps it fresh every Monday.
//
// Every scheme is proved on ITS OWN government page, read that morning, and
// keeps the words that prove it. The governments' summary lists are not good
// enough to publish from: in December 2026 GOV.UK's "Funding for farmers" gave
// the poultry review deadline as 31 March 2029 when the scheme's page says
// applications close on 30 September 2028, and linked a woodland grant that had
// closed. So the lists are only watched, for schemes we do not have yet. The
// one exception is GOV.WALES's application dates table, which is where the
// Welsh Government sets its dates.
//
// All of it is Crown copyright under the Open Government Licence v3.0, which
// allows reuse with the credit the page carries.
//
// No model is used. A scheme that can no longer be proved is left out and
// somebody is told. If several cannot, or a nation comes back thin, nothing is
// published and last week's list stays up.

const UK = { timeZone: "Europe/London" };
const UA = { "user-agent": "Mozilla/5.0 (compatible; CogentBot/1.0; farm grants check)" };
const GOV = "https://www.gov.uk/";
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

export const CREDIT = "Sources: GOV.UK, GOV.WALES, the Scottish Government and DAERA. Contains public sector information licensed under the Open Government Licence v3.0.";

/** One entry per title with a grants tracker. No entry, nothing runs. */
export const GRANTS = {
  "smart-farming-news": {
    free: 3, // schemes anyone can see: the three closing soonest
    soonDays: 42, // "closing in the next six weeks"
    fewest: { England: 8, Wales: 3, Scotland: 1, "Northern Ireland": 0 },
    mostDropped: 3, // more than this unproved in one week and nothing goes out
  },
};

const KEYS = { run: "farm_grants_run" };

/** Saved per title in EngineSetting. The trial swaps in a file. */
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

const DAY = 864e5;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export const ukIso = (d) => new Date(d).toLocaleDateString("en-CA", UK);
export const shortDate = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

// ---- reading pages ----

/** A GOV.UK page is read through its content API; every other page as it is. */
const address = (url) => (url.startsWith(GOV) ? url.replace(GOV, `${GOV}api/content/`) : url);

/** A government page, or null if it has gone. A trial swaps in saved files. */
export async function pageGet(url) {
  for (let go = 0; go < 3; go++) {
    if (go) await wait(4000);
    let res;
    try {
      res = await fetch(address(url), { headers: UA, signal: AbortSignal.timeout(20_000) });
      if (res.ok) return await res.text();
    } catch {
      continue;
    }
    if (res.status === 404 || res.status === 410) return null;
  }
  throw new Error(`the page did not answer: ${url}`);
}

const flat = (s) => s.replace(/\s+/g, " ").trim();
const decode = (s) =>
  s
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/&#0?39;|&#x27;|&rsquo;|&lsquo;/g, "’")
    .replace(/&quot;|&ldquo;|&rdquo;/g, '"')
    .replace(/&pound;/g, "£")
    .replace(/&ndash;/g, "–")
    .replace(/&amp;/g, "&");

/** Visible words of some HTML, a line to each paragraph, item or cell. */
export const textOf = (html) =>
  decode(
    String(html)
      .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
      .replace(/<\/(p|li|h\d|td|th|tr|div|dt|dd)>|<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
  )
    .replace(/[^\S\n]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();

/** What a page says, or null if it has gone, moved or been withdrawn. */
export function words(url, raw) {
  if (!raw) return null;
  if (!url.startsWith(GOV)) return textOf(raw);
  const j = JSON.parse(raw);
  if (j.withdrawn_notice?.withdrawn_at || j.withdrawn_notice?.explanation || ["redirect", "gone"].includes(j.document_type)) return null;
  const body = j.details?.body;
  // Closed guides stay up with "open all year" still in the text: the only
  // signs are "(closed)" in the title or a line saying so. Keep the title.
  return `${j.title || ""}\n` + textOf(Array.isArray(body) ? body.map((x) => x.content).join(" ") : body || "");
}

// ---- dates ----

const DATE_RE = new RegExp(`\\b(\\d{1,2}) (${MONTHS.join("|")}) (20\\d\\d)\\b`, "i");
const MONTH_RE = new RegExp(`^(${MONTHS.join("|")}) (20\\d\\d)$`, "i");
const monthNo = (m) => String(MONTHS.indexOf(m.toLowerCase()) + 1).padStart(2, "0");

/** The full date in some words, as YYYY-MM-DD, or null. */
export function dateIn(s) {
  const m = String(s || "").match(DATE_RE);
  return m ? `${m[3]}-${monthNo(m[2])}-${m[1].padStart(2, "0")}` : null;
}
/** A month and nothing else ("January 2027"), as YYYY-MM, or null. */
export function monthIn(s) {
  const m = flat(String(s || "")).match(MONTH_RE);
  return m ? `${m[2]}-${monthNo(m[1])}` : null;
}
/** A closing time as we write it: "11.59pm", "4pm". */
export function timeIn(s) {
  const t = String(s || "").match(/\b(\d{1,2})[:.](\d\d)(?!\d)\s?([ap]m)?|\b(\d{1,2})\s?([ap]m)/i);
  if (!t) return null;
  let h = Number(t[1] ?? t[4]);
  let half = (t[3] || t[5] || "").toLowerCase();
  if (!half) {
    half = h >= 12 ? "pm" : "am";
    h = h % 12 || 12;
  }
  return `${h}${t[2] && t[2] !== "00" ? `.${t[2]}` : ""}${half}`;
}

// ---- one scheme ----

/** The words round a match, within its line: what proves it. */
function lineWith(text, m) {
  const from = text.lastIndexOf("\n", m.index) + 1;
  const nl = text.indexOf("\n", m.index + m[0].length);
  return flat(text.slice(Math.max(from, m.index - 160), Math.min(nl < 0 ? text.length : nl, m.index + m[0].length + 160)));
}

function valueOf(s, pages) {
  if (!s.value) return null;
  const at = s.valueUrl || s.url;
  const m = (s.inHtml ? pages[at] || "" : words(at, pages[at]) || "").match(s.value);
  return m ? (s.say ? s.say(m[1]) : flat(m[1])) : null;
}

function noteOf(s, text, pages, today) {
  if (!s.note || (s.noteUntil && today > s.noteUntil)) return null;
  const on = s.noteUrl ? words(s.noteUrl, pages[s.noteUrl]) || "" : text;
  return !s.noteIf || s.noteIf.test(on) ? s.note : null;
}

const CLOSED = /\(closed\)|\bclosed (?:for|to) (?:new )?applications/i;

/** A yearly guide's editions to look at, newest first; any other scheme as it is. */
export function editionsOf(s, today) {
  if (!s.yearly) return [s];
  const year = Number(today.slice(0, 4));
  return [year, year - 1].map((y) => ({ ...s, ...Object.fromEntries(["name", "url"].map((k) => [k, s[k].replaceAll("{y}", y)])) }));
}

/** The newest edition that can be proved, or why the newest one there is cannot. */
function readNewest(s, pages, today) {
  const tries = editionsOf(s, today).map((x) => ({ name: x.name, ...readScheme(x, pages, today) }));
  return tries.find((t) => t.item) || tries.find((t) => t.why !== GONE) || tries[0];
}

const GONE = "its page has gone or been withdrawn";
/** A scheme as its own page has it: { item } if proved, { ended } if over, or { why } it cannot be proved. */
export function readScheme(s, pages, today) {
  const text = words(s.url, pages[s.url]);
  if (!text) return { why: GONE };
  if (s.url.startsWith(GOV) && CLOSED.test(text)) return { why: "its page now says it is closed" };
  const proof = [];
  const find = (re) => {
    const m = re && text.match(re);
    if (m) proof.push(lineWith(text, m));
    return m ? flat(m[1] ?? m[0]) : null;
  };
  const year = find(s.year) || "";
  const opens = dateIn(`${find(s.opens) || ""} ${year}`);
  const closing = `${find(s.closes) || ""} ${year}`;
  const closes = dateIn(closing);
  if (s.closes && !closes) return { why: "its closing date is no longer where it was" };
  if (closes && closes < today) return { ended: true };
  if (s.open && !find(s.open)) return { why: "its page no longer says it is open" };
  return {
    item: {
      id: s.id,
      nation: s.nation,
      kind: s.kind,
      name: s.name,
      about: s.about,
      note: noteOf(s, text, pages, today),
      value: valueOf(s, pages),
      status: opens && opens > today ? "opening" : "open",
      opens,
      opensMonth: null,
      closes,
      time: closes ? timeIn(closing) : null,
      when: closes ? null : s.when,
      url: s.link || s.url,
      proof: [...new Set(proof)],
    },
  };
}

/** The Welsh table's current rows. */
export function readWales(html) {
  const table = (html.match(/<table[\s\S]*?<\/table>/) || [""])[0];
  const out = [];
  for (const tr of table.match(/<tr[\s\S]*?<\/tr>/g) || []) {
    const cells = (tr.match(/<t[hd][\s\S]*?<\/t[hd]>/g) || []).map((c) => flat(textOf(c)));
    if (/^closed schemes/i.test(cells[0] || "")) break;
    if (cells.length >= 3 && !/^scheme$/i.test(cells[0])) out.push({ name: cells[0], opens: cells[1], closes: cells[2], row: cells.join(" | ") });
  }
  return out;
}

function readWelsh(r, pages, today) {
  const s = WALES[r.name] || {};
  const opens = dateIn(r.opens);
  const month = monthIn(r.opens);
  const closes = dateIn(r.closes);
  // "Claim via the 2027 SAF form" is a yearly claim, not a window.
  if (!opens && !month) return {};
  if (closes && closes < today) return { ended: true };
  // A month alone is only a promise: once it has passed it proves nothing.
  if (!opens && month < today.slice(0, 7)) return {};
  const text = s.url ? words(s.url, pages[s.url]) : "";
  if (text === null) return { why: "its page has gone" };
  if (closes && text && !text.includes(shortDate(closes))) return { why: `its own page does not say ${shortDate(closes)}` };
  const own = s.confirm ? text.match(s.confirm) : null;
  if (s.confirm && (!own || dateIn(own[1]) !== opens)) return { why: "its own page does not agree with the opening date in the table" };
  const value = valueOf(s, pages);
  return {
    item: {
      id: `wa-${r.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`,
      nation: "Wales",
      kind: s.kind || "Other",
      name: s.name || r.name,
      about: s.about || null,
      note: noteOf(s, text, pages, today),
      value,
      status: !opens || opens > today ? "opening" : "open",
      opens,
      opensMonth: opens ? null : r.opens,
      closes,
      time: null,
      when: closes ? null : own ? `Open until ${own[2]}` : (value && s.when) || "No closing date published",
      url: s.url || WALES_DATES,
      proof: [r.row, own && lineWith(text, own)].filter(Boolean),
    },
  };
}

// ---- the edition ----

export const NATIONS = ["England", "Scotland", "Wales", "Northern Ireland"];
const byClose = (a, b) => (a.closes || "9999").localeCompare(b.closes || "9999") || NATIONS.indexOf(a.nation) - NATIONS.indexOf(b.nation) || a.name.localeCompare(b.name);

/** The edition from the pages read, { url: raw }. Pure, so the trial and the checks run the same code. */
export function buildEdition(pages, cfg, { now = new Date(), last = null } = {}) {
  const today = ukIso(now);
  const items = [];
  const dropped = [];
  const noAmount = [];
  const take = (name, r, hasAmount) => {
    if (r.item) {
      items.push(r.item);
      if (hasAmount && !r.item.value) noAmount.push(name);
    }
    else if (r.why) dropped.push(`${name}: ${r.why}`);
  };
  for (const s of SCHEMES) {
    const read = readNewest(s, pages, today);
    take(`${read.name} (${s.nation})`, read, s.value);
  }
  for (const r of readWales(pages[WALES_DATES] || "")) take(`${r.name} (Wales)`, readWelsh(r, pages, today), WALES[r.name]?.value);

  const open = items
    .filter((x) => x.status === "open")
    .sort(byClose)
    .map((x) => ({ ...x, fresh: Boolean(last?.length) && !last.includes(x.id) }));
  const start = (x) => x.opens || `${monthIn(x.opensMonth)}-99`;
  const opening = items.filter((x) => x.status === "opening").sort((a, b) => start(a).localeCompare(start(b)) || a.name.localeCompare(b.name));
  const horizon = ukIso(now.getTime() + cfg.soonDays * DAY);
  const e = {
    date: today,
    credit: CREDIT,
    free: cfg.free,
    counts: Object.fromEntries(NATIONS.map((n) => [n, open.filter((x) => x.nation === n).length])),
    open,
    opening,
    soon: open.filter((x) => x.closes && x.closes <= horizon).length,
    dropped,
    noAmount,
  };
  return e;
}

/** Why an edition must not go out, or "". */
export function editionFault(e, cfg) {
  if (e.dropped.length > cfg.mostDropped) return `${e.dropped.length} schemes can no longer be proved: ${e.dropped.join("; ")}`;
  for (const [n, least] of Object.entries(cfg.fewest)) if (e.counts[n] < least) return `only ${e.counts[n]} open schemes for ${n}`;
  const all = [...e.open, ...e.opening];
  if (new Set(all.map((x) => x.id)).size !== all.length) return "a scheme is listed twice";
  for (const x of all) {
    if (!/^https:\/\/www\.(gov\.uk|gov\.wales|ruralpayments\.org|forestry\.gov\.scot|daera-ni\.gov\.uk)\//.test(x.url)) return `${x.name}: the link is not a government page`;
    if (!x.proof.length || x.proof.some((p) => !p)) return `${x.name}: nothing kept to prove it`;
    if (x.closes ? x.closes < e.date : !x.when) return `${x.name}: no closing date, or one that has passed`;
    if (x.closes && !x.proof.some((p) => p.includes(shortDate(x.closes).replace(/ \d{4}$/, "")))) return `${x.name}: its closing date is not in its proof`;
  }
  if (e.open.filter((x) => x.closes).length < e.free) return `fewer than ${e.free} schemes have a closing date`;
  return "";
}

// ---- fetching ----

/** Every page an edition needs, { url: raw or null }: one at a time to each site, the sites side by side. */
export async function fetchAll(get, now = new Date()) {
  const urls = new Set([WALES_DATES, ...WATCHED.map((w) => w.url)]);
  for (const s of [...SCHEMES.flatMap((x) => editionsOf(x, ukIso(now))), ...Object.values(WALES)]) for (const u of [s.url, s.valueUrl, s.noteUrl]) if (u) urls.add(u);
  const sites = new Map();
  for (const u of urls) sites.set(new URL(u).host, [...(sites.get(new URL(u).host) || []), u]);
  const pages = {};
  await Promise.all(
    [...sites].map(async ([host, list]) => {
      for (const u of list) {
        pages[u] = await get(u);
        // DAERA's robots.txt asks for five seconds between pages.
        await wait(host.includes("daera") ? 5000 : 1000);
      }
    })
  );
  return pages;
}

// ---- schemes we do not have ----

const LOOKS = /grant|scheme|fund|incentive|window|payment/i;
const READ = {
  /** Headings on the England list, each marked open or closed, so a scheme that reopens counts as new. */
  hub: (raw) =>
    (JSON.parse(raw).details?.body || "").split(/(?=<h[234][^>]*>)/).flatMap((sec) => {
      const box = sec.match(/<div class="example">[\s\S]*?<\/div>/);
      const head = sec.match(/^<h[234][^>]*>([\s\S]*?)<\/h/);
      return box && head ? [`${flat(textOf(head[1])).replace(/^\d+\. /, "")} (${/\bclosed\b/i.test(textOf(box[0])) ? "closed" : "open"})`] : [];
    }),
  collection: (raw) => (JSON.parse(raw).links?.documents || []).map((d) => d.title).filter((t) => LOOKS.test(t) && !/\(closed\)/i.test(t)),
  links: (raw, w) => [...raw.matchAll(/<a\s[^>]*>([\s\S]*?)<\/a>/g)].filter((m) => w.href.test(m[0])).map((m) => flat(textOf((m[1].match(/<h3[\s\S]*?<\/h3>/) || [m[1]])[0]))).filter((t) => t.length > 12 && LOOKS.test(t)),
};

/** What the official lists name today, and any list that gave nothing. */
export function watch(pages) {
  const seen = new Set();
  const silent = [];
  for (const w of WATCHED) {
    const found = pages[w.url] ? READ[w.read](pages[w.url], w) : [];
    for (const t of found) seen.add(`${w.nation}: ${t}`);
    if (!found.length) silent.push(w.url);
  }
  return { seen: [...seen], silent };
}

// ---- the site ----

async function loadEdition(wp, edition) {
  const res = await fetch(`${wp.url.replace(/\/$/, "")}/wp-json/farming/v1/grants`, {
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
  if (!res.ok || !body?.ok) throw new Error(`the site refused the list: ${res.status} ${body?.message || ""}`.trim());
  return body;
}
export const publishTo = (wp) => (edition) => loadEdition(wp, edition);

/** The Monday (UK) of the week `now` falls in. */
export function weekOf(now = new Date()) {
  const d = new Date(`${ukIso(now)}T12:00:00Z`);
  return new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * DAY).toISOString().slice(0, 10);
}

/**
 * Build, check and publish this week's list, once a week. A try that fails is
 * made again by the next call. `publish` is passed in so a trial can stop short.
 */
export async function runGrants(cfg, store, { get = pageGet, now = new Date(), publish }) {
  const run = (await store.get("run")) || {};
  const week = weekOf(now);
  if (run.done === week) return { done: true, summary: `Farm grants: this week's list is up (${run.ids.length} open)` };

  let edition;
  let lists;
  try {
    const pages = await fetchAll(get, now);
    edition = buildEdition(pages, cfg, { now, last: run.ids });
    const fault = editionFault(edition, cfg);
    if (fault) throw new Error(fault);
    lists = watch(pages);
    const { dropped: _d, noAmount: _n, ...page } = edition;
    await publish(page);
  } catch (err) {
    await store.set("run", { ...run, fault: { week, why: err.message } });
    throw new Error(`Farm grants list not published: ${err.message}. The last list is still on the site.`);
  }

  // For the 16:00 check: schemes left out, and names new to the official lists.
  const known = new Set(run.seen || []);
  const tell = [
    ...edition.dropped.map((d) => `left out, ${d}`),
    ...edition.noAmount.map((d) => `its amount is no longer on the page, so none is shown, ${d}`),
    ...(run.seen ? lists.seen.filter((t) => !known.has(t)).map((t) => `new on an official list, ${t}`) : []),
    ...lists.silent.map((u) => `could not read the list at ${u}`),
  ];
  await store.set("run", { done: week, ids: edition.open.map((x) => x.id), seen: [...new Set([...known, ...lists.seen])].slice(-600), tell });
  return { done: true, tell, summary: `Farm grants published: ${edition.open.length} open, ${edition.soon} closing within six weeks` };
}

/** For the 16:00 check: what somebody should be told, or "". */
export function toReport(run, now = new Date()) {
  const week = weekOf(now);
  if (run?.done !== week) return `this week's farm grants list has not gone out${run?.fault?.week === week ? `: ${run.fault.why}` : ""}. The last list is still on the site.`;
  return run.tell?.length ? `the farm grants list is up, but needs a look: ${run.tell.join("; ")}` : "";
}
