// Rehearse Dental Inspection Watch: real reports, real model readings, real
// checks, and nothing saved to the database or published to the live site.
//
//   node --env-file=.env --import ./scripts/_register.mjs scripts/dental-inspection-watch-trial.mjs <folder> [pages-folder directory.json produced]
//
// pages-folder, if given, holds one folder per CQC location id with the saved
// location.html, overall.html and the five key question pages; directory.json
// is [{id, name, addr}] from CQC's care directory and `produced` its date
// (YYYY-MM-DD). They seed the pool, so a rehearsal need not read a month of
// reports again. The edition goes to <folder>/issue.json; with TRIAL_WP_URL,
// TRIAL_WP_USER and TRIAL_WP_PASS set it is also loaded into that (test)
// WordPress. TRIAL_NOW pretends the run is on that date. Run it again to carry on.
import fs from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { costOf } from "../lib/agents/registry.js";
import { WATCH, keepReport, parseReport, publishTo, reportPath, runIssue } from "../lib/dental-inspection-watch.js";

const [folder, pages, dirFile, produced] = process.argv.slice(2);
if (!folder) throw new Error("usage: dental-inspection-watch-trial.mjs <folder> [pages-folder directory.json produced]");
fs.mkdirSync(folder, { recursive: true });
const file = (name) => path.join(folder, `${name}.json`);
const store = {
  get: async (name) => (fs.existsSync(file(name)) ? JSON.parse(fs.readFileSync(file(name), "utf8")) : null),
  set: async (name, data) => fs.writeFileSync(file(name), JSON.stringify(data)),
};
const now = process.env.TRIAL_NOW ? new Date(process.env.TRIAL_NOW) : new Date();

if (pages && !fs.existsSync(file("pool"))) {
  const dir = Object.fromEntries(JSON.parse(fs.readFileSync(dirFile, "utf8")).map((x) => [x.id, x]));
  const pool = { looked: now.toLocaleDateString("en-CA", { timeZone: "Europe/London" }), produced, reports: {}, queue: [] };
  for (const id of fs.readdirSync(pages)) {
    const d = path.join(pages, id);
    if (!fs.existsSync(path.join(d, "overall.html")) || !dir[id]) continue;
    const got = {};
    for (const f of fs.readdirSync(d)) if (f.endsWith(".html")) got[f.slice(0, -5)] = fs.readFileSync(path.join(d, f), "utf8");
    pool.reports[id] = keepReport({ ...dir[id], address: dir[id].addr ?? dir[id].address, pub: dir[id].check ?? dir[id].pub }, reportPath(got.location), parseReport(got));
  }
  await store.set("pool", pool);
  console.log(`pool seeded with ${Object.keys(pool.reports).length} reports`);
}

const site = { id: "trial", slug: "dental-business-news", name: "Dental Business News" };
const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
let cost = 0;
const think = async ({ system, user, model, maxTokens, effort }) => {
  for (let go = 0; ; go++) {
    try {
      const res = await client.messages
        .stream({ model, max_tokens: maxTokens, thinking: { type: "adaptive" }, ...(effort ? { output_config: { effort } } : {}), system, messages: [{ role: "user", content: user }] })
        .finalMessage();
      cost += costOf(model, res.usage);
      if (res.stop_reason === "max_tokens") throw new Error("reply cut off");
      return res.content.filter((b) => b.type === "text").map((b) => b.text).join("");
    } catch (e) {
      if (go >= 2) throw e;
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
};

const wp = process.env.TRIAL_WP_URL ? { url: process.env.TRIAL_WP_URL, username: process.env.TRIAL_WP_USER, appPassword: process.env.TRIAL_WP_PASS } : null;

for (let go = 1; go <= 30; go++) {
  const started = Date.now();
  const r = await runIssue(site, WATCH["dental-business-news"], store, {
    think,
    now,
    deadline: started + 235_000,
    progress: async (t) => console.log("  ", t),
    publish: async (issue) => {
      fs.writeFileSync(file("issue"), JSON.stringify(issue, null, 1));
      return wp ? publishTo(wp)(issue) : { ok: true, link: "" };
    },
  });
  console.log(`go ${go}: ${Math.round((Date.now() - started) / 1000)}s, $${cost.toFixed(2)} so far, ${r.summary}`);
  if (r.done) break;
}
process.exit(0);
