// Rehearse the monthly UK Data Centre Pipeline: real pages, real model readings, real
// checks, and nothing saved to the database or published to the live site.
//
//   node --env-file=<.env> --no-warnings --import ./scripts/_register.mjs scripts/dc-pipeline-auto-trial.mjs <folder> [rewind | blank]
//
// The edition goes to <folder>/issue.json and what happened to <folder>/run.json. Run it
// again to carry on where it stopped; delete run.json, pages.json and marks.json to start
// afresh. NOW=2027-01-25 plays that day. WORK=110 gives each go that many seconds.
// "rewind" takes the list back to the end of October 2026: it undoes or removes what
// changed since and forgets the news pages, to see whether the run finds it all again.
// "blank" forgets what every source page said, so all of it looks new. The list was made
// from those pages, so nearly everything it then proposes is a misreading.
import fs from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { costOf } from "../lib/agents/registry.js";
import { PIPELINES, runList } from "../lib/dc-pipeline-auto.js";

const [folder, mode] = process.argv.slice(2);
if (!folder) throw new Error("usage: dc-pipeline-auto-trial.mjs <folder> [rewind | blank]");
fs.mkdirSync(folder, { recursive: true });
const file = (name) => path.join(folder, `${name}.json`);
const most = {}; // the largest each saved value has been
const store = {
  get: async (name) => (fs.existsSync(file(name)) ? JSON.parse(fs.readFileSync(file(name), "utf8")) : null),
  set: async (name, data) => {
    const text = JSON.stringify(data);
    most[name] = Math.max(most[name] || 0, text.length);
    fs.writeFileSync(file(name), text);
  },
};

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 4 });
let cost = 0;
const spent = {};
const think = async ({ step, system, user, model, maxTokens, effort }) => {
  const res = await client.messages
    .stream({ model, max_tokens: maxTokens, thinking: { type: "adaptive" }, output_config: { effort }, system, messages: [{ role: "user", content: user }] })
    .finalMessage();
  const paid = costOf(model, res.usage);
  cost += paid;
  const s = (spent[step] ||= { calls: 0, dollars: 0, model });
  s.calls++;
  s.dollars += paid;
  if (res.stop_reason === "max_tokens") throw new Error("reply cut off");
  return res.content.filter((b) => b.type === "text").map((b) => b.text).join("");
};

const cfg = structuredClone({ ...PIPELINES["data-centre-today"], due: undefined });
const now = process.env.NOW ? new Date(`${process.env.NOW}T09:00:00Z`) : new Date();
if (mode === "blank") for (const p of Object.values(cfg.state.pages)) if (p.type !== "pdf") p.marks = [];
if (mode === "rewind") {
  const gone = ["menai-ferodo", "pace-thurleigh", "follingsby-park-gateshead", "latos-kingmoor-park-carlisle", "tract-stockton-technology-park"];
  const back = { "apatura-ravenscraig": "proposed", "ark-bushey-mercure": "in planning", "apatura-larbert-glenbervie": "in planning", "slate-island-spango-valley": "in planning", "ili-cato-auchtertool": "in planning", "chapelcross-cx-tech-annan": "in planning", "cardiff-east-park-and-ride": "in planning", "sembcorp-digital-reef-wilton": "in planning", "houghton-regis-linmere": "in planning" };
  Object.assign(cfg.first, { month: "2026-10", label: "October 2026" });
  cfg.first.rows = cfg.first.rows.filter((r) => !gone.includes(r.key));
  for (const r of cfg.first.rows) {
    if (r.latest > "2026-10-20") r.latest = "2026-10-20";
    if (back[r.key]) Object.assign(r, { stage: back[r.key], stageDate: "", why: "", change: "" });
  }
  cfg.state.through = "2026-10-20";
  for (const u of Object.keys(cfg.state.pages)) if (!/\.gov\.uk$/.test(new URL(u).host) || new URL(u).host === "www.gov.uk") delete cfg.state.pages[u];
  cfg.state.pages["https://blogs.gov.scot/planning-architecture/2026/12/08/planning-directorate-rolling-blog-update/"] = { type: "html", marks: [], read: "2026-10-20" };
  cfg.leastRead = 0;
}

for (let go = 1; go <= 20; go++) {
  const started = Date.now();
  const r = await runList({ name: "Data Centre Today" }, cfg, store, {
    think,
    now,
    deadline: started + (Number(process.env.WORK) || 240) * 1000,
    progress: async (t) => console.log("  ", t),
    publish: async (issue) => fs.writeFileSync(file("issue"), JSON.stringify(issue, null, 1)),
  });
  console.log(`go ${go}: ${Math.round((Date.now() - started) / 1000)}s, $${cost.toFixed(3)}. ${r.summary}`);
  if (r.done || r.held) break;
}
console.log(Object.entries(spent).map(([k, s]) => `${k} (${s.model}): ${s.calls} calls, $${s.dollars.toFixed(3)}`).join("\n"));
console.log(`largest saved values: ${Object.entries(most).map(([k, n]) => `${k} ${Math.round(n / 1000)}KB`).join(", ")}`);
const run = await store.get("run");
if (run?.report) fs.writeFileSync(file("report"), JSON.stringify(run.report, null, 1));
if (run?.report) console.log(JSON.stringify({ ...run.report, unread: run.report.unread.length, rewritten: run.report.rewritten.length, keptFromClaude: run.report.keptFromClaude.length }, null, 1));
process.exit(0);
