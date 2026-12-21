// Checks on the monthly pipeline update that need no web, no model and no database.
//   node --import ./scripts/_register.mjs scripts/dc-pipeline-month-check.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import * as P from "../lib/dc-pipeline-month.js";

const last = JSON.parse(fs.readFileSync("reports/dc-pipeline-2026-12.json", "utf8"));
const rows = last.rows;
const row = rows.find((r) => r.stage === "in planning" && r.confidence !== "high");
const text = "Councillors approved the data centre at Mill Lane on 14 January 2027. The £1.2bn scheme would draw 90MW of IT load, says Example Ltd. It sits beside a 400MW battery.";
const change = (x) => ({ type: "change", key: row.key, field: "stage", value: "approved", quotes: ["Councillors approved the data centre at Mill Lane on 14 January 2027."], ...x });
const why = (p) => P.fault(p, text, rows);

// Proof
assert.equal(why(change()), "");
assert.match(why(change({ quotes: ["Councillors approved the data centre on 15 January 2027."] })), /not on the page/);
assert.match(why(change({ quotes: [] })), /no quote/);
assert.match(why(change({ key: "nowhere" })), /no project/);
assert.match(why(change({ value: "nearly there" })), /stage we do not use/);
assert.match(why(change({ value: row.stage })), /already says/);
const size = "The £1.2bn scheme would draw 90MW of IT load, says Example Ltd.";
assert.equal(why(change({ field: "mw", value: 90, note: "IT load, says Example Ltd", quotes: [size] })), "");
assert.match(why(change({ field: "mw", value: 400, note: "says Example Ltd", quotes: [size] })), /not in its quotes/);
assert.match(why(change({ field: "mw", value: 90, quotes: [size] })), /who claims it/);
assert.match(why(change({ field: "investment", value: "£2.1bn", note: "Example Ltd", quotes: [size] })), /not in its quotes/);
const fresh = { type: "new", row: { name: "Mill Lane", place: "Mill Lane, Exampleshire", region: "East of England", stage: "approved", mw: 90, mwNote: "IT load, says Example Ltd" }, quotes: [change().quotes[0], size] };
assert.equal(why(fresh), "");
assert.match(why({ ...fresh, row: { ...fresh.row, region: "France" } }), /no UK region/);
assert.match(why({ ...fresh, row: { ...fresh.row, name: rows[0].name } }), /on the list already/);
assert.equal(P.provenDate("2027-01-14", change().quotes), "2027-01-14");
assert.equal(P.provenDate("2027-01-19", change().quotes), "2027-01");
assert.equal(P.provenDate("2027-03-14", change().quotes), "");
assert.deepEqual(P.unprovenNumbers({ line: "A 90MW, £3bn scheme was approved on 14 January.", quotes: [change().quotes[0], size] }), [3]);

// robots.txt
const r = P.parseRobots("User-agent: *\nCrawl-delay: 10\nDisallow: /private\nAllow: /private/ok\n\nUser-agent: ClaudeBot\nUser-agent: GPTBot\nDisallow: /");
assert.equal(r.noModel, true);
assert.equal(r.delay, 10);
assert.equal(P.allowed(r.rules, "https://x.uk/private/a"), false);
assert.equal(P.allowed(r.rules, "https://x.uk/private/ok"), true);
assert.equal(P.parseRobots("User-agent: GPTBot\nDisallow: /").noModel, false);

// Reading
const page = P.pageText("<p>The council&rsquo;s committee will decide the data centre plan in March.</p><p>A second line that is quite long enough to be counted here.</p>");
assert.match(page, /council's committee/);
assert.deepEqual(P.newLines(page + "\nThe committee has now refused the application for the data centre.", P.marksOf(page)), ["The committee has now refused the application for the data centre."]);
assert.deepEqual(P.feedItems("<rss><item><title><![CDATA[A data centre &amp; more]]></title><link>https://x.uk/a</link><pubDate>Mon, 21 Dec 2026 09:00:00 +0000</pubDate></item></rss>").map((x) => [x.title, x.url, x.date]), [["A data centre & more", "https://x.uk/a", "2026-12-21"]]);
assert.deepEqual(P.csvRows('"a","b"\n"x, ""y""",2\n'), [{ a: 'x, "y"', b: "2" }]);

// One site under two names, from the rehearsal of 21 December 2026
const menai = { name: "Menai data centre (former Ferodo factory)", operator: "Gwelyfenai Ltd", place: "Former Ferodo factory, Gwynedd", region: "Wales", ref: "" };
assert.equal(P.sameSite(menai, { ...menai, name: "North Wales data centre campus", operator: "Gwelyfenai", place: "Ferodo site, Caernarfon" }), true);
assert.equal(P.sameSite(menai, { ...menai, name: "Cardiff campus", operator: "Vantage", place: "Cardiff" }), false);

// The next edition
const props = P.together([
  { ...change(), name: row.name, date: "2027-01-14", label: "Approved 14 January 2027", line: "Councillors approved it.", url: "https://www.example.gov.uk/a", published: "2027-01-15" },
  { ...change(), name: row.name, date: "2027-01-14", label: "Approved", line: "It was approved.", url: "https://news.example/b", published: "2027-01-14" },
  { ...fresh, name: "Mill Lane", date: "2027-01-14", label: "New this month", line: "New: Mill Lane.", url: "https://news.example/c", published: "2027-01-16" },
]);
assert.equal(props.length, 2);
const yes = Object.fromEntries(props.map((p) => [p.id, { ok: true }]));
const go = (decisions, month = "2027-01") => P.nextEdition({ last, proposals: props, decisions, facts: {}, month, built: "2027-01-25", read: 300, reread: new Set([`${rows[0].key} ${rows[0].links[0].url}`]) });
assert.throws(() => go({}), /no answer yet/);
assert.throws(() => go(yes, "2026-12"), /not after/);
const before = JSON.stringify(last);
const next = go(yes);
assert.equal(JSON.stringify(last), before, "last month's edition must not be touched");
const now = next.edition.rows.find((x) => x.key === row.key);
assert.deepEqual([now.stage, now.stageDate, now.confidence, now.change, now.why, now.latest], ["approved", "2027-01-14", "high", "Approved 14 January 2027", "", "2027-01-15"]);
assert.equal(now.links[0].url, "https://www.example.gov.uk/a");
assert.ok(now.links.length <= 4 && now.links.length >= 2);
assert.equal(next.edition.rows.length, rows.length + 1);
assert.equal(next.edition.rows.at(-1).confidence, "low");
assert.equal(next.edition.rows[0].links[0].read, "2027-01-25");
assert.equal(next.edition.label, "January 2027");
const none = go(Object.fromEntries(props.map((p) => [p.id, { ok: false }])));
assert.equal(none.edition.rows.length, rows.length);
assert.equal(none.edition.rows.find((x) => x.key === row.key).stage, row.stage);
assert.equal(none.edition.summary.length, 1);
// ---- the version that runs itself (lib/dc-pipeline-auto.js) ----

const A = await import("../lib/dc-pipeline-auto.js");
const due = A.PIPELINES["data-centre-today"].due;
assert.deepEqual(["2026-12-28", "2026-12-21", "2027-01-25", "2027-01-26", "2027-05-31", "2027-05-24"].map((d) => due(new Date(`${d}T09:00:00Z`))), [true, false, true, false, true, false]);

// It has happened, or it has not
assert.equal(A.happened("approved", ["Councillors approved the data centre at Mill Lane."]), true);
assert.equal(A.happened("approved", ["Officers have recommended the plans for approval at Mill Lane."]), false);
assert.equal(A.happened("approved", ["The scheme is expected to be approved next month."]), false);
assert.equal(A.happened("under construction", ["Construction is due to have started by June."]), false);
assert.equal(A.happened("under construction", ["Construction work has started on the site."]), true);
assert.equal(A.happened("opened", ["The site could be operational by 2028."]), false);
// Sizes and sums
assert.equal(A.ownSize(90, ["The site would have 90MW of IT load."]), true);
assert.equal(A.ownSize(400, ["It sits beside a 400MW battery energy storage scheme."]), false);
assert.equal(A.ownSize(1000, ["A 1GW data centre campus is planned."]), true);
assert.deepEqual(A.sums("The £1.2bn and £450 million schemes"), [1200, 450]);
// Two titles with one owner are one source, and so are two copies of a press release
const src = (host, quote) => ({ url: `https://${host}/a`, quotes: [quote] });
assert.equal(A.independent([src("www.placenorthwest.co.uk", "one"), src("www.placemidlands.co.uk", "two")]), 1);
assert.equal(A.independent([src("www.placenorthwest.co.uk", "one"), src("www.gov.uk", "two")]), 2);
const release = "The company said that the new campus at Mill Lane would be the largest of its kind in the county.";
assert.equal(A.independent([src("a.co.uk", release), src("b.co.uk", release)]), 1);

// One change through the code's own checks
const NOW = new Date("2027-01-25T09:00:00Z");
const site = rows.find((x) => x.key === "avonmouth-data-centre");
const say = (what) => `${what} the data centre at Avonmouth on 14 January 2027.`;
const story = (passage, host = "www.constructionenquirer.com") => ({ url: `https://${host}/x`, title: "Avonmouth data centre", published: "2027-01-15", passage });
const read2 = (x, passage, host) => {
  const page = story(passage, host);
  const one = { type: "change", key: site.key, field: "stage", value: "approved", date: "2027-01-14", quotes: [passage], url: page.url, ...x };
  return A.weigh(one, structuredClone(one), page, rows, {}, NOW);
};
assert.equal(read2({}, say("Councillors approved")).date, "2027-01-14");
assert.match(read2({}, say("Officers recommended approval of")).why, /do not show/);
assert.match(read2({ value: "opened" }, say("The company opened")).why, /does not go from/);
assert.match(read2({ value: "in planning" }, say("The company submitted plans for")).why, /already says so/);
assert.match(read2({}, "Councillors approved the data centre at Elsewhere on 14 January 2027.").why ?? "title names it", /title names it/);
// An ordinary step needs one newsroom; an odd one needs two sources
const easy = read2({}, say("Councillors approved"));
assert.equal(A.enough([easy], rows).good.length, 1);
const odd = read2({ field: "mw", value: 400 }, "The data centre at Avonmouth will have 400MW of IT load.");
assert.equal(odd.hard, true);
assert.equal(A.enough([odd], rows).waiting.length, 1);
assert.equal(A.enough([odd, { ...odd, url: "https://www.silicon.co.uk/x", quotes: ["Avonmouth is now a 400MW data centre."] }], rows).good.length, 1);
// A figure a page contradicts, or that has barely moved, is not news (VIRTUS LONDON19, 21 December 2026)
assert.match(read2({ field: "mw", value: 41 }, "The data centre at Avonmouth will have 41MW of IT load.").why, /much the same/);
assert.match(read2({ field: "mw", value: 60 }, "Avonmouth has 60MW of IT load. The Avonmouth data centre has 40MW.").why, /as well/);
// A project under its developer's name at another town is not the one we list
const lat = { name: "Latos Carlisle data centre", operator: "Latos", place: "Carlisle", region: "North West", ref: "" };
assert.equal(A.knownSite(lat, { ...lat, name: "Latos Manchester neural edge data centre", place: "Manchester" }), false);
assert.equal(A.knownSite(lat, { ...lat, name: "Kingmoor data centre", place: "Kingmoor Park, Carlisle" }), true);
// A section 35 direction is not a call-in (Longmarsh, 21 December 2026)
assert.match(read2({ value: "called in" }, "The Secretary of State has called in the Avonmouth data centre by a section 35 direction on 14 January 2027.").why, /not a call-in/);
// The last check can only say no
assert.equal(A.objection({ states: true, site: true, figures: true, against: false, line: true, sameAs: "" }), "");
assert.match(A.objection({ states: true, site: true, figures: true, line: true }), /otherwise/);
assert.equal(A.objection(undefined), "no answer");
// Two pages that disagree cancel out
assert.equal(A.enough([{ ...odd, hard: false }, { ...odd, hard: false, value: 300 }], rows).good.length, 0);
// One new site reported at two stages goes on once
const mill = (stage, day) => ({ type: "new", name: "Mill Lane data centre", row: { name: "Mill Lane data centre", place: "Exampleton", region: "East of England", operator: "", stage, ref: "" }, url: `https://www.gov.uk/${stage}`, title: "x", published: day, quotes: [stage] });
assert.deepEqual(A.enough([mill("proposed", "2027-01-02"), mill("approved", "2027-01-20")], rows).good.map((p) => p.row.stage), ["approved"]);
// Words and safety
assert.equal(A.wording(easy, rows, {}).line, "Approved: Avonmouth AI data centre was given planning approval on 14 January 2027.");
assert.equal(A.wrong({ fewest: 60, mostStages: 1, mostNew: 1, mostMw: 1 }, { ...last, month: "2027-01" }, last, []), "");
assert.match(A.wrong({ fewest: 60, mostStages: 1, mostNew: 1, mostMw: 1 }, { ...last, month: "2027-01" }, last, [{ field: "stage" }, { field: "stage" }]), /changed stage at once/);
assert.equal(A.inBrief([]).length, 1);

console.log("all checks pass");
