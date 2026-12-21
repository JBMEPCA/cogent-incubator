// Gym Membership Fee Tracker on Gym Business News: load a checked list onto the live page.
//
//   node --env-file=<.env> scripts/gym-fees.mjs --load <list.json> [--dry-run]
//
// The list is made by hand each month (see gym-business-news-website/fee-tracker/):
// every price read from the gym's own website that day, with the page kept.
// The site refuses the whole list if any row is not proven (no page, no date, no monthly price),
// so a bad list never half-loads.
import fs from "node:fs";

const SLUG = "gym-business-news";
const [, , flag, file] = process.argv;
const DRY = process.argv.includes("--dry-run");

if (flag !== "--load" || !file) {
  console.error("Usage: node --env-file=<.env> scripts/gym-fees.mjs --load <list.json> [--dry-run]");
  process.exit(1);
}

const body = fs.readFileSync(file, "utf8");
const list = JSON.parse(body);
console.log(`${list.issue}: ${list.rows.length} gyms, ${list.rows.filter((r) => r.free).length} free, from ${list.asked} gyms looked at`);

const { getSiteContext } = await import("../lib/site.js");
const wordpress = (await getSiteContext(SLUG))?.creds?.wordpress;
if (!wordpress?.url) throw new Error(`no WordPress credential for ${SLUG}`);
const url = `${wordpress.url.replace(/\/$/, "")}/wp-json/gym/v1/fees`;

if (DRY) {
  console.log(`--- DRY RUN: would POST to ${url} ---`);
  process.exit(0);
}

const headers = {
  authorization: `Basic ${Buffer.from(`${wordpress.username}:${wordpress.appPassword}`).toString("base64")}`,
  "content-type": "application/json",
  "user-agent": "CogentBot/1.0",
};

// The page itself, once: its template comes from the theme (page-membership-fee-tracker.html).
const base = wordpress.url.replace(/\/$/, "");
const found = await fetch(`${base}/wp-json/wp/v2/pages?slug=membership-fee-tracker&status=publish,draft,private&context=edit`, { headers });
const pages = found.ok ? await found.json() : [];
if (!found.ok) throw new Error(`could not look for the page: ${found.status}`);
if (!pages.length) {
  const made = await fetch(`${base}/wp-json/wp/v2/pages`, {
    method: "POST",
    headers,
    body: JSON.stringify({ slug: "membership-fee-tracker", title: "Gym Membership Fee Tracker", status: "publish", content: "" }),
  });
  console.log("page", made.status, made.ok ? `${base}/membership-fee-tracker/` : await made.text());
  if (!made.ok) process.exit(1);
}

const res = await fetch(url, { method: "POST", headers, body, signal: AbortSignal.timeout(60_000) });
console.log(res.status, await res.text());
if (!res.ok) process.exitCode = 1;
