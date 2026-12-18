// Rehearse the UK Airport League Table: the real CAA files, the real checks,
// and nothing saved to the database or published to the live site.
//
//   node --import ./scripts/_register.mjs scripts/airport-league-trial.mjs <folder>
//
// Every CAA page and file read is kept in <folder>/caa, so a second run reads
// nothing from the CAA. The edition goes to <folder>/edition.json; with
// TRIAL_WP_URL, TRIAL_WP_USER and TRIAL_WP_PASS set it is also loaded into that
// (test) WordPress. TRIAL_NOW pretends the run is on that date.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { LEAGUE, caaGet, publishTo, runLeague, overdue } from "../lib/airport-league.js";

const [folder] = process.argv.slice(2);
if (!folder) throw new Error("usage: airport-league-trial.mjs <folder>");
const cache = path.join(folder, "caa");
fs.mkdirSync(cache, { recursive: true });
const file = (name) => path.join(folder, `${name}.json`);
const store = {
  get: async (name) => (fs.existsSync(file(name)) ? JSON.parse(fs.readFileSync(file(name), "utf8")) : null),
  set: async (name, data) => fs.writeFileSync(file(name), JSON.stringify(data, null, 1)),
};
const index = path.join(cache, "index.json");
const seen = fs.existsSync(index) ? JSON.parse(fs.readFileSync(index, "utf8")) : {};
const get = async (url) => {
  const name = crypto.createHash("sha1").update(url).digest("hex").slice(0, 16);
  const f = path.join(cache, name);
  if (fs.existsSync(f)) return fs.readFileSync(f, "utf8");
  if (process.env.TRIAL_OFFLINE) return null;
  const body = await caaGet(url);
  if (body !== null) {
    fs.writeFileSync(f, body);
    seen[url] = name;
    fs.writeFileSync(index, JSON.stringify(seen, null, 1));
  }
  return body;
};

const now = process.env.TRIAL_NOW ? new Date(process.env.TRIAL_NOW) : new Date();
const wp = process.env.TRIAL_WP_URL ? { url: process.env.TRIAL_WP_URL, username: process.env.TRIAL_WP_USER, appPassword: process.env.TRIAL_WP_PASS } : null;
let edition = null;
const publish = async (e) => {
  edition = e;
  fs.writeFileSync(file("edition"), JSON.stringify(e, null, 1));
  return wp ? publishTo(wp)(e) : { ok: true, link: "(not published: trial)" };
};

const started = Date.now();
const r = await runLeague({ slug: "airport-business-magazine" }, LEAGUE["airport-business-magazine"], store, {
  get,
  now,
  publish,
  progress: async (s) => console.log(`  ${s}`),
});
console.log(r.summary, `(${((Date.now() - started) / 1000).toFixed(1)}s)`);
console.log("16:00 check would say:", overdue(await store.get("run"), now) || "nothing overdue");
if (edition) for (const line of edition.summary) console.log(" -", line);
