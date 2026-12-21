// Shop Floor Pay Tracker on Retail Business Magazine: load a checked list onto the live page.
//
//   node --env-file=<.env> scripts/retail-pay.mjs --load <list.json> [--dry-run]
//
// The list is made by hand (see retail-business-magazine-website/shop-floor-pay/):
// every rate is the retailer's own figure, with the page kept.
// The site refuses the whole list if any row is not proven (no page, no date, not in force yet, below the legal minimum),
// so a bad list never half-loads.
import fs from "node:fs";

const SLUG = "retail-business-magazine";
const [, , flag, file] = process.argv;
const DRY = process.argv.includes("--dry-run");

if (flag !== "--load" || !file) {
  console.error("Usage: node --env-file=<.env> scripts/retail-pay.mjs --load <list.json> [--dry-run]");
  process.exit(1);
}

const body = fs.readFileSync(file, "utf8");
const list = JSON.parse(body);
console.log(`${list.issue}: ${list.rows.length} retailers, ${list.rows.filter((r) => r.free).length} free, from ${list.looked} looked at`);

const { getSiteContext } = await import("../lib/site.js");
const wordpress = (await getSiteContext(SLUG))?.creds?.wordpress;
if (!wordpress?.url) throw new Error(`no WordPress credential for ${SLUG}`);
const url = `${wordpress.url.replace(/\/$/, "")}/wp-json/retail/v1/shop-floor-pay`;

if (DRY) {
  console.log(`--- DRY RUN: would POST to ${url} ---`);
  process.exit(0);
}

const headers = {
  authorization: `Basic ${Buffer.from(`${wordpress.username}:${wordpress.appPassword}`).toString("base64")}`,
  "content-type": "application/json",
  "user-agent": "CogentBot/1.0",
};

// The page itself, once: its template comes from the theme (page-shop-floor-pay-tracker.html).
const base = wordpress.url.replace(/\/$/, "");
const found = await fetch(`${base}/wp-json/wp/v2/pages?slug=shop-floor-pay-tracker&status=publish,draft,private&context=edit`, { headers });
const pages = found.ok ? await found.json() : [];
if (!found.ok) throw new Error(`could not look for the page: ${found.status}`);
if (!pages.length) {
  const made = await fetch(`${base}/wp-json/wp/v2/pages`, {
    method: "POST",
    headers,
    body: JSON.stringify({ slug: "shop-floor-pay-tracker", title: "Shop Floor Pay Tracker", status: "publish", content: "" }),
  });
  console.log("page", made.status, made.ok ? `${base}/shop-floor-pay-tracker/` : await made.text());
  if (!made.ok) process.exit(1);
}

const res = await fetch(url, { method: "POST", headers, body, signal: AbortSignal.timeout(60_000) });
console.log(res.status, await res.text());
if (!res.ok) process.exitCode = 1;
