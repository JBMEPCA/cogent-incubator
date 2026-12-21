// Rehearse the Farm Grants Tracker: the real government pages, the real checks,
// and nothing saved to the database or published to the live site.
//
//   node --import ./scripts/_register.mjs scripts/farm-grants-trial.mjs <folder>
//
// Pages read are kept in <folder>/pages, so a second run reads nothing from the
// web (delete them to read afresh). The list goes to <folder>/edition.json.
// TRIAL_WP_URL, TRIAL_WP_USER and TRIAL_WP_PASS load it into a test WordPress.
// TRIAL_NOW pretends the run is on that date.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { GRANTS, pageGet, publishTo, runGrants, toReport } from "../lib/farm-grants.js";

const [folder] = process.argv.slice(2);
if (!folder) throw new Error("usage: farm-grants-trial.mjs <folder>");
const cache = path.join(folder, "pages");
fs.mkdirSync(cache, { recursive: true });
const get = async (url) => {
  const f = path.join(cache, crypto.createHash("sha1").update(url).digest("hex").slice(0, 16));
  if (fs.existsSync(f)) return fs.readFileSync(f, "utf8") || null;
  const body = await pageGet(url);
  fs.writeFileSync(f, body ?? "");
  return body;
};
const file = path.join(folder, "run.json");
const store = {
  get: async () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null),
  set: async (_, d) => fs.writeFileSync(file, JSON.stringify(d, null, 1)),
};
const now = process.env.TRIAL_NOW ? new Date(process.env.TRIAL_NOW) : new Date();
const wp = process.env.TRIAL_WP_URL && { url: process.env.TRIAL_WP_URL, username: process.env.TRIAL_WP_USER, appPassword: process.env.TRIAL_WP_PASS };

const r = await runGrants(GRANTS["smart-farming-news"], store, {
  get,
  now,
  publish: async (e) => {
    fs.writeFileSync(path.join(folder, "edition.json"), JSON.stringify(e, null, 1));
    for (const x of [...e.open, ...e.opening]) {
      console.log(`${x.status} | ${x.nation} | ${x.name} | opens ${x.opens || x.opensMonth || "-"} | closes ${x.closes || "-"} ${x.time || ""} | ${x.when || ""} | ${x.value || "-"}${x.note ? ` | ${x.note}` : ""}`);
      for (const p of x.proof) console.log(`      "${p}"`);
    }
    if (wp) await publishTo(wp)(e);
  },
}).catch((err) => ({ summary: `REFUSED: ${err.message}` }));
console.log(r.summary);
console.log("16:00 check would say:", toReport(await store.get(), now) || "nothing");
