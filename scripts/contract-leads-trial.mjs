// Rehearse a title's contract list: real notices, real writing, real checks, and
// nothing published, emailed or saved to the database.
//
//   node --env-file=.env --import ./scripts/_register.mjs scripts/contract-leads-trial.mjs fm-weekly <folder>
//
// Runs in the same 235-second goes as the live job, so it shows how many ticks
// a week needs. What it would have published is written to <folder>/issue.json
// and the email to <folder>/email.html. Run it again to carry on or repeat.
import fs from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { prisma } from "../lib/prisma.js";
import { costOf } from "../lib/agents/registry.js";
import { GUESTS, LEADS, runIssue } from "../lib/contract-leads.js";
import { renderLeadsEmail, subjectOf } from "../lib/contract-leads-email.js";

const [slug = "fm-weekly", folder] = process.argv.slice(2);
if (!folder || !LEADS[slug]) throw new Error("usage: contract-leads-trial.mjs <slug> <folder>");
fs.mkdirSync(folder, { recursive: true });
const file = (name) => path.join(folder, `${name}.json`);
const store = {
  get: async (name) => (fs.existsSync(file(name)) ? JSON.parse(fs.readFileSync(file(name), "utf8")) : null),
  set: async (name, data) => fs.writeFileSync(file(name), JSON.stringify(data)),
};

const guest = GUESTS[slug];
const site = guest ? { slug, name: guest.name } : await prisma.site.findUnique({ where: { slug } });
const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
let cost = 0;
const think = async ({ system, user, model, maxTokens, effort }) => {
  const res = await client.messages
    .stream({
      model,
      max_tokens: maxTokens,
      thinking: { type: "adaptive" },
      ...(effort ? { output_config: { effort } } : {}),
      system,
      messages: [{ role: "user", content: user }],
    })
    .finalMessage();
  cost += costOf(model, res.usage);
  if (res.stop_reason === "max_tokens") throw new Error("reply cut off");
  return res.content.filter((b) => b.type === "text").map((b) => b.text).join("");
};

const cfg = LEADS[slug];
for (let go = 1; go <= 12; go++) {
  const started = Date.now();
  const r = await runIssue(site, cfg, store, {
    think,
    deadline: started + 235_000,
    progress: async (t) => console.log("  ", t),
    publish: async (issue) => {
      fs.writeFileSync(file("issue"), JSON.stringify(issue, null, 1));
      return { ok: true, link: "https://example.com/contract-leads/?pass=trial" };
    },
    send: async (run) => {
      if (guest) return { note: "Trial only. The app does not email this title's readers." };
      fs.writeFileSync(path.join(folder, "email.html"), renderLeadsEmail({ site, cfg, run, logoUrl: "", logoWidth: 190 }));
      return { note: `Trial only. Subject: ${subjectOf(cfg, run)}` };
    },
  });
  console.log(`go ${go}: ${Math.round((Date.now() - started) / 1000)}s, $${cost.toFixed(3)} so far, ${r.summary}`);
  if (r.done) break;
}
process.exit(0);
