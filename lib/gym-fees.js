import FIRST from "./gym-fees-first.json" with { type: "json" };
import { fold, nthDay } from "./watched-list";

// The Membership Fee Tracker on Gym Business News: what UK gyms charge a month,
// reread once a month from each gym's own website (lib/watched-list.js).
// The first list, 21 Dec 2026, was made by hand:
// gym-business-news-website/fee-tracker/.

const BIG_MOVE = 0.35;
// Words that make a price something other than the ordinary one.
const NOT_IT = /first (month|\d)|for (your |the )?first|half price|\d+% off|was £|student|junior|teen|senior|over 60|60\+|concession|\bnhs\b|blue light|corporate|couple|joint|family|day pass|per (class|session|visit|week|day)|a (week|day)\b|annual|online|digital|virtual|new year|go(es|ing)? (up )?to £|per year|a year|\bfrom £|£\s?\d+(\.\d+)?\s*(-|to)\s*£/;
const NAMES = {
  offpeak: /off.?peak|limited access|daytime/,
  joining: /join|admin|sign.?up|set.?up|registration|activation/,
};

export const GYM = {
  name: "Membership Fee Tracker",
  bot: "GymPriceCheck",
  slug: "gym-business-news",
  path: "gym/v1/fees",
  due: nthDay("Tue", 1),
  first: () => FIRST,
  known: FIRST.known,
  // Their terms ban automated reading. Never on the list, never read.
  never: ["better.org.uk", "gll.org", "anytimefitness.co.uk", "f45training.com", "f45training.co.uk", "barrys.com", "1rebel.com", "trib3.com"],
  near: /£\s?\d|"price"|joiningfee/,
  freeCount: 3,
  fewest: 185, // the first list had 227 in 22 towns
  like: (r, was) => r.type === was.type && r.monthly > 0,
  likeness: (r) => ({ type: r.type }),
  about: (i) => `Gym: ${i.row.gym}${i.row.operator && !i.row.gym.includes(i.row.operator) ? ` (${i.row.operator})` : ""}, ${i.row.town}. Type: ${i.row.type}.`,
  rules: `You read a UK gym's own web page and find what ONE adult pays to be a member of that gym.

Only the ordinary adult price now, at that one gym, for using the gym itself. Never an online or app-only membership, and never a price that has not started yet. Never use: a first-month or introductory offer, "half price", anything with an end date or a promo code, "from £X" teasers, student, junior, senior, NHS, corporate, couple or family prices, all-clubs upgrades, bolt-ons, weekly prices, day passes, class packs or a year paid at once. If a page shows an offer and then the ordinary price, give the ordinary price. A price for another gym, or for a whole chain, is not this gym's price.`,
  fields: {
    monthly: { num: true, ask: "pounds a month for standard full (anytime) access on a rolling or no-contract basis. For a boutique studio, the unlimited monthly membership" },
    contract: { num: true, ask: "pounds a month for standard anytime access on a fixed term, usually 12 months" },
    offpeak: { num: true, ask: "pounds a month for standard off-peak access" },
    joining: { num: true, ask: "the ordinary one-off joining or admin fee in pounds. Leave out if it is free or not stated" },
    tier: { ask: 'the plan name the monthly price belongs to, as the page gives it, e.g. "Core"' },
    term: { ask: 'the fixed term the contract price needs, e.g. "12 months"' },
  },
  fault(f, v, quote, page, was) {
    const q = fold(quote);
    if (f === "tier" || f === "term") return String(v).length > 40 ? "too long" : "";
    if (f === "joining" ? v <= 0 || v > 200 : v < 5 || v > 400) return "out of range";
    // Its page also shows offers and a dearer plan, so only the plan's own name will do.
    if (/thegymgroup\.com/.test(page.url) && !/standard monthly|off peak monthly/.test(q)) return "not its standard plan";
    if (NAMES[f] && !NAMES[f].test(q)) return `quote does not say it is the ${f} price`;
    if (f !== "offpeak" && f !== "joining" && NAMES.offpeak.test(q) && !/anytime|peak and off|unlimited/.test(q)) return "quote is about off-peak";
    if (NOT_IT.test(q)) return "an offer, a special rate or a from price";
    if (was && Math.abs(v - was) / was > BIG_MOVE) return `£${was} to £${v} is too big a move to trust`;
    return "";
  },
  whole(i) {
    const { monthly, contract, term, offpeak } = i.facts;
    if (!monthly && !contract) return "no monthly price its page proves";
    if (contract && !monthly && !(term?.v || i.row.term)) return "a contract price with no term";
    if (offpeak && offpeak.v > Math.max(monthly?.v || 0, contract?.v || 0)) return "its off-peak price is above its full price";
    return "";
  },
  row(i) {
    const p = (f) => Math.round((i.facts[f]?.v || 0) * 100);
    const term = i.facts.term?.v || i.row.term;
    return {
      ...i.row,
      tier: i.facts.tier?.v || i.row.tier,
      read: i.read,
      monthly: p("monthly"),
      contract: term ? p("contract") : 0,
      term: i.facts.contract && term ? term : "",
      offpeak: p("offpeak"),
      joining: i.facts.joining ? p("joining") : -1,
      // An offer seen in December says nothing about this month.
      note: /when read/.test(i.row.note) && i.read !== FIRST.issue ? "" : i.row.note,
    };
  },
  wrong(rows, { last, were, report }) {
    const towns = new Set(rows.map((r) => r.town)).size;
    if (towns < 19) return `only ${towns} towns (needs 19)`;
    if (report.carried.length > 60) return `${report.carried.length} gyms' websites did not answer`;
    if (report.dropped.length > were * 0.2) return `${report.dropped.length} gyms fell off at once, which looks like a misreading`;
    const mid = (list) => list.filter(Boolean).sort((a, b) => a - b)[Math.floor(list.filter(Boolean).length / 2)];
    const was = mid(last.items.map((i) => i.facts.monthly?.v));
    const now = mid(rows.map((r) => r.monthly / 100));
    return Math.abs(now - was) / was > 0.15 ? `the middle price went from £${was} to £${now}, which looks like a misreading` : "";
  },
  extra: async ({ last, rows }) => ({ top: { asked: Math.max(last.asked, rows.length) }, keep: { asked: last.asked } }),
};
