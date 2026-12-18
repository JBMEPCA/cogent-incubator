// Rehearse the Farm Grants Tracker: the real government pages, the real checks,
// and nothing saved to the database or published to the live site.
//
//   node --import ./scripts/_register.mjs scripts/farm-grants-trial.mjs <folder>
//
// Every page read is kept in <folder>/pages, so a second run reads nothing from
// the web (delete the folder to read afresh). The list is printed scheme by
// scheme and the edition goes to <folder>/edition.json; with TRIAL_WP_URL,
// TRIAL_WP_USER and TRIAL_WP_PASS set it is also loaded into that (test)
// WordPress. TRIAL_NOW pretends the run is on that date. TRIAL_LAST=<file>
// uses an earlier edition.json as last week's, to rehearse "new this week".
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { GRANTS, pageGet, publishTo, fetchAll, buildEdition, editionFault } from "../lib/farm-grants.js";

const [folder] = process.argv.slice(2);
if (!folder) throw new Error("usage: farm-grants-trial.mjs <folder>");
const cache = path.join(folder, "pages");
fs.mkdirSync(cache, { recursive: true });
const index = path.join(cache, "index.json");
const seen = fs.existsSync(index) ? JSON.parse(fs.readFileSync(index, "utf8")) : {};
const get = async (url) => {
  const name = crypto.createHash("sha1").update(url).digest("hex").slice(0, 16);
  const f = path.join(cache, name);
  if (fs.existsSync(f)) return fs.readFileSync(f, "utf8");
  if (process.env.TRIAL_OFFLINE) return null;
  const body = await pageGet(url);
  if (body !== null) {
    fs.writeFileSync(f, body);
    seen[url] = name;
    fs.writeFileSync(index, JSON.stringify(seen, null, 1));
  }
  return body;
};

const now = process.env.TRIAL_NOW ? new Date(process.env.TRIAL_NOW) : new Date();
const cfg = GRANTS["smart-farming-news"];
const last = process.env.TRIAL_LAST ? JSON.parse(fs.readFileSync(process.env.TRIAL_LAST, "utf8")) : null;

const started = Date.now();
const got = await fetchAll(get, { progress: async (s) => console.log(`  ${s}`) });
const e = buildEdition(got, cfg, { built: now, last });
for (const x of [...e.open, ...e.opening]) {
  console.log(`${x.status.padEnd(7)} ${x.nation.padEnd(16)} ${x.name} | ${x.when}${x.opensSay ? ` | opened/opens ${x.opensSay}` : ""}${x.value ? ` | ${x.value}` : ""}`);
  console.log(`        ${x.url}${x.about ? `\n        ${x.about}` : ""}`);
}
console.log("closed:", e.closedCount, "| open by nation:", JSON.stringify(e.counts), "| free:", e.free.join(", "));
console.log("own-page checks:", e.checks.map((c) => `${c.id} ${c.ok ? "ok" : "NOT FOUND"}`).join("; ") || "none");
for (const l of e.summary) console.log(" -", l);
const fault = editionFault(e, cfg);
console.log("fault:", fault || "none", `(${((Date.now() - started) / 1000).toFixed(1)}s)`);
fs.writeFileSync(path.join(folder, "edition.json"), JSON.stringify(e, null, 1));

if (!fault && process.env.TRIAL_WP_URL) {
  const wp = { url: process.env.TRIAL_WP_URL, username: process.env.TRIAL_WP_USER, appPassword: process.env.TRIAL_WP_PASS };
  console.log("loaded:", JSON.stringify(await publishTo(wp)(e)));
}
