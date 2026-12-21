// Rehearse a monthly tracker: real pages, real readings, real checks, and nothing
// published or saved to the database.
//
//   node --env-file=<.env> --import ./scripts/_register.mjs scripts/watched-list-trial.mjs gym|retail|senior <folder> [--now=2027-02-09]
//
// Works in the same 240-second goes as the live job. What it would have published
// is written to <folder>/issue.json. Run it again to carry on; delete run.json to
// start the month over.
import fs from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { costOf } from "../lib/agents/registry.js";
import { meteringBuffer, runMetered } from "../lib/agents/meter.js";
import { runList, webSearch } from "../lib/watched-list.js";

const [which, folder] = process.argv.slice(2);
const cfg = { gym: async () => (await import("../lib/gym-fees.js")).GYM, retail: async () => (await import("../lib/retail-pay.js")).RETAIL, senior: async () => (await import("../lib/village-tracker.js")).SENIOR }[which];
if (!cfg || !folder) throw new Error("usage: watched-list-trial.mjs gym|retail|senior <folder>");
const list = await cfg();
fs.mkdirSync(folder, { recursive: true });
const file = (name) => path.join(folder, `${name}.json`);
const store = {
  get: async (n) => (fs.existsSync(file(n)) ? JSON.parse(fs.readFileSync(file(n), "utf8")) : null),
  set: async (n, d) => fs.writeFileSync(file(n), JSON.stringify(d, null, 1)),
};
const day = (process.argv.find((a) => a.startsWith("--now=")) || "").slice(6);
const now = day ? new Date(`${day}T10:00:00Z`) : new Date();
const client = new Anthropic();
let cost = 0;
let calls = 0;
const think = async ({ system, user, model, maxTokens, effort }) => {
  const res = await client.messages.stream({ model, max_tokens: maxTokens, thinking: { type: "adaptive" }, ...(effort ? { output_config: { effort } } : {}), system, messages: [{ role: "user", content: user }] }).finalMessage();
  cost += costOf(model, res.usage);
  calls++;
  if (res.stop_reason === "max_tokens") throw new Error("reply truncated");
  return res.content.filter((b) => b.type === "text").map((b) => b.text).join("");
};
const metered = meteringBuffer();
let searches = 0;
const search = async (...a) => {
  const r = await runMetered(metered, () => webSearch(...a));
  searches += r.searches;
  return r;
};
for (let go = 1; go <= 6; go++) {
  const started = Date.now();
  const r = await runList({ slug: list.slug }, list, store, { think, search, now, deadline: started + 240_000, progress: async (t) => console.log("  ", t), publish: async (issue) => fs.writeFileSync(file("issue"), JSON.stringify(issue, null, 1)) });
  console.log(`go ${go}: ${Math.round((Date.now() - started) / 1000)}s, ${calls} readings $${cost.toFixed(3)}, ${searches} searches $${(metered.cost + searches * 0.01).toFixed(3)}. ${r.summary}`);
  if (r.done || r.held) break;
}
const { report } = await store.get("run");
console.log(JSON.stringify(report, null, 1).slice(0, 9000));
process.exit(0);
