/**
 * Asserts the company-tagging guesser without touching LinkedIn.
 *
 * The case that matters is barberingbusiness.com: the domain label alone never
 * produces "barbering-business", so before anchor text was used our own title
 * could not have been tagged by this code.
 *
 * Run: node --env-file=.env scripts/test-linkedin-mentions.mjs
 */
import { vanityCandidates, nameCandidates, sameName, renderCommentary, escapeCommentary, pageFor, pagesInHtml, pagesOnSite, pagesToTry } from "../lib/linkedin-mentions.js";
import { askOrganisation, LookupUnavailable } from "../lib/social-bridge.js";
import { prisma } from "../lib/prisma.js";

let failed = 0;
const check = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
  if (!ok) console.log(`      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`);
};
const has = (name, list, wanted) => check(name, list.includes(wanted), true);
const hasnt = (name, list, unwanted) => check(name, list.includes(unwanted), false);

// The two live examples, both verified against LinkedIn on 25 Sep 2026.
has("barberingbusiness.com finds barbering-business", vanityCandidates("barberingbusiness.com", ["Barbering Business"]), "barbering-business");
has("uppercutdeluxe.com finds uppercut-deluxe", vanityCandidates("uppercutdeluxe.com", ["Uppercut Deluxe"]), "uppercut-deluxe");

// The domain label stays the first guess: it is right most of the time and costs one call.
check("domain label first", vanityCandidates("webfleet.com", ["Webfleet Solutions"])[0], "webfleet");

// A sentence fragment is not a brand and must not become a candidate.
hasnt("prose anchor rejected", vanityCandidates("example.com", ["styling powder and pomade range"]), "styling-powder-and-pomade-range");
hasnt("trailing punctuation rejected", vanityCandidates("example.com", ["Uppercut Deluxe,"]), "uppercut-deluxe");

// Ampersands are spelled out, the way company pages tend to register them.
has("ampersand becomes and", vanityCandidates("cityandguilds.com", ["City & Guilds"]), "city-and-guilds");

// Hyphenated domains still work both ways round.
has("hyphenated domain keeps its own form", vanityCandidates("golf-resort-magazine.com", []), "golf-resort-magazine");
has("hyphenated domain also tries stripped", vanityCandidates("golf-resort-magazine.com", []), "golfresortmagazine");

// Never more candidates than calls we are willing to make.
check("capped at 5", vanityCandidates("a-b-c.com", ["One Two", "Three Four", "Five Six", "Seven Eight"]).length <= 5, true);

// Rendering: the mention is markup, everything around it is escaped.
check(
  "mention rendered, rest escaped",
  renderCommentary("Uppercut Deluxe's Shindig (2026) ran Paris.", [{ urn: "urn:li:organization:6640573", name: "Uppercut Deluxe" }]),
  "@[Uppercut Deluxe](urn:li:organization:6640573)'s Shindig \\(2026\\) ran Paris."
);
check("no mention, plain escape", renderCommentary("Costs (net) rose.", []), escapeCommentary("Costs (net) rose."));
check("hashtags survive", renderCommentary("Done. #barbering", []), "Done. #barbering");

// Names as posts write them against names as LinkedIn holds them: the pairs
// the 30 Oct 2026 audit found dropped, and two that must stay apart.
check("The prefix ignored", sameName("The Dalaman Golf Club", "Dalaman Golf Club"), true);
check("acronym in brackets", sameName("Society of Motor Manufacturers and Traders (SMMT)", "SMMT"), true);
check("gloss after a dash", sameName("ACI World - Airports Council International", "ACI World"), true);
check("legal suffix ignored", sameName("GXO Logistics, Inc.", "GXO Logistics"), true);
check("run together", sameName("CloseBrothers", "Close Brothers"), true);
check("'by' owner", sameName("ArrowXL by JP Home", "ArrowXL"), true);
check("different company", sameName("Hilton Istanbul Airport", "Hilton"), false);
check("shorter is not same", sameName("Dental Elite Valuers, Brokers & Recruiters", "Dental"), false);
check("trade words after the name", sameName("Clyde Munro Dental Group", "Clyde Munro"), true);
check("acronym needs a proven website", sameName("National Sheep Association", "NSA"), false);
check("acronym with a proven website", sameName("National Sheep Association", "NSA", { loose: true }), true);
check("prefix needs a proven website", sameName("PTx Trimble", "PTx"), false);
check("prefix with a proven website", sameName("PTx Trimble", "PTx", { loose: true }), true);
check("place after a brand is not trade words", sameName("Hilton Istanbul Airport", "Hilton"), false);
has("one-word brand tries a UK page", nameCandidates("Evri"), "evri-uk");
has("name guess with the", nameCandidates("The Dalaman Golf Club"), "the-dalaman-golf-club");
has("name guess without the", nameCandidates("The Dalaman Golf Club"), "dalaman-golf-club");

// The tag carries LinkedIn's full name, since LinkedIn only links an exact match.
check(
  "written name swapped for LinkedIn's",
  renderCommentary("SMMT says registrations rose.", [{ urn: "urn:li:organization:1", name: "Society of Motor Manufacturers and Traders (SMMT)", written: "SMMT" }]),
  "@[Society of Motor Manufacturers and Traders \\(SMMT\\)](urn:li:organization:1) says registrations rose."
);

// Brackets in a page's name are escaped inside the tag, or the tag prints as
// raw text (Nursery Daily, DWP, 1 Nov 2026).
check(
  "brackets in the name escaped",
  renderCommentary("The DWP's report is out.", [{ urn: "urn:li:organization:163529", name: "Department for Work and Pensions (DWP)", written: "DWP" }]),
  "The @[Department for Work and Pensions \\(DWP\\)](urn:li:organization:163529)'s report is out."
);

// Page names are paid for once (three Make credits each), misses included.
{
  let asked = 0;
  const cache = {};
  const budget = { left: 2 };
  const ask = async (v) => (asked++, v === "acme" ? { id: 1, localizedName: "Acme", localizedWebsite: "https://acme.com", extra: "x" } : null);
  const go = (v) => pageFor(v, { cache, budget, ask });
  await go("acme"); await go("acme"); await go("nobody"); await go("nobody");
  check("each page name asked once", asked, 2);
  check("budget spent only on real asks", budget.left, 0);
  check("over budget is not an answer", [await go("third"), "vanity:third" in cache], [undefined, false]);
  const c2 = {};
  await pageFor("x1", { cache: c2, budget: { left: 5 }, ask: async () => { throw new LookupUnavailable("off"); } }).catch(() => {});
  check("a refused ask is not remembered", c2, {});
}

// A company's own website states its LinkedIn page, which beats any guess.
{
  const html = `<a href="https://www.linkedin.com/company/anchor-hanover/">x</a> <a href="https://uk.linkedin.com/company/ANCHOR-hanover?trk=1">y</a>
    {"sameAs":"https:\\/\\/www.linkedin.com\\/company\\/care-page"} <a href="https://linkedin.com/company/5263"> <a href="https://linkedin.com/in/someone">`;
  check("pages read from a website", pagesInHtml(html), ["anchor-hanover", "care-page"]);
  let gets = 0;
  const cache = {};
  const get = async () => (gets++, new Response(html, { status: 200 }));
  await pagesOnSite("anchor.org.uk", cache, get);
  check("website remembered", [(await pagesOnSite("anchor.org.uk", cache, get)).pages[0], gets], ["anchor-hanover", 1]);
  check("odd hosts never fetched", [(await pagesOnSite("127.0.0.1", {}, get)).loaded, (await pagesOnSite("localhost", {}, get)).loaded, gets], [false, false, 1]);
  const anchor = { name: "Anchor", official: "Anchor Hanover Group", website: "anchor.org.uk" };
  check("stated page first, then one guess", pagesToTry(anchor, [{ loaded: true, pages: ["anchor-hanover"] }], ["anchor.org.uk"]), ["anchor-hanover", "anchor"]);
  check("site states no page: two guesses", pagesToTry(anchor, [{ loaded: true, pages: [] }], ["anchor.org.uk"]).length, 2);
  check("site unreadable: three guesses", pagesToTry(anchor, [{ loaded: false, pages: [] }], ["anchor.org.uk"]).length, 3);
  check("run-together name tried second", pagesToTry({ name: "Close Brothers", official: "", website: "" })[1], "closebrothers");
}

// Make answers a plain "Accepted" when out of credits. That is not "no page".
{
  const realFetch = globalThis.fetch;
  const realFind = prisma.globalSetting.findUnique;
  try {
    Object.defineProperty(prisma.globalSetting, "findUnique", { value: async () => ({ value: "https://hook.eu1.make.com/test" }), configurable: true, writable: true });
    globalThis.fetch = async () => new Response("Accepted", { status: 200 });
    check("Accepted is refused, not a miss", await askOrganisation("x").catch((e) => e instanceof LookupUnavailable), true);
    globalThis.fetch = async () => Response.json({ elements: [] });
    check("an empty list is a real miss", await askOrganisation("x"), null);
  } finally {
    globalThis.fetch = realFetch;
    Object.defineProperty(prisma.globalSetting, "findUnique", { value: realFind, configurable: true, writable: true });
  }
}

console.log(failed ? `\n${failed} FAILED` : "\nall passed");
process.exit(failed ? 1 : 0);
