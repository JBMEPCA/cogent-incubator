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
import { firmName, latestRelease, noticeUrl, slim } from "@/lib/contract-notices.js";

const SLUG = "fleet-magazine";
const WORDS = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
const squash = (s) => String(s || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().toLowerCase();

/** Every word of the notice a person wrote. */
export function noticeText(r) {
  const parts = [r.tender, ...(r.tender?.lots || []), ...(r.awards || []), ...(r.contracts || [])].flatMap((p) => [
    p?.title,
    p?.description,
    ...(p?.items || []).map((i) => i.description),
  ]);
  return squash(parts.filter(Boolean).join(" . "));
}

/** The quoted numbers must add up to the count: "2 x A, 1 x B & 6 x C" is nine. */
export function saysCount(pick) {
  const said = pick.numbers || [pick.count];
  const quote = squash(pick.proof);
  const each = said.every((n) => new RegExp(`(^|[^\\d.])${n}([^\\d.]|$)|\\b${WORDS[n] || "\\d{99}"}\\b${n === 1 ? "|^(purchase|supply) of an? " : ""}`).test(quote));
  return each && said.reduce((a, b) => a + b, 0) === pick.count;
}

function monthsOf(length) {
  const m = /^(\d+) (month|year)s?$/.exec(length || "");
  return m ? Number(m[1]) * (m[2] === "year" ? 12 : 1) : 0;
}

/** Why a deal cannot be shown, or "" when every part of it is proven. */
export function fault(pick, r) {
  const n = r && slim(r);
  if (!n) return "is not on the register";
  const live = (r.contracts || []).filter((c) => c.status === "active" && c.dateSigned);
  if (n.stage !== "won" || live.length !== 1) return `does not have one signed, active contract (${live.length})`;
  if (new Date(live[0].dateSigned) > new Date()) return "is dated in the future";
  if (!n.value) return "has no value";
  if (n.winnerCount !== 1) return `has ${n.winnerCount} suppliers sharing the value`;
  if (!squash(pick.proof) || !noticeText(r).includes(squash(pick.proof))) return `does not say "${pick.proof}"`;
  if (pick.kind !== "tech" && !saysCount(pick)) return `does not prove ${pick.count} were bought`;
  if (pick.kind === "lease" && !monthsOf(n.length)) return "is a lease with no fixed length";
  return "";
}

export function rowOf(pick, r) {
  const n = slim(r);
  const signed = r.contracts.find((c) => c.status === "active" && c.dateSigned).dateSigned;
  return {
    kind: pick.kind,
    what: pick.what,
    who: pick.who,
    winner: pick.winner || firmName(n.winners[0]),
    count: pick.count || 0,
    value: n.value,
    gross: n.gross,
    months: pick.kind === "lease" ? monthsOf(n.length) : 0,
    length: n.length,
    signed: new Date(signed).toLocaleDateString("sv-SE", { timeZone: "Europe/London" }),
    url: noticeUrl(n.id),
    used: !!pick.used,
    mixed: !!pick.numbers,
    free: !!pick.free,
    why: pick.why || "",
  };
}

async function prove(from, to) {
  const { period, picks, notes } = JSON.parse(fs.readFileSync(from, "utf8"));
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
  const each = (id) => {
    const r = rows.find((x) => x.id === id);
    if (!r) throw new Error(`a note uses ${id}, which is not in the list`);
    return { ...r, each: Math.round(r.value / r.count) };
  };
  const gbp = (n) => `£${Math.round(n).toLocaleString("en-GB")}`;
  // {id.each}, {id.winner} and {a-b} are filled from the proven rows.
  const fill = (s) =>
    s
      .replace(/\{(\w+)-(\w+)\}/g, (_, a, b) => gbp(Math.round((each(a).each - each(b).each) / 100) * 100))
      .replace(/\{(\w+)\.each\}/g, (_, id) => gbp(each(id).each))
      .replace(/\{(\w+)\.winner\}/g, (_, id) => each(id).winner)
      .replace(/\{(\w+)\.signed\}/g, (_, id) => new Date(each(id).signed).toLocaleDateString("en-GB", { month: "long", year: "numeric" }));
  if (bad.length) {
    console.log(`REFUSED. ${rows.length} proven, ${bad.length} not:\n- ${bad.join("\n- ")}`);
    process.exitCode = 1;
    return;
  }
  const filled = (notes || []).map((n) => ({ title: fill(n.title), text: fill(n.text) }));
  const issue = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/London" });
  fs.writeFileSync(to, JSON.stringify({ issue, period, notes: filled, rows: rows.map(({ id, ...r }) => r) }, null, 1));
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
