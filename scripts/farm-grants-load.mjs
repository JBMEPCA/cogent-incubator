// Farm Grants Tracker on Smart Farming News: put this week's list on the live
// page now, making the page first if it is not there. The Monday job does the
// same thing by itself once "Farm grants tracker" is on in App settings.
//
//   node --env-file=<.env> --import ./scripts/_register.mjs scripts/farm-grants-load.mjs [--dry-run]
//
// --dry-run reads the government pages and checks the list, and changes nothing.
import { GRANTS, databaseStore, publishTo, runGrants } from "../lib/farm-grants.js";
import { getSiteContext } from "../lib/site.js";

const SLUG = "smart-farming-news";
const PAGE = "farm-grants-tracker";
const DRY = process.argv.includes("--dry-run");

const { site, creds } = (await getSiteContext(SLUG)) || {};
const wp = creds?.wordpress;
if (!wp?.url) throw new Error(`no WordPress credential for ${SLUG}`);
const base = wp.url.replace(/\/$/, "");
const headers = {
  authorization: `Basic ${Buffer.from(`${wp.username}:${wp.appPassword}`).toString("base64")}`,
  "content-type": "application/json",
  "user-agent": "CogentBot/1.0",
};

const found = await fetch(`${base}/wp-json/wp/v2/pages?slug=${PAGE}&status=publish,draft,private&context=edit`, { headers });
if (!found.ok) throw new Error(`could not look for the page: ${found.status}`);
const missing = !(await found.json()).length;
console.log(missing ? "The page is not there yet" : "The page is there");

const real = databaseStore(site.id);
const store = DRY ? { get: async () => null, set: async () => {} } : real;
const publish = async (edition) => {
  if (DRY) return console.log(`DRY RUN: would ${missing ? "make the page and " : ""}load ${edition.open.length} open and ${edition.opening.length} opening schemes to ${base}/${PAGE}/`);
  // The list first: if the theme is not up yet this fails, and no empty page is left behind.
  await publishTo(wp)(edition);
  if (!missing) return;
  const made = await fetch(`${base}/wp-json/wp/v2/pages`, { method: "POST", headers, body: JSON.stringify({ slug: PAGE, title: "Farm Grants Tracker", status: "publish", content: "" }) });
  if (!made.ok) throw new Error(`the list loaded but the page could not be made: ${made.status}`);
  console.log(`Page made: ${base}/${PAGE}/`);
};

const out = await runGrants(GRANTS[SLUG], store, { publish });
console.log(out.summary);
for (const t of out.tell || []) console.log("  look at:", t);
process.exit(0);
