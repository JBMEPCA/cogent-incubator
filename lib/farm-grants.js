import { forSite } from "./prisma";

// The Farm Grants Tracker: Smart Farming News's weekly list of the farm grants
// and schemes open now across the UK, with each one's official closing date and
// link. For farmers and farm managers. JB, 18 December 2026 ("just grants":
// AHDB's terms forbid republishing its prices, so the price half was dropped).
//
// The page is the child theme's (smart-farming-news-website/child/inc/grants.php);
// this keeps it fresh every Monday.
//
// Every scheme, date and amount comes from a government page, read as it stands
// that morning, and each carries the exact words that prove it:
//   - England: GOV.UK "Funding for farmers, growers and land managers", read
//     through the GOV.UK content API. Each scheme sits under a heading with a
//     box saying when it opened, what it is worth and when it closes. A scheme
//     with a closing date is checked again against its own GOV.UK page.
//   - Wales: GOV.WALES "Rural schemes: application dates", a table of every
//     scheme with its opening and closing date.
//   - Scotland and Northern Ireland: one page per scheme (PAGES below), each with
//     the sentence that gives its dates. Neither government keeps one list.
// All four are Crown copyright under the Open Government Licence v3.0, which
// allows reuse with the credit the page carries.
//
// No model is used. If a page cannot be read, has changed shape, or a date
// cannot be proved, nothing is published: last week's list stays up and the
// 16:00 check tells somebody.

const UK = { timeZone: "Europe/London" };
const UA = { "user-agent": "Mozilla/5.0 (compatible; CogentBot/1.0; farm grants check)" };
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

export const CREDIT =
  "Sources: GOV.UK (Defra and the Rural Payments Agency), GOV.WALES, the Scottish Government's Rural Payments and Services, and DAERA. Contains public sector information licensed under the Open Government Licence v3.0.";

export const ENGLAND_HUB = "https://www.gov.uk/guidance/funding-for-farmers";
export const WALES_DATES = "https://www.gov.wales/rural-schemes-application-dates";

/** One entry per title with a grants tracker. No entry, nothing runs. */
export const GRANTS = {
  "smart-farming-news": {
    free: 3, // schemes anyone can see: the three closing soonest
    soonDays: 42, // "closing soon" means within six weeks
    // Fewest open schemes each source must give, or its page has changed shape.
    fewest: { England: 6, Wales: 3, Scotland: 1, "Northern Ireland": 0 },
    fewestOpen: 12, // across the UK
  },
};

const KEYS = { run: "farm_grants_run" };

/** Saved per title in EngineSetting. scripts/farm-grants-trial.mjs swaps in a file. */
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
const DAY = 864e5;

/** "Monday 18 December 2026" style, from YYYY-MM-DD. */
export function longDate(iso) {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}
export function shortDate(iso) {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

// ---- reading pages ----

/** A government page, read politely. Exported so a trial can swap in saved files. */
export async function pageGet(url) {
  for (let go = 0; go < 3; go++) {
    let res;
    try {
      res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(30_000) });
    } catch {
      await wait(5000);
      continue;
    }
    if (res.ok) return res.text();
    if (res.status === 404 || res.status === 410) return null;
    await wait(8000);
  }
  throw new Error(`the page did not answer: ${url}`);
}

const decode = (s) =>
  s
    .replace(/&amp;/g, "&")
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/&#39;|&#x27;|&#039;|&rsquo;|&lsquo;/g, "’")
    .replace(/&quot;|&ldquo;|&rdquo;/g, '"')
    .replace(/&pound;/g, "£")
    .replace(/&ndash;/g, "–");

/** Visible text of an HTML fragment, one space between words. */
export const textOf = (html) =>
  decode(String(html).replace(/<abbr[^>]*>([\s\S]*?)<\/abbr>/g, "$1").replace(/<sup>3<\/sup>/g, "³").replace(/<br\s*\/?>/g, "\n").replace(/<[^>]+>/g, " "))
    .replace(/[ \t\r]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n+/g, "\n")
    .trim();
const flat = (s) => s.replace(/\s+/g, " ").trim();

// ---- dates ----

const DATE_RE = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)? (${MONTHS.join("|")}),? (20\\d\\d)\\b`, "i");
const MONTH_RE = new RegExp(`\\b(${MONTHS.join("|")}) (20\\d\\d)\\b`, "i");

/** The first full date in some words, as YYYY-MM-DD, or null. */
export function dateIn(words) {
  const m = String(words || "").match(DATE_RE);
  if (!m) return null;
  return `${m[3]}-${String(MONTHS.indexOf(m[2].toLowerCase()) + 1).padStart(2, "0")}-${m[1].padStart(2, "0")}`;
}
/** A month alone ("January 2027"), as YYYY-MM, or null. */
export function monthIn(words) {
  if (dateIn(words)) return null;
  const m = String(words || "").match(MONTH_RE);
  return m ? `${m[2]}-${String(MONTHS.indexOf(m[1].toLowerCase()) + 1).padStart(2, "0")}` : null;
}
const sayMonth = (ym) => `${MONTHS[Number(ym.slice(5)) - 1][0].toUpperCase()}${MONTHS[Number(ym.slice(5)) - 1].slice(1)} ${ym.slice(0, 4)}`;

// ---- England ----

const FIELD = /^(open|opened|opens|opening date|grant value|closing date|closes|deadline)$/i;

/** The boxed facts under a heading: [{label, value}], in order, and the box's own words. */
function exampleFields(html) {
  const fields = [];
  for (const line of textOf(html).split("\n")) {
    const m = line.match(/^([^:]{2,60}?)\s*:\s*(.*)$/);
    if (m) fields.push({ label: flat(m[1]), value: flat(m[2]) });
    else if (fields.length && fields[fields.length - 1].label.match(/grant value/i) && /^-|^between|^up to/i.test(line.trim())) fields[fields.length - 1].value += ` ${flat(line)}`;
    else if (line.trim()) fields.push({ label: "", value: flat(line) });
  }
  return fields;
}

const linkIn = (html) => {
  const m = String(html).match(/<a [^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
  return m ? { href: decode(m[1]), text: flat(textOf(m[2])) } : null;
};

/**
 * Every scheme on the England funding page, in page order:
 * { nation, name, opensText, closesText, value, url, proof }.
 * `body` is the page's HTML as GOV.UK's content API gives it.
 */
export function readEngland(body) {
  const items = [];
  const sections = body.split(/(?=<h[234][^>]*>)/);
  for (const sec of sections) {
    const head = sec.match(/^<h[234][^>]*>([\s\S]*?)<\/h[234]>/);
    if (!head) continue;
    const heading = flat(textOf(head[1])).replace(/^\d+\.\s*/, "");
    // The section as a run of blocks: paragraphs, lists and fact boxes.
    const blocks = sec.slice(head[0].length).match(/<div class="example">[\s\S]*?<\/div>|<p>[\s\S]*?<\/p>|<ul>[\s\S]*?<\/ul>/g) || [];
    blocks.forEach((b, i) => {
      if (!b.startsWith('<div class="example">')) return;
      const fields = exampleFields(b);
      const named = fields.find((f) => f.label && !FIELD.test(f.label));
      // Whose box this is: a bold name in the box, else the scheme the paragraph
      // before introduces ("The <a>Woodland management plan</a> offers..."),
      // else a scheme linked earlier in the section, else the heading.
      let name = named?.label || null;
      let link = null;
      const before = blocks.slice(0, i).reverse().filter((x) => !x.startsWith('<div class="example">'));
      const lastBox = blocks.slice(0, i).map((x) => x.startsWith('<div class="example">')).lastIndexOf(true);
      const own = blocks.slice(lastBox + 1, i).reverse();
      if (!name) {
        const intro = own.find((x) => x.startsWith("<p>") && /^<p>(The|You can apply to the) <a /.test(x));
        const l = intro && linkIn(intro);
        if (l && /scheme|grant|plan|fund|offer/i.test(l.text)) (name = l.text), (link = l.href);
      }
      if (!name) name = heading;
      if (!link) {
        const after = blocks.slice(i + 1).find((x) => !x.startsWith('<div class="example">') && linkIn(x) && /^https:\/\/www\.gov\.uk\//.test(linkIn(x).href));
        const prior = before.find((x) => linkIn(x) && /^https:\/\/www\.gov\.uk\//.test(linkIn(x).href));
        link = (after && linkIn(after).href) || (prior && linkIn(prior).href) || `${ENGLAND_HUB}#${(head[0].match(/id="([^"]+)"/) || [])[1] || ""}`;
      }
      const get = (re) => fields.find((f) => re.test(f.label))?.value || null;
      const loose = fields.find((f) => !f.label)?.value || null; // "SFI26 is closed for applications."
      // One line on what it is: the page's own first sentence about it.
      const describe = [...own.reverse(), ...blocks.slice(i + 1, i + 3)].find((x) => x.startsWith("<p>") && !/^<p>(Read|There are|Explore|Use |More information|Managing|<a )/.test(x) && flat(textOf(x)).length > 50);
      // A sentence that runs on into a list ("...in a way that:") says nothing alone.
      const first = describe ? flat(textOf(describe)).match(/^.*?[.:](\s|$)/)?.[0].trim() : null;
      const about = first && first.endsWith(".") ? first : null;
      items.push({
        nation: "England",
        about,
        name: (name[0].toUpperCase() + name.slice(1)).replace(/\s+\(([A-Z]{2,6})\)\s*grant$/, " ($1) grant"),
        opensText: get(/^(open|opened|opens|opening date)$/i),
        closesText: get(/^(closing date|closes|deadline)$/i) || (named ? named.value : null) || loose,
        value: (get(/^grant value$/i) || "").replace(/^\s*-\s*/, "").replace(/\s+-\s+/g, "; ").replace(/\.$/, "") || null,
        url: link,
        source: ENGLAND_HUB,
        proof: flat(textOf(b)),
      });
    });
  }
  return items;
}

// ---- Wales ----

/** Rows of the first table on the Welsh dates page (current and coming schemes). */
export function readWales(html) {
  const table = (html.match(/<table[\s\S]*?<\/table>/) || [])[0];
  if (!table) return [];
  const items = [];
  for (const tr of table.match(/<tr[\s\S]*?<\/tr>/g) || []) {
    const cells = (tr.match(/<t[hd][\s\S]*?<\/t[hd]>/g) || []).map((c) => flat(textOf(c)));
    if (cells.length < 3 || /^scheme$/i.test(cells[0])) continue;
    if (/^closed schemes/i.test(cells[0])) break;
    // "Organic Support 2027 available on SAF" is a claim on the annual form, not an application window.
    if (/available on SAF/i.test(cells[0])) continue;
    items.push({
      nation: "Wales",
      name: cells[0],
      opensText: cells[1] || null,
      closesText: cells[2] && cells[2] !== "-" ? cells[2] : null,
      value: null,
      url: WALES_DATES,
      source: WALES_DATES,
      proof: cells.join(" | "),
    });
  }
  return items;
}

/**
 * The Welsh table names schemes but links none. Where we know a scheme's own
 * page, the list links to it and, if the page still says so, gives its value.
 * A name not here, or a page that has gone, links to the dates table instead.
 * `about` is a line in our words from that page; dates always come from the table.
 */
export const WALES_EXTRA = {
  "woodland creation planning scheme": {
    url: "https://www.gov.wales/woodland-creation-planning-scheme-january-2026-rules-booklet-html",
    about: "Pays for a Registered Woodland Planner's plan for new woodland, which then qualifies for the Woodland Creation Grant.",
    value: /offers grants of (between £1,000 and £5,000)/,
  },
  "horticulture start up": {
    url: "https://www.gov.wales/small-grants-horticulture-start-window-5-general-guidance-html",
    about: "For people setting up a new commercial horticulture business.",
    value: /The grant available for each applicant is (£[\d,]+)/,
  },
  "capital production and efficiency": {
    url: "https://www.gov.wales/sfs-optional-capital-production-and-efficiency-general-guidance-html",
    about: "Equipment and machinery that improve efficiency, animal health and welfare, resource use or safety.",
    value: /maximum grant award per Customer Reference Number \(CRN\) per financial year: (£[\d,]+)/,
    valueSay: (v) => `up to ${v} a year per business, at up to 40% of costs`,
  },
  "infrastructure and equipment": {
    url: "https://www.gov.wales/infrastructure-and-equipment-general-guidance-html",
    about: "Larger farmyard investments for nutrient management, pollution and biosecurity, such as slurry stores and covered manure stores.",
    value: /(The maximum grant award is £[\d,]+ per application\. The minimum grant award is £[\d,]+ per application)/,
    valueSay: (v) => {
      const [max, min] = v.match(/£[\d,]+/g);
      return `between ${min} and ${max} per application`;
    },
  },
  "small infrastructure": {
    url: "https://www.gov.wales/sfs-optional-small-infrastructure-general-guidance",
    about: "Small-scale farmyard work, mainly roofing to keep clean and dirty water apart.",
  },
  "habitat review – request for enhanced habitat management (sfs only)": {
    url: "https://www.gov.wales/sfs-optional-habitat-review-general-guidance-html",
    about: "A Field Support Officer visits and draws up a five-year habitat plan, which then unlocks habitat grants. Sustainable Farming Scheme members only.",
  },
  "temporary habitat creation": {
    url: "https://www.gov.wales/sfs-optional-temporary-habitat-creation-general-guidance",
    about: "Payments per hectare for temporary habitat on improved land, above the scheme's 10% habitat requirement.",
  },
};

/** Welsh rows with their own page and value where we have them. `pages` maps URL to HTML (null if gone). */
export function enrichWales(items, pages = {}) {
  return items.map((x) => {
    const extra = WALES_EXTRA[x.name.toLowerCase()];
    if (!extra || !pages[extra.url]) return x;
    const text = flat(textOf(pages[extra.url]));
    const m = extra.value && text.match(extra.value);
    return { ...x, url: extra.url, about: extra.about, value: m ? (extra.valueSay ? extra.valueSay(m[1]) : m[1]) : null, valueProof: m ? m[0] : null };
  });
}

// ---- Scotland and Northern Ireland: one page each ----

/**
 * Schemes with a page of their own. `opens` and `closes` are the words on the
 * page to find (a regular expression whose first group is the date words); the
 * sentence that holds them is kept as the proof. A page that no longer carries
 * the words is a fault, not a guess.
 */
export const PAGES = [];

/** The sentence of `text` that contains a match for `re`, and the match's first group. */
function sentenceWith(text, re) {
  const m = text.match(re);
  if (!m) return null;
  const at = m.index;
  const start = Math.max(text.lastIndexOf(". ", at) + 2, text.lastIndexOf("\n", at) + 1, 0);
  let end = text.indexOf(". ", at + m[0].length);
  const nl = text.indexOf("\n", at + m[0].length);
  if (end < 0 || (nl >= 0 && nl < end)) end = nl < 0 ? text.length : nl;
  else end += 1;
  return { words: flat(m[1] ?? m[0]), sentence: flat(text.slice(start, end)) };
}

export function readPage(p, html) {
  const text = textOf(html);
  const opens = p.opens ? sentenceWith(text, p.opens) : null;
  const closes = p.closes ? sentenceWith(text, p.closes) : null;
  if ((p.opens && !opens) || (p.closes && !closes)) return { fault: `${p.name}: the dates are no longer where they were on ${p.url}` };
  const value = p.value ? sentenceWith(text, p.value) : null;
  return {
    nation: p.nation,
    name: p.name,
    opensText: opens?.words || p.opensFixed || null,
    closesText: closes?.words || p.closesFixed || null,
    value: value?.words || p.valueFixed || null,
    about: p.about || null,
    url: p.link || p.url,
    source: p.url,
    proof: [opens?.sentence, closes?.sentence].filter(Boolean).filter((s, i, a) => a.indexOf(s) === i).join(" … "),
  };
}

// ---- the edition ----

const ANYTIME = /any ?time|all year|throughout the (financial )?year|no specific application windows|rolling/i;
const CLOSED = /\bclosed\b|has closed|now closed/i;
const NOT_A_DEADLINE = /projects must end|must be (completed|claimed)|claim/i;

/** Where a scheme stands today, from its official words alone. */
export function classify(item, today) {
  const opens = dateIn(item.opensText);
  const opensMonth = monthIn(item.opensText);
  const closesWords = item.closesText || "";
  const closes = NOT_A_DEADLINE.test(closesWords) ? null : dateIn(closesWords);
  let status;
  if (CLOSED.test(closesWords) && !closes) status = "closed";
  else if (closes && closes < today) status = "closed";
  else if ((opens && opens > today) || (opensMonth && opensMonth > today.slice(0, 7))) status = "opening";
  else status = "open";
  const days = closes ? Math.round((Date.parse(closes) - Date.parse(today)) / DAY) : null;
  let when;
  if (status === "closed") when = "Closed";
  else if (closes) when = `Closes ${shortDate(closes)}${/(\d{1,2}(?:[.:]\d\d)?\s?(?:am|pm)|midnight|noon)/i.test(closesWords) ? `, ${closesWords.match(/(\d{1,2}(?:[.:]\d\d)?\s?(?:am|pm)|midnight|noon)/i)[1]}` : ""}`;
  else if (ANYTIME.test(`${item.opensText} ${closesWords}`)) when = "Open all year";
  else if (status === "opening") when = "No closing date published yet";
  else when = "No closing date published";
  const opensSay = opens ? shortDate(opens) : opensMonth ? sayMonth(opensMonth) : null;
  return { ...item, status, opens, opensMonth, closes, days, when, opensSay, note: NOT_A_DEADLINE.test(closesWords) ? closesWords : null };
}

const ORDER = ["England", "Scotland", "Wales", "Northern Ireland"];
const byClose = (a, b) => (a.closes || "9999") .localeCompare(b.closes || "9999") || a.name.localeCompare(b.name);

/**
 * The edition from what was read. Pure, so the trial and the checks run the same
 * code. `got` is { england, wales, pages: [{p, html}], checks: {url: html} }.
 */
export function buildEdition(got, cfg, { built = new Date(), last = null } = {}) {
  const today = ukIso(built);
  const faults = [];
  const better = got.better || {};
  const read = [
    ...readEngland(got.england).map((x) => (better[x.name] ? { ...x, url: better[x.name] } : x)),
    ...enrichWales(readWales(got.wales), got.walesPages),
    ...got.pages.map(({ p, html }) => {
      const r = readPage(p, html);
      if (r.fault) faults.push(r.fault);
      return r.fault ? null : r;
    }),
  ].filter(Boolean);

  const all = read.map((x) => classify(x, today));
  for (const x of all) x.id = `${x.nation}:${x.name}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

  const open = all.filter((x) => x.status === "open").sort(byClose);
  const opening = all.filter((x) => x.status === "opening").sort((a, b) => (a.opens || `${a.opensMonth}-99`).localeCompare(b.opens || `${b.opensMonth}-99`));
  const closed = all.filter((x) => x.status === "closed");

  // What changed since the last edition, by name.
  const was = new Set((last?.open || []).map((x) => x.id));
  const wasAll = new Set([...(last?.open || []), ...(last?.opening || [])].map((x) => x.id));
  const fresh = last ? open.filter((x) => !was.has(x.id)) : [];
  const gone = last ? (last.open || []).filter((x) => !open.some((y) => y.id === x.id)) : [];

  const soon = open.filter((x) => x.days !== null && x.days <= cfg.soonDays);
  const edition = {
    built: built.toISOString(),
    today,
    label: `Week of ${shortDate(today)}`,
    counts: Object.fromEntries(ORDER.map((n) => [n, open.filter((x) => x.nation === n).length])),
    open,
    opening,
    closedCount: closed.length,
    soon: soon.map((x) => x.id),
    free: open.filter((x) => x.closes).slice(0, cfg.free).map((x) => x.id),
    fresh: fresh.map((x) => x.id),
    gone: gone.map((x) => ({ id: x.id, name: x.name, nation: x.nation })),
    newSinceLast: Boolean(last),
    faults,
    sources: [
      { label: "GOV.UK: Funding for farmers, growers and land managers", url: ENGLAND_HUB },
      { label: "GOV.WALES: Rural schemes application dates", url: WALES_DATES },
      ...got.pages.map(({ p }) => ({ label: p.sourceLabel || p.name, url: p.url })),
    ].filter((s, i, a) => a.findIndex((t) => t.url === s.url) === i),
    credit: CREDIT,
  };
  edition.summary = summarise(edition, open);
  edition.checks = crossCheck(open, got.checks || {});
  return edition;
}

/** The plain words at the top of the page, written from the edition's own figures. */
export function summarise(e, open) {
  const lines = [];
  const n = e.open.length;
  const parts = ORDER.filter((x) => e.counts[x]).map((x) => `${e.counts[x]} in ${x}`);
  lines.push(`${n} farm grants and schemes are open to new applications across the UK this week: ${parts.join(", ")}.`);
  const first = open.find((x) => x.closes);
  if (first) lines.push(`The next to close is ${first.name} (${first.nation}) on ${shortDate(first.closes)}.`);
  const soon = e.soon.length;
  if (soon) lines.push(`${soon} close within the next six weeks.`);
  if (e.newSinceLast) {
    if (e.fresh.length) lines.push(`New since last week: ${open.filter((x) => e.fresh.includes(x.id)).map((x) => `${x.name} (${x.nation})`).join(", ")}.`);
    if (e.gone.length) lines.push(`No longer open: ${e.gone.map((x) => `${x.name} (${x.nation})`).join(", ")}.`);
  }
  if (e.opening.length) lines.push(`${e.opening.length} more have a published opening date ahead.`);
  return lines;
}

/**
 * A scheme with a closing date is read again on its own GOV.UK page: the same
 * date must be there. `checks` maps the scheme's URL to that page's text.
 */
function crossCheck(open, checks) {
  const out = [];
  for (const x of open) {
    if (!x.closes || x.nation !== "England") continue;
    const page = checks[x.url];
    if (page === undefined) continue;
    const words = shortDate(x.closes);
    out.push({ id: x.id, url: x.url, ok: Boolean(page && flat(page).includes(words)) });
  }
  return out;
}

/** Every number in the summary must be one the edition can show. */
export function summaryFault(e) {
  const allowed = new Set([String(e.open.length), String(e.soon.length), String(e.opening.length), ...Object.values(e.counts).map(String)]);
  for (const x of [...e.open, ...e.opening]) for (const n of `${x.name} ${x.closes ? shortDate(x.closes) : ""}`.match(/\d+(?:,\d{3})*/g) || []) allowed.add(n);
  for (const g of e.gone) for (const n of g.name.match(/\d+/g) || []) allowed.add(n);
  for (const line of e.summary) {
    for (const n of line.match(/\d+(?:,\d{3})*/g) || []) if (!allowed.has(n)) return `the summary says ${n}, which is not in the list: "${line}"`;
  }
  return "";
}

/** Why an edition must not go out, or "". */
export function editionFault(e, cfg) {
  if (e.faults.length) return e.faults[0];
  for (const [nation, least] of Object.entries(cfg.fewest)) {
    if ((e.counts[nation] || 0) < least) return `only ${e.counts[nation] || 0} open schemes read for ${nation}; its page may have changed shape`;
  }
  if (e.open.length < cfg.fewestOpen) return `only ${e.open.length} open schemes across the UK`;
  if (new Set(e.open.map((x) => x.id)).size !== e.open.length) return "a scheme is listed twice";
  for (const x of e.open) {
    if (!x.name || x.name.length > 140) return `a scheme has no proper name (${x.url})`;
    if (!/^https:\/\/(www\.)?(gov\.uk|gov\.wales|ruralpayments\.org|gov\.scot|forestry\.gov\.scot|daera-ni\.gov\.uk|nidirect\.gov\.uk)\//.test(x.url)) return `${x.name}: the link is not a government page (${x.url})`;
    if (!x.proof) return `${x.name}: no official words kept to prove it`;
    if (x.closes && x.closes < e.today) return `${x.name} closed on ${x.closes} but is listed as open`;
    if (x.closesText && !x.closes && !x.note && !CLOSED.test(x.closesText) && !ANYTIME.test(x.closesText)) return `${x.name}: cannot read the closing date "${x.closesText}"`;
  }
  const bad = e.checks.find((c) => !c.ok);
  if (bad) return `${bad.id}: its own page (${bad.url}) does not give the same closing date as the funding list`;
  if (e.free.length < 1 || e.open.length < e.free.length + 5) return "too few schemes to keep any behind the sign-up";
  return summaryFault(e);
}

// ---- fetching ----

/** The GOV.UK content API's JSON for a page, from its www.gov.uk address. */
const contentApi = (url) => url.replace("https://www.gov.uk/", "https://www.gov.uk/api/content/").replace(/#.*$/, "");

/** Text of a GOV.UK page through the content API: body, parts and attachments' titles. */
export function govukText(json) {
  const j = JSON.parse(json);
  const d = j.details || {};
  let b = d.body || "";
  if (Array.isArray(b)) b = b.map((x) => x.content).join(" ");
  if (d.parts) b += d.parts.map((x) => x.body).join(" ");
  return textOf(b);
}

/** Everything one edition needs, as raw page text. Nothing here is interpreted. */
export async function fetchAll(get, { progress = async () => {} } = {}) {
  await progress("reading the GOV.UK funding page");
  const hubJson = await get(contentApi(ENGLAND_HUB));
  if (!hubJson) throw new Error(`the England funding page has gone: ${ENGLAND_HUB}`);
  const hub = JSON.parse(hubJson);
  const england = hub.details?.body;
  if (!england) throw new Error("the England funding page came back with no body");

  await progress("reading the Welsh application dates");
  const wales = await get(WALES_DATES);
  if (!wales) throw new Error(`the Welsh dates page has gone: ${WALES_DATES}`);

  const pages = [];
  for (const p of PAGES) {
    await wait(p.gap || 1500);
    const html = await get(p.url);
    if (!html) throw new Error(`${p.name}: its page has gone: ${p.url}`);
    pages.push({ p, html });
  }

  // The Welsh schemes' own pages, for their links and values.
  const walesPages = {};
  for (const x of readWales(wales)) {
    const extra = WALES_EXTRA[x.name.toLowerCase()];
    if (!extra || extra.url in walesPages) continue;
    await wait(1000);
    walesPages[extra.url] = await get(extra.url).catch(() => null);
  }

  // Each English scheme with a closing date, on its own page: the GOV.UK page
  // whose title is the scheme's name if there is one (the funding list often
  // links a collection), else the page the list links. The date must be there too.
  await progress("checking English closing dates on each scheme's own page");
  const checks = {};
  const better = {};
  const today = ukIso(new Date());
  for (const x of readEngland(england).map((i) => classify(i, today))) {
    if (x.status !== "open" || !x.closes) continue;
    await wait(1000);
    const found = await get(`https://www.gov.uk/api/search.json?q=${encodeURIComponent(x.name)}&count=10&fields=title,link`).catch(() => null);
    const hit = found && JSON.parse(found).results?.find((r) => flat(r.title).toLowerCase() === x.name.toLowerCase() && r.link?.startsWith("/"));
    const url = hit ? `https://www.gov.uk${hit.link}` : x.url;
    if (hit) better[x.name] = url;
    if (!/^https:\/\/www\.gov\.uk\//.test(url) || url in checks) continue;
    await wait(1000);
    const json = await get(contentApi(url));
    checks[url] = json ? govukText(json) : null;
  }
  return { england, englandUpdated: hub.public_updated_at, wales, walesPages, pages, checks, better, read: today };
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
  if (!res.ok || !body?.ok) throw new Error(`the site refused the grants list: ${res.status} ${body?.message || ""}`.trim());
  return body;
}

export const publishTo = (wp) => (edition) => loadEdition(wp, edition);

/** Monday's date (UK) of the week `now` falls in. */
export const weekOf = (now = new Date()) => {
  const d = new Date(`${ukIso(now)}T12:00:00Z`);
  const back = (d.getUTCDay() + 6) % 7;
  return new Date(d.getTime() - back * DAY).toISOString().slice(0, 10);
};

/**
 * Build, check and publish this week's list, once a week. `publish` is passed in
 * so a trial can stop short of the site.
 */
export async function runGrants(site, cfg, store, { get = pageGet, now = new Date(), publish, progress = async () => {} }) {
  const run = (await store.get("run")) || {};
  const week = weekOf(now);
  const today = ukIso(now);
  if (run.done === week) return { done: true, week, summary: `Farm grants: this week's list is up (${run.open} open)` };
  if (run.tried === today && run.fault) return { done: false, week, summary: `Farm grants held back: ${run.fault}` };

  const got = await fetchAll(get, { progress });
  await progress("building the list");
  const edition = buildEdition(got, cfg, { built: now, last: run.last || null });
  const fault = editionFault(edition, cfg);
  if (fault) {
    await store.set("run", { ...run, week, tried: today, fault });
    throw new Error(`Farm grants list not published: ${fault}. Last week's list is still on the site.`);
  }

  await progress("publishing");
  const out = await publish(edition);
  const last = { open: edition.open.map((x) => ({ id: x.id })), opening: edition.opening.map((x) => ({ id: x.id })) };
  await store.set("run", { week, done: week, published: today, tried: today, open: edition.open.length, link: out?.link || "", last });
  return { done: true, week, summary: `Farm grants published: ${edition.open.length} open, ${edition.soon.length} closing within six weeks` };
}

/** Whether this week's list is overdue, for the 16:00 Monday check. */
export function overdue(run, now = new Date()) {
  const week = weekOf(now);
  if (run?.done === week) return "";
  return run?.week === week && run.fault ? run.fault : "this week's list has not been published";
}
