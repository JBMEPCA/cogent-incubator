import FIRST from "./retail-pay-first.json" with { type: "json" };
import { agreed, daysOld, figures, fold, nthDay, question, twice, ukIso } from "./watched-list";

// The Shop Floor Pay Tracker on Retail Business Magazine: what big UK retailers
// pay store staff by the hour (lib/watched-list.js).
// A pay rise arrives as a new announcement, not a change to an old page, so each
// month every retailer is also looked up by a web search. The first list, 21 Dec
// 2026, was made by hand: retail-business-magazine-website/shop-floor-pay/.

const TRADE = ["grocerygazette.co.uk", "retailtimes.co.uk", "retail-systems.com", "fashionunited.uk", "usdaw.org.uk", "gmb.org.uk", "thenews.coop", "talkingretail.com", "conveniencestore.co.uk", "theindustry.fashion", "fashionnetwork.com", "gov.uk"];
// Asked us not to, bars commercial or automated use, or only repeats other people's figures.
const NEVER = ["retailgazette.co.uk", "aldi.co.uk", "aldirecruitment.co.uk", "indeed.com", "glassdoor.co.uk", "glassdoor.com", "breakroom.cc", "reed.co.uk", "totaljobs.com", "adzuna.co.uk", "jooble.org", "linkedin.com", "payscale.com", "talent.com", "jobted.co.uk", "drapersonline.com", "retail-week.com", "thegrocer.co.uk", "personneltoday.com", "employeebenefits.co.uk", "theretailbulletin.com", "wikipedia.org", "findajob.dwp.gov.uk", "tjx.com", "costco.co.uk", "bmstores.co.uk", "hobbycraft.co.uk", "ikea.com", "dfs.co.uk", "toolstation.com", "wickes.co.uk", "uniqlo.com", "decathlon.co.uk", "jdsports.co.uk", "reddit.com", "facebook.com", "tiktok.com", "youtube.com"];
const OWN = { "m&s": ["corporate.marksandspencer.com", "jobs.marksandspencer.com"], morrisons: ["morrisons-corporate.com", "morrisons.jobs"], waitrose: ["johnlewispartnership.co.uk", "johnlewispartnership.media"], "john lewis": ["johnlewispartnership.co.uk", "johnlewispartnership.media"], argos: ["corporate.sainsburys.co.uk"], primark: ["corporate.primark.com", "careers.primark.com"], asda: ["corporate.asda.com", "asda.jobs"], lidl: ["corporate.lidl.co.uk", "careers.lidl.co.uk"], tesco: ["tescoplc.com", "careers.tesco.com"], "b&q": ["kingfisher.com", "bandqcareers.com"] };
const host = (u) => new URL(u).hostname.replace(/^www\./, "");
const SPARE_A_MONTH = 6;
const MONTHS = { january: "01", february: "02", march: "03", april: "04", may: "05", june: "06", july: "07", august: "08", september: "09", october: "10", november: "11", december: "12" };

const isDate = (v) => /^20\d\d-\d\d(-\d\d)?$/.test(v);
const begun = (v, now) => (v.length > 7 ? v <= ukIso(now) : v <= ukIso(now).slice(0, 7));

const FIELDS = {
  rate: { num: true, ask: "pounds an hour paid NOW to ordinary store staff (sales, customer or store assistants) aged 21 or over outside London" },
  london: { num: true, ask: "the same job's London or M25 rate now" },
  from: { ask: 'the date the rate paid now started, as YYYY-MM-DD, or YYYY-MM when only the month is given. Leave out if not stated' },
  future: { num: true, ask: "a new rate outside London announced for a date still to come" },
  futureLondon: { num: true, ask: "the new London or M25 rate announced for a date still to come" },
  futureFrom: { ask: "the date the announced rate starts, YYYY-MM-DD or YYYY-MM" },
};

/** Retailers whose own careers site lists its live adverts: read those, no search needed. */
const CAREERS = {
  Farmfoods: ["https://jobs.farmfoods.co.uk/sitemap/jobs", /(\/job\/\d+)/g, /per hour retail assistant/],
  Booths: ["https://www.boothsjobs.co.uk/jobs", /href="([^"#?]*\/job\/customer-assistant[^"#?]*)"/g],
  "Co-op": ["https://jobs.coop.co.uk/business/custom_fields.customerteammember/customer%2520team%2520member/22964/5", /href="([^"#?]*\/job\/[^"/]+\/customer-team-member\/[^"#?]*)"/g],
  Greggs: ["https://careerssearch.greggs.co.uk/jobs", /href="([^"#?]*\/job\/Team-Member\/\d+)"/g],
  "Lincolnshire Co-op": ["https://careers.lincolnshire.coop/vacancies/", /href="([^"#?]*\/customer-services?-assistant[^"#?]*)"/g],
  OurCoop: ["https://www.careers.coop/vacancies/", /href="([^"#?]*\/customer-services-assistant\.html)"/g],
  "East of England Co-op": ["https://makeadifference.eastofengland.coop/jobs", /href="([^"#?]*\/Customer-Service-Assistant[^"#?]*)"/g],
  Poundland: ["https://search.poundlanddealzcareers.com/vacancies/", /href="((?:[^"#?]*\/)?\d+\/(?:sales|store)-assistant[^"#?]*)"/g],
  Dunelm: ["https://www.dunelmcareers.com/vacancies/", /href="((?:[^"#?]*\/)?\d+\/(?:sales|store|retail)-(?:assistant|colleague|consultant)[^"#?]*)"/g],
  Lush: ["https://lush.pinpointhq.com/en/postings/", /"title":"[^"]*(?:Sales|Retail|Shop) Assistant[^"]*","url":"([^"]+)"/gi],
  "Mountain Warehouse": ["https://careers.mountaingroup.com/en/postings/", /"title":"[^"]*(?:Sales|Retail|Store) Assistant[^"]*","url":"([^"]+)"/gi],
};
const ADVERTS = 3;
const OPENED = 14; // where the list does not say which job is which, how many to open

async function adverts(retailer, read) {
  const [list, link, kind] = CAREERS[retailer] || [];
  if (!list) return null;
  const got = await read(list);
  if (!got.html) return null;
  const found = [...new Set([...got.html.matchAll(link)].map((m) => new URL(m[1].replace(/&amp;/g, "&"), list).href))];
  if (!kind) return found.length ? found.slice(0, ADVERTS) : null;
  const right = [];
  const step = Math.max(1, Math.floor(found.length / OPENED));
  for (let n = 0; n < found.length && n < OPENED * step && right.length < ADVERTS; n += step) {
    const one = await read(found[n]);
    if (one.page && kind.test(one.page.text) && /£\s?1\d\.\d\d/.test(one.page.text)) right.push(found[n]);
  }
  return right.length ? right : null;
}

/** The retailer's everyday name, as a page would write it. */
const calls = (name) => {
  const n = fold(name).replace(/ \(.*\)/, "");
  return { "m&s": /m&s|marks (and|&) spencer/, "co-op": /co-?op/, ourcoop: /our ?co-?op|central co-?op/, "b&q": /b&q|kingfisher/, "john lewis": /john lewis/ }[n] || new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/'/g, "'?")}\\b`);
};

function fault(f, v, quote, page, was) {
  const q = fold(quote);
  if (f === "from" || f === "futureFrom") {
    if (!isDate(v)) return "not a date";
    const month = Object.keys(MONTHS).find((m) => MONTHS[m] === v.slice(5, 7));
    return q.includes(month.slice(0, 3)) || q.includes(`/${v.slice(5, 7)}/`) ? "" : "quote does not give that month";
  }
  if (f === "discount" || f === "paidBreaks" || f === "ages") return "";
  if (v < 10 || v > (/london/i.test(f) ? 30 : 25)) return "out of range";
  if (/up to £|manager|supervisor|warehouse|driver|average|per (day|year)|£\s?[\d.]+\s*(-|to)\s*£\s?[\d.]+ (an|per) hour depending/.test(q)) return "not the ordinary store rate";
  if (/london/i.test(f) && !/london|m25/.test(q)) return "quote does not mention London";
  if (was && (v < was || v > was * 1.15)) return `£${was} to £${v} is not a believable rise`;
  return "";
}

/** A search's pages, kept only when they are the retailer's own or a trade title's, and name it. */
const usable = (item, pages, own) =>
  pages.filter((p) => {
    const h = host(p.url);
    const named = calls(item.row.retailer).test(p.text);
    return named && (own.has(h) || TRADE.some((d) => h === d || h.endsWith(`.${d}`)) || h.replace(/[^a-z]/g, "").includes(fold(item.row.retailer).replace(/[^a-z]/g, "").slice(0, 8)));
  });

export const RETAIL = {
  name: "Shop Floor Pay Tracker",
  bot: "RetailPayCheck",
  slug: "retail-business-magazine",
  path: "retail/v1/shop-floor-pay",
  due: nthDay("Tue", 2),
  first: () => FIRST,
  known: FIRST.known,
  never: NEVER,
  near: /£\s?\d+\.\d|per hour|an hour/,
  freeCount: 3,
  fewest: 20, // the page itself refuses fewer
  like: (r, was) => r.sector === was.sector,
  likeness: (r) => ({ sector: r.sector }),
  about: (i) => `Retailer: ${i.row.retailer}. Sector: ${i.row.sector}.`,
  rules: `You read web pages and find what one UK retailer pays ordinary store staff by the hour.

Only the retailer's own figure, for that retailer: its announcement, its careers page, its own live job advert, or its announcement as reported by a trade title or a union. Basic hourly pay for ages 21 and over. Never use: an average, "up to", a range with no rule, a yearly salary, a supervisor, manager, driver, bakery, warehouse or office role, another company's rate, a night premium, or a rate that includes holiday pay or paid breaks. 

Dates: compare each start date with today's date. A rate whose start date has passed, in an announcement less than 15 months old, IS the rate paid now: give it as rate, with its start date in from, even when the page was written beforehand and says "will". Use the latest one that has started. A rate whose start date is still to come goes in future, never in rate. Leave out anything older than 15 months. When a page covers several companies or jobs, use only the words about this retailer's store staff.`,
  fields: {
    ...FIELDS,
    previous: { num: true, ask: "the UK rate paid just before the present one" },
    discount: { ask: 'staff discount as a percentage, e.g. "15%"' },
    paidBreaks: { ask: '"yes" if breaks are paid' },
    ages: { ask: "rates for younger staff" },
  },
  fault,

  /** An announcement stands until the next one. A job advert is only good while it is fresh. */
  carryDays: (i) => (/advert/.test(i.row.source) ? 80 : 420),

  /** An announced rate becomes the rate on its day. */
  age(i, now) {
    const { future, futureLondon, futureFrom, rate, ...rest } = i.facts;
    if (!future || !futureFrom || !begun(futureFrom.v, now)) return i;
    const facts = { ...rest, rate: future, from: futureFrom, previous: rate };
    if (futureLondon) facts.london = futureLondon;
    else delete facts.london;
    return { ...i, facts, row: { ...i.row, url: future.url || i.row.url, note: /^rises to £/i.test(i.row.note) ? "" : i.row.note } };
  },

  async looks(items, { now, read }) {
    const month = new Date(now).toLocaleDateString("en-GB", { month: "long", year: "numeric" });
    const ask = (i) => `Today is ${ukIso(now)}. Find ${i.row.retailer}'s current hourly pay for UK store staff${i.facts.rate ? ` (it was £${i.facts.rate.v.toFixed(2)}${i.facts.from ? ` from ${i.facts.from.v}` : ""})` : ""}. Best: a pay rise announced in the last few months, on its newsroom or in trade news. Otherwise a live store assistant job advert on its own careers site that states pounds per hour. Search for: ${i.row.retailer} UK store staff hourly pay rise ${month}`;
    const looks = await Promise.all(
      items.map(async (i) => {
        const urls = await adverts(i.k, read);
        return urls ? { k: i.k, urls } : { k: i.k, ask: ask(i) };
      })
    );
    // A few of the names that published no clear rate in December, in turn.
    const n = new Date(now).getMonth() * SPARE_A_MONTH;
    const spare = FIRST.skipped.filter((s) => !items.some((i) => i.k === s.retailer));
    for (let j = 0; j < Math.min(SPARE_A_MONTH, spare.length); j++) {
      const s = spare[(n + j) % spare.length];
      const row = { retailer: s.retailer, sector: sectorOf(s.sector), role: "", source: "", url: "", note: "" };
      looks.push({ k: `new:${s.retailer}`, fresh: { k: s.retailer, pages: [], read: ukIso(now), facts: {}, row }, ask: ask({ row, facts: {} }) });
    }
    return looks;
  },

  async learn(look, pages, { think, now, items }) {
    const item = look.fresh || items.find((i) => i.k === look.k);
    const own = new Set([...item.pages.map(host).filter((h) => !TRADE.includes(h) && !NEVER.includes(h)), ...(OWN[fold(item.row.retailer)] || [])]);
    const good = usable(item, pages, own);
    if (!good.length) return { nothing: `no page of its own or from the trade press (${pages.map((p) => host(p.url)).join(", ")})` };
    const q = question(this, this.about(item), FIELDS, good);
    const { facts: got, left } = agreed(await twice(think, q.system, q.user), good, FIELDS, (f, v, quote, page) => fault(f, v, quote, page, 0));
    const was = item.facts;
    const day = ukIso(now);

    // A job advert, or a page with no date of its own, only counts when it is the retailer's.
    const ownPage = (x) => x && !TRADE.includes(host(x.url));
    const source = (x) => (ownPage(x) ? (/job|career|vacanc|posting/.test(x.url) ? "its job advert" : "its newsroom") : /usdaw|gmb/.test(x.url) ? "union" : "its announcement, as reported");
    if (got.rate && got.from && !begun(got.from.v, now) && !got.future) {
      got.future = got.rate;
      got.futureFrom = got.from;
      if (got.london) got.futureLondon = got.london;
      delete got.rate;
      delete got.from;
      delete got.london;
    }
    // A rate from one shop's advert may be a London one, unless other shops pay it too.
    if (got.rate && /its job advert/.test(source(got.rate))) {
      const on = good.filter((p) => figures(p.text).includes(got.rate.v));
      const text = good.find((p) => p.url === got.rate.url)?.text || "";
      const at = text.indexOf(fold(got.rate.q));
      if (on.length < 2 && /london|m25/.test(text.slice(Math.max(0, at - 500), at + 500))) delete got.rate;
    }
    if (got.london && got.rate && got.london.v < got.rate.v) delete got.london;

    const next = { ...item, facts: { ...was }, row: { ...item.row } };
    const say = [];
    if (got.rate) {
      const dated = got.from && begun(got.from.v, now) && daysOld(`${got.from.v}-01`.slice(0, 10), now) < 400;
      const higher = !was.rate || got.rate.v > was.rate.v;
      const newer = dated && (!was.from || got.from.v.slice(0, 7) > was.from.v.slice(0, 7));
      const believable = !was.rate || got.rate.v <= was.rate.v * 1.15;
      if (higher && believable && (ownPage(got.rate) ? dated || /its job advert/.test(source(got.rate)) : newer || (!was.rate && dated))) {
        if (was.rate) next.facts.previous = was.rate;
        next.facts.rate = got.rate;
        delete next.facts.from;
        delete next.facts.london;
        delete next.facts.ages;
        if (dated) next.facts.from = got.from;
        if (got.london) next.facts.london = got.london;
        next.row = { ...next.row, url: got.rate.url, source: source(got.rate), role: next.row.role || "store assistants", note: "" };
        say.push(`rate ${was.rate ? `£${was.rate.v} to ` : ""}£${got.rate.v}`);
      } else if (was.rate && got.rate.v === was.rate.v && ownPage(got.rate) && /advert/.test(item.row.source)) {
        // The same rate on a live advert: good for another month.
        next.facts.rate = got.rate;
        next.row.url = got.rate.url;
        say.push(`still £${got.rate.v}, on a live advert`);
      }
    }
    const base = next.facts.rate?.v;
    if (got.future && got.futureFrom && !begun(got.futureFrom.v, now) && base && got.future.v > base && got.future.v <= base * 1.15 && got.future.v !== was.future?.v) {
      next.facts.future = got.future;
      next.facts.futureFrom = got.futureFrom;
      if (got.futureLondon && got.futureLondon.v > got.future.v) next.facts.futureLondon = got.futureLondon;
      else delete next.facts.futureLondon;
      say.push(`£${got.future.v} from ${got.futureFrom.v}`);
    }
    if (!say.length) return { nothing: `nothing new (${Object.entries(got).map(([f, x]) => `${f} ${x.v}`).join(", ") || Object.values(left).join("; ") || "no rate on the pages"})` };
    next.pages = [...new Set(Object.values(next.facts).map((x) => x.url).filter(Boolean))];
    next.read = day;
    return look.fresh ? { found: [next], what: say.join(", ") } : { item: next, what: say.join(", ") };
  },

  whole(i, now) {
    const { rate, from } = i.facts;
    if (!rate) return "no current rate a page proves";
    if (from && daysOld(`${from.v}-01`.slice(0, 10), now) > 420) return "its last rate is over a year old";
    return "";
  },
  row(i) {
    const v = (f, none) => i.facts[f]?.v ?? none;
    const london = v("london", 0);
    return {
      ...i.row,
      rate: v("rate", 0),
      london: london >= v("rate", 0) ? london : 0,
      ages: v("ages", []),
      from: v("from", ""),
      previous: v("previous", 0),
      future: v("future", 0),
      futureLondon: v("futureLondon", 0),
      futureFrom: v("future", 0) ? v("futureFrom", "") : "",
      discount: v("discount", ""),
      paidBreaks: Boolean(v("paidBreaks", false)),
      read: i.read,
    };
  },
  wrong(rows, { report }) {
    if (report.updated.filter((u) => / to £/.test(u)).length > 20) return "nearly every rate moved at once, which looks like a misreading";
    return "";
  },

  /** The legal minimum, from GOV.UK, and nobody listed below it. */
  async extra({ read, last, items, rows, now }) {
    const got = await read("https://www.gov.uk/national-minimum-wage-rates");
    const minimum = got.page ? wages(got.page.text, now) : null;
    if (!minimum) return { fault: "the legal minimum could not be read on GOV.UK" };
    if (minimum.now < last.minimum.now || minimum.now > last.minimum.now * 1.15) return { fault: `GOV.UK's minimum read as £${minimum.now}, after £${last.minimum.now}` };
    const low = rows.filter((r) => r.rate < minimum.now).map((r) => r.k);
    if (low.length) {
      // The law has overtaken the rate, so the rate must have changed and we have not seen it.
      rows.splice(0, rows.length, ...rows.filter((r) => !low.includes(r.k)));
      if (rows.length < 20) return { fault: `${low.length} listed rates are below the new legal minimum and no new rate was found for them` };
      if (rows.filter((r) => r.free).length < 3) for (const r of rows) if (rows.filter((x) => x.free).length < 3 && !r.free) r.free = true;
    }
    return { top: { looked: Math.max(last.looked, items.length), minimum }, keep: { looked: last.looked, minimum } };
  },
};

/** GOV.UK's table: "april 2026 £12.71 £10.85 £8 £8". Next is only there once it is announced. */
export function wages(text, now) {
  const rows = [...text.matchAll(/april (20\d\d)(?: to march 20\d\d)? £([\d.]+) £([\d.]+) £([\d.]+) £([\d.]+)/g)].map((m) => ({ year: Number(m[1]), rates: m.slice(2, 6).map(Number) }));
  const today = ukIso(now);
  const year = Number(today.slice(0, 4)) - (today.slice(5) < "04-01" ? 1 : 0);
  const cur = rows.find((r) => r.year === year);
  const next = rows.find((r) => r.year === year + 1);
  if (!cur || !(cur.rates[0] > cur.rates[1] && cur.rates[1] > cur.rates[2])) return null;
  const band = (name, i) => ({ band: name, now: cur.rates[i], next: next?.rates[i] || 0 });
  return { now: cur.rates[0], next: next?.rates[0] || 0, from: next ? `${year + 1}-04-01` : "", bands: [band("21 and over", 0), band("18 to 20", 1), band("Under 18 and apprentices", 2)] };
}

const sectorOf = (s) =>
  /supermarket/i.test(s) ? "Supermarkets" : /convenience|co-op/i.test(s) ? "Convenience, co-ops and food to go" : /fashion|footwear|sport|depart/i.test(s) ? "Fashion and department stores" : /health|beauty/i.test(s) ? "Health and beauty" : "DIY, home and general";
