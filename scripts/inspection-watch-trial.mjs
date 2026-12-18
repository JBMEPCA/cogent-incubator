// Rehearse Inspection Watch: real reports, real model readings, real checks,
// and nothing saved to the database or published to the live site.
//
//   node --env-file=.env --import ./scripts/_register.mjs scripts/inspection-watch-trial.mjs <folder> [pages-folder]
//
// pages-folder, if given, is a folder of saved provider pages (<id>.html) plus
// list.json ([[path, {pub}]...]) read into the pool first, so a rehearsal need
// not read a month of reports again. The edition goes to <folder>/issue.json;
// with TRIAL_WP_URL, TRIAL_WP_USER and TRIAL_WP_PASS set it is also loaded into
// that (test) WordPress. TRIAL_NOW pretends the run is on that date. Run it
// again to carry on.
import fs from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { prisma } from "../lib/prisma.js";
import { costOf } from "../lib/agents/registry.js";
import { WATCH, keepReport, parseReport, publishTo, runIssue } from "../lib/inspection-watch.js";

const [folder, pages] = process.argv.slice(2);
if (!folder) throw new Error("usage: inspection-watch-trial.mjs <folder> [pages-folder]");
fs.mkdirSync(folder, { recursive: true });
const file = (name) => path.join(folder, `${name}.json`);
const store = {
  get: async (name) => (fs.existsSync(file(name)) ? JSON.parse(fs.readFileSync(file(name), "utf8")) : null),
  set: async (name, data) => fs.writeFileSync(file(name), JSON.stringify(data)),
};
const now = process.env.TRIAL_NOW ? new Date(process.env.TRIAL_NOW) : new Date();

if (pages && !fs.existsSync(file("pool"))) {
  const list = JSON.parse(fs.readFileSync(path.join(pages, "list.json"), "utf8"));
  const pool = { listed: now.toLocaleDateString("en-CA", { timeZone: "Europe/London" }), reports: {}, queue: [] };
  for (const [p, v] of list) {
    const id = p.split("/").pop();
    const f = path.join(pages, "pages", `${id}.html`);
    if (!fs.existsSync(f)) continue;
    const pub = new Date(`${v.pub} 12:00 UTC`).toISOString().slice(0, 10);
    pool.reports[id] = keepReport(id, p, pub, parseReport(fs.readFileSync(f, "utf8")));
  }
  await store.set("pool", pool);
  console.log(`pool seeded with ${Object.keys(pool.reports).length} reports`);
}

const site = await prisma.site.findUnique({ where: { slug: "nursery-daily" } });
const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
let cost = 0;
const think = async ({ system, user, model, maxTokens }) => {
  const res = await client.messages
    .stream({ model, max_tokens: maxTokens, thinking: { type: "adaptive" }, system, messages: [{ role: "user", content: user }] })
    .finalMessage();
  cost += costOf(model, res.usage);
  if (res.stop_reason === "max_tokens") throw new Error("reply cut off");
  return res.content.filter((b) => b.type === "text").map((b) => b.text).join("");
};

const wp = process.env.TRIAL_WP_URL ? { url: process.env.TRIAL_WP_URL, username: process.env.TRIAL_WP_USER, appPassword: process.env.TRIAL_WP_PASS } : null;

for (let go = 1; go <= 20; go++) {
  const started = Date.now();
  const r = await runIssue(site, WATCH["nursery-daily"], store, {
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
