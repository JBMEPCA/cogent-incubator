// Rehearse the Green Fee Tracker: real course websites, real model readings,
// real checks, and nothing saved to the database or published to the live site.
//
//   node --env-file=.env --import ./scripts/_register.mjs scripts/green-fees-trial.mjs <folder> [how-many-courses]
//
// The list goes to <folder>/issue.json and what happened to each course to
// <folder>/run.json. Run it again to carry on where it stopped.
import fs from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { costOf } from "../lib/agents/registry.js";
import { FEES, runList } from "../lib/green-fees.js";

const [folder, limit] = process.argv.slice(2);
if (!folder) throw new Error("usage: green-fees-trial.mjs <folder> [how-many-courses]");
fs.mkdirSync(folder, { recursive: true });
const file = (name) => path.join(folder, `${name}.json`);
const store = {
  get: async (name) => (fs.existsSync(file(name)) ? JSON.parse(fs.readFileSync(file(name), "utf8")) : null),
  set: async (name, data) => fs.writeFileSync(file(name), JSON.stringify(data, null, 1)),
};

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

const cfg = { ...FEES["golf-resort-magazine"], ...(limit ? { fewest: 1 } : {}) };
for (let go = 1; go <= 20; go++) {
  const started = Date.now();
  const r = await runList({ name: "Golf Resort Magazine" }, cfg, store, {
    think,
    deadline: started + 230_000,
    limit: limit ? Number(limit) : Infinity,
    progress: async (t) => console.log("  ", t),
    publish: async (issue) => fs.writeFileSync(file("issue"), JSON.stringify(issue, null, 1)),
  });
  console.log(`go ${go}: ${Math.round((Date.now() - started) / 1000)}s, $${cost.toFixed(2)} so far, ${r.summary}`);
  if (r.done) break;
}
process.exit(0);
