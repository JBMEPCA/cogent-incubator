// "What fleets are really paying" on The Fleet Magazine: prove the list, then load it.
//
//   node --no-warnings --import ./scripts/_register.mjs scripts/fleet-prices.mjs reports/fleet-prices-picks.json out.json
//   ... --env-file=<.env> scripts/fleet-prices.mjs --load out.json        (changes the live site)
//
// The picks file names each deal and quotes the words in the notice that say how
// many were bought. Nothing else about a deal is typed by hand: the value, the
// supplier, the date signed and the length all come from the register, fetched
// fresh on each run. A deal is refused, by name, when
//   - the contract is not signed and active
//   - the quote is not in the notice, word for word, or does not carry the number
//   - it has no value, or it is a lease with no fixed length
// One refusal stops the whole list, so a doubtful price cannot slip through.

import fs from "node:fs";
import { fault, fillNote, periodOf, rowOf } from "@/lib/fleet-prices.js";
import { latestRelease } from "@/lib/contract-notices.js";

// The checks live in lib/fleet-prices.js, shared with the monthly job.
export { fault, rowOf };

const SLUG = "fleet-magazine";

async function prove(from, to) {
  const { picks, notes } = JSON.parse(fs.readFileSync(from, "utf8"));
  const held = `${to}.notices`;
  const seen = fs.existsSync(held) ? JSON.parse(fs.readFileSync(held, "utf8")) : {};
  const rows = [];
  const bad = [];
  for (const pick of picks) {
    // Kept beside the output so a run cut short by the register's limit carries on.
    seen[pick.ocid] ||= await latestRelease(pick.ocid, Date.now() + 25 * 60e3);
    fs.writeFileSync(held, JSON.stringify(seen));
    const why = fault(pick, seen[pick.ocid]);
    if (why) bad.push(`${pick.what}, ${pick.who}: ${why}`);
    else rows.push({ ...rowOf(pick, seen[pick.ocid]), id: pick.id });
  }
  const fill = (t) => fillNote(t, rows);
  if (bad.length) {
    console.log(`REFUSED. ${rows.length} proven, ${bad.length} not:\n- ${bad.join("\n- ")}`);
    process.exitCode = 1;
    return;
  }
  const filled = (notes || []).map((n) => ({ title: fill(n.title), text: fill(n.text) }));
  const issue = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/London" });
  fs.writeFileSync(to, JSON.stringify({ issue, period: periodOf(rows), notes: filled, rows: rows.map(({ id, published, ...r }) => r) }, null, 1));
  console.log(`${rows.length} deals proven against the register, written to ${to}`);
}

async function load(file) {
  const { getSiteContext } = await import("@/lib/site.js");
  const wordpress = (await getSiteContext(SLUG))?.creds?.wordpress;
  if (!wordpress?.url) throw new Error(`no WordPress credential for ${SLUG}`);
  const res = await fetch(`${wordpress.url.replace(/\/$/, "")}/wp-json/fleet/v1/prices`, {
    method: "POST",
    headers: {
      authorization: `Basic ${Buffer.from(`${wordpress.username}:${wordpress.appPassword}`).toString("base64")}`,
      "content-type": "application/json",
      "user-agent": "CogentBot/1.0",
    },
    body: fs.readFileSync(file, "utf8"),
    signal: AbortSignal.timeout(60_000),
  });
  console.log(res.status, await res.text());
  if (!res.ok) process.exitCode = 1;
}

const [, self, a, b] = process.argv;
if (/fleet-prices\.mjs$/.test(self || "")) await (a === "--load" ? load(b) : prove(a, b));
