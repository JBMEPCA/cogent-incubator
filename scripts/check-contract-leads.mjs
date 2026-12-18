// The traps found while checking the first FM contract list by hand, 17 Dec 2026.
//
//   node --import ./scripts/_register.mjs scripts/check-contract-leads.mjs
import assert from "node:assert/strict";
import { firmName, lengthOf, merge, slim, stageOf, winnerText, withoutRepeats } from "../lib/contract-notices.js";
import { LEADS, candidates, isAbroad, issueFault, spread, rowFault, strayNumbers, whyFault } from "../lib/contract-leads.js";

const now = new Date("2026-12-22T10:00:00Z");
const notice = (over = {}, tender = {}) => ({
  ocid: "a", id: "1-2026", date: "2026-12-20T10:00:00Z", tag: ["tender"], buyer: { name: "Example Council" },
  parties: [{ roles: ["buyer"], address: { locality: "Leeds", postalCode: "LS1 1UR", region: "UKE42" } }],
  ...over,
  tender: {
    title: "School cleaning", description: "Cleaning at three schools in Leeds.", status: "active",
    value: { amount: 100000, amountGross: 120000, currency: "GBP" }, tenderPeriod: { endDate: "2027-01-20T12:00:00Z" },
    lots: [{ status: "active", contractPeriod: { startDate: "2027-04-01", endDate: "2030-03-31", maxExtentDate: "2032-03-31" } }],
    items: [{ additionalClassifications: [{ id: "90919300" }] }], ...tender,
  },
});

// Stages
assert.equal(stageOf(notice()), "open");
assert.equal(stageOf(notice({ tag: ["tenderCancellation"] })), "gone");
assert.equal(stageOf(notice({}, { status: "withdrawn" })), "gone");
assert.equal(stageOf(notice({}, { description: "Please note this procurement will not be launched." })), "gone");
assert.equal(stageOf(notice({ tag: ["tenderUpdate"] }, { status: undefined })), "gone");
assert.equal(stageOf(notice({ tag: ["planning"] }, { status: "planned" })), "soon");
assert.equal(stageOf(notice({ tag: ["contractAmendment"] })), "same");

// Figures
const n = slim(notice());
assert.deepEqual([n.value, n.gross, n.length], [100000, false, "3 to 5 years"]);
assert.deepEqual([slim(notice({}, { value: { amountGross: 120000, currency: "GBP" } })).gross, slim(notice({}, { value: { amount: 0 } })).value], [true, 0]);
assert.equal(lengthOf({ startDate: "2027-01-01", endDate: "2028-06-30", maxExtentDate: "2029-06-30" }), "18 to 30 months");
assert.equal(lengthOf({ startDate: "2027-01-01", endDate: "2027-12-31" }), "1 year");
assert.equal(lengthOf({ startDate: "2027-01-01" }), "");
assert.equal(firmName("CLEANTEC SERVICES LIMITED"), "Cleantec Services");
assert.equal(firmName("T&M PEST CONTROL LTD"), "T&M Pest Control");
assert.equal(winnerText({ winners: ["Sodexo Limited", "Mitie Limited"], winnerCount: 2 }), "Sodexo and 1 other");

// The newest notice wins whatever order they arrive in, and repeats go.
const later = slim(notice({ id: "2-2026", date: "2026-12-21T10:00:00Z" }, { tenderPeriod: { endDate: "2027-02-12T12:00:00Z" } }));
assert.equal(merge(later, n).id, "2-2026");
assert.equal(merge(n, later).id, "2-2026");
assert.equal(withoutRepeats([n, { ...later, ocid: "b" }]).length, 1);

// What can be listed
const cfg = LEADS["fm-weekly"];
const pool = (x) => ({ notices: { x } });
assert.equal(candidates(pool(n), cfg, now).open.length, 1);
assert.equal(candidates(pool({ ...n, end: "2026-12-23T12:00:00Z" }), cfg, now).open.length, 0, "closes too soon");
assert.equal(candidates(pool({ ...n, value: 400e6 }), cfg, now).open.length, 0, "a national framework ceiling");
assert.equal(candidates(pool({ ...n, stage: "won", winners: ["X"], winnerCount: 1, signed: false }), cfg, now).won.length, 0, "not signed yet");

// What the model may say
const row = { trade: "Cleaning", what: "Cleaning for three schools", who: "Example Council" };
assert.equal(rowFault(row, n, cfg), "");
assert.match(rowFault({ ...row, what: "Cleaning for four schools" }, n, cfg), /four/);
assert.match(rowFault({ ...row, who: "Bradford Council" }, n, cfg), /bradford/);
assert.match(rowFault({ ...row, trade: "Plumbing" }, n, cfg), /trade/);
assert.deepEqual(strayNumbers("Runs from April 2027 for 3 years", n), []);
assert.match(whyFault("Three schools in one go, worth about £90,000 a year to the winner.", n), /prices/);
assert.match(whyFault("Covers 45 buildings, which suits a firm with a mobile team.", n), /45/);
assert.match(whyFault("A catering contract worth about 1.9m a year, open to new ideas.", n), /sum of money/);

// When last week's list must stay up
const rows = (c) => Array.from({ length: c }, (_, i) => ({ title: `t${i}`, url: `u${i}`, end: "2027-01-20T12:00:00Z" }));
const issue = (c, picks = 5) => ({ groups: [{ rows: rows(c) }], picks: rows(picks) });
assert.equal(issueFault(issue(40), { open: 50 }, now), "");
assert.match(issueFault(issue(8), null, now), /only 8/);
assert.match(issueFault(issue(15), { open: 80 }, now), /down from 80/);
assert.match(issueFault(issue(40, 2), null, now), /show first/);

assert.ok(isAbroad({ where: "Vietnam", what: "Cleaning for offices" }));
assert.ok(!isAbroad({ where: "Northern Ireland", what: "Cleaning for offices" }) && !isAbroad({ where: "Reading", what: "Cleaning" }));

const inTrade = (trade, day) => ({ copy: { trade }, n: { date: `2026-12-${day}` } });
const many = [inTrade("A", "01"), inTrade("A", "02"), inTrade("A", "03"), inTrade("B", "01")];
assert.deepEqual(spread(many, { trades: ["A", "B"], atMost: 2 }), [many[2], many[3]]);
assert.equal(spread(many, { trades: ["A", "B"] }).length, 4);
const fair = { stage: "open", value: 90_000, small: true, buyer: "x", codes: [], date: "2026-12-16", end: "2027-01-20T12:00:00Z" };
const small = { notices: { a: { ...fair, title: "a" }, b: { ...fair, title: "b", value: 0 }, c: { ...fair, title: "c", small: false }, d: { ...fair, title: "d", value: 300_000 } } };
assert.deepEqual(candidates(small, LEADS["smart-sme"], new Date("2026-12-17")).open.map((n) => n.title), ["a"]);

const signedSmall = { ...fair, title: "w", stage: "won", small: false, signed: true, winners: ["Firm"], value: 60_000, date: new Date(Date.now() - 2 * 864e5).toISOString() };
assert.equal(candidates({ notices: { w: signedSmall } }, LEADS["smart-sme"], new Date()).won.length, 1);

console.log("contract leads: all checks pass");
