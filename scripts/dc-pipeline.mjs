// UK Data Centre Pipeline on Data Centre Today: load a checked edition onto the live page.
//
//   node --env-file=<.env> scripts/dc-pipeline.mjs --load <edition.json> [--dry-run]
//
// The edition is made by hand each month (see reports/dc-pipeline-*.json): every row
// traced to a source page read that week, with an exact quote proved by script, and a
// random sample rechecked by a person. The site refuses the whole edition if any row is
// not sound (no source, a size or sum with nobody claiming it, an unknown stage, fewer
// than 60 projects), so a bad edition never half-loads and the last one stays up.
import fs from "node:fs";

const SLUG = "data-centre-today";
const PAGE = "uk-data-centre-pipeline";
const [, , flag, file] = process.argv;
const DRY = process.argv.includes("--dry-run");

if (flag !== "--load" || !file) {
  console.error("Usage: node --env-file=<.env> scripts/dc-pipeline.mjs --load <edition.json> [--dry-run]");
  process.exit(1);
}

const body = fs.readFileSync(file, "utf8");
const edition = JSON.parse(body);
const free = edition.rows.filter((r) => r.free).length;
const unsourced = edition.rows.filter((r) => !r.links?.length);
const unclaimed = edition.rows.filter((r) => (r.mw && !r.mwNote) || (r.investment && !r.investmentBy));
console.log(`${edition.label}: ${edition.rows.length} projects, ${free} free, ${edition.read} sources read`);
if (unsourced.length || unclaimed.length) {
  console.error("Refusing:", unsourced.map((r) => `${r.key} has no source`), unclaimed.map((r) => `${r.key} has an unclaimed figure`));
  process.exit(1);
}

const { getSiteContext } = await import("../lib/site.js");
const wordpress = (await getSiteContext(SLUG))?.creds?.wordpress;
if (!wordpress?.url) throw new Error(`no WordPress credential for ${SLUG}`);
const base = wordpress.url.replace(/\/$/, "");
const url = `${base}/wp-json/dct/v1/pipeline`;

if (DRY) {
  console.log(`--- DRY RUN: would make the page /${PAGE}/ if missing, then POST to ${url} ---`);
  process.exit(0);
}

const headers = {
  authorization: `Basic ${Buffer.from(`${wordpress.username}:${wordpress.appPassword}`).toString("base64")}`,
  "content-type": "application/json",
  "user-agent": "CogentBot/1.0",
};

// The page itself, once: its template comes from the theme (page-uk-data-centre-pipeline.html).
const found = await fetch(`${base}/wp-json/wp/v2/pages?slug=${PAGE}&status=publish,draft,private&context=edit`, { headers });
if (!found.ok) throw new Error(`could not look for the page: ${found.status}`);
const pages = await found.json();
if (!pages.length) {
  const made = await fetch(`${base}/wp-json/wp/v2/pages`, {
    method: "POST",
    headers,
    body: JSON.stringify({ slug: PAGE, title: "UK Data Centre Pipeline", status: "publish", content: "" }),
  });
  console.log("page", made.status, made.ok ? `${base}/${PAGE}/` : await made.text());
  if (!made.ok) process.exit(1);
}

const res = await fetch(url, { method: "POST", headers, body, signal: AbortSignal.timeout(60_000) });
console.log(res.status, await res.text());
if (!res.ok) process.exitCode = 1;
