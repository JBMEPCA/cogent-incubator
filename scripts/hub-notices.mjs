// What JB sees and does not see in the hub inbox (17 Dec 2026):
//
//   out of sight   bounces, and auto-replies to the newsletters
//   stands out     website enquiries and new subscribers: unread, with a
//                  coloured label saying which
//
//   node --import ./scripts/node-resolve-hook.mjs --env-file=.env scripts/hub-notices.mjs
//   ... --apply              write (default is a dry run)
//   ... --tidy 30            also sort mail already in the inbox, N days back
//   ... --unread 2026-12-10  with --tidy, mark notices since this date unread
//
// Only the hub's filters change. Each title's own mailbox keeps everything, and
// the engines find bounces by searching all mail, so archiving hides nothing
// from them. Safe to re-run. Run it again after adding a title.
import { PrismaClient } from "@prisma/client";
import { writeFileSync } from "node:fs";
import { decryptJson } from "../lib/crypto.js";
import { getGoogleAccessToken } from "../lib/google.js";
import { TITLE_LABEL, DISPLAY } from "../lib/inbox-labels.js";
import { BOUNCE_FROM, AUTO_REPLY, NOTICE_SUBJECT, forwardedCopies, newsletterAutoReplies, siteSenders } from "../lib/hub-rules.js";

const HUB = process.env.GMAIL_HUB || "jb@smartsme.co.uk";
const APPLY = process.argv.includes("--apply");
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i === -1 ? null : process.argv[i + 1]; };
const API = "https://gmail.googleapis.com/gmail/v1/users/me";
const say = (s) => console.log(`${APPLY ? "" : "[dry run] "}${s}`);

const prisma = new PrismaClient();
const creds = await prisma.siteCredential.findMany({ where: { kind: "outreach" }, select: { payloadEnc: true, site: { select: { slug: true } } } });
await prisma.$disconnect();
const emails = creds.filter((c) => TITLE_LABEL[c.site.slug]).map((c) => decryptJson(c.payloadEnc).fromEmail?.toLowerCase()).filter(Boolean);
// Every rule below lists every title, so a missing one must stop the run.
if (emails.length !== Object.keys(TITLE_LABEL).length) throw new Error(`expected ${Object.keys(TITLE_LABEL).length} titles, got ${emails.length}`);
const feeders = emails.filter((e) => e !== HUB);

const token = await getGoogleAccessToken(["https://www.googleapis.com/auth/gmail.modify", "https://www.googleapis.com/auth/gmail.settings.basic"], HUB);
async function api(path, method = "GET", body) {
  const res = await fetch(`${API}${path}`, { method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path.split("?")[0]} -> ${res.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : {};
}

// ------------------------------------------------------------------ labels ---
const ids = new Map(((await api("/labels")).labels || []).map((l) => [l.name, l.id]));
for (const kind of Object.keys(NOTICE_SUBJECT)) {
  const { name, color } = DISPLAY[kind];
  if (ids.has(name)) continue;
  say(`create label ${name}`);
  if (!APPLY) { ids.set(name, `PENDING:${name}`); continue; }
  const body = { name, labelListVisibility: "labelShow", messageListVisibility: "show" };
  const made = await api("/labels", "POST", { ...body, color }).catch((e) => { console.log(`  colour refused: ${e.message}`); return api("/labels", "POST", body); });
  ids.set(name, made.id);
}

// ----------------------------------------------------------------- filters ---
const live = (await api("/settings/filters")).filter || [];
const NOISE = ids.get("Topics/Noise");
const SITES = siteSenders(emails);
const BURY = { addLabelIds: [NOISE], removeLabelIds: ["INBOX", "SPAM", "UNREAD"] };
const unspam = (f) => !(f.action?.addLabelIds || []).length && JSON.stringify(f.action?.removeLabelIds || []) === '["SPAM"]';
const has = (f, re) => re.test(f.criteria?.query || "");

const wanted = [
  { what: "bounces: archived, never spam", query: BOUNCE_FROM, action: BURY },
  { what: "newsletter auto-replies by looser subject: archived", query: newsletterAutoReplies(emails), action: BURY },
  { what: "interview replies: never spam, bounces excepted", query: `subject:("Featuring you in" OR "Seven questions for") -from:me -${BOUNCE_FROM}`, action: { removeLabelIds: ["SPAM"] } },
  ...forwardedCopies(feeders).map((query, i) => ({ what: `forwarded copies part ${i + 1}: never spam, bounces and auto-replies excepted`, query, action: { removeLabelIds: ["SPAM"] } })),
  ...Object.entries(NOTICE_SUBJECT).map(([kind, subject]) => ({
    what: `${DISPLAY[kind].name}: labelled, never spam`,
    query: `${SITES} ${subject}`,
    action: { addLabelIds: [ids.get(DISPLAY[kind].name)], removeLabelIds: ["SPAM"] },
  })),
];
const drop = live.filter((f) =>
  unspam(f) && (has(f, /^from:\(mailer-daemon/) || has(f, /^subject:\("Featuring you in"/) || has(f, /^\(?to:\(jb@.*deliveredto:\(/)));
// The two noise rules that match noreply@ and promotions: same rule, with the
// websites' own notices left alone.
for (const f of live.filter((x) => (x.action?.removeLabelIds || []).includes("INBOX") && has(x, /^\((category:promotions|from:\(no-reply)/))) {
  drop.push(f);
  const base = f.criteria.query.replace(/ -from:\(?noreply@.*$/, "");
  wanted.push({ what: "noise rule, websites' own notices excepted", query: `${base} -${SITES}`, action: f.action });
}
const sig = (q, a) => JSON.stringify([q, [...(a.addLabelIds || [])].sort(), [...(a.removeLabelIds || [])].sort()]);
const want = new Set(wanted.map((w) => sig(w.query, w.action)));
const have = new Set(live.map((f) => sig(f.criteria?.query, f.action || {})));

for (const w of wanted) if (w.query.length > 1500) throw new Error(`${w.what}: ${w.query.length} characters, Gmail's limit is 1500`);
const stale = drop.filter((f) => !want.has(sig(f.criteria.query, f.action)));
if (APPLY && stale.length) {
  const file = `hub-filters-before-${Date.now()}.json`;
  writeFileSync(file, JSON.stringify(live, null, 1));
  console.log(`every filter as it was: ${file}`);
}
// New ones first, so no message slips between the two.
for (const w of wanted) {
  if (have.has(sig(w.query, w.action))) continue;
  say(`add (${w.query.length} chars) ${w.what}`);
  if (APPLY) await api("/settings/filters", "POST", { criteria: { query: w.query }, action: w.action });
}
for (const f of stale) {
  say(`delete ${f.criteria.query.slice(0, 90)}`);
  if (APPLY) await api(`/settings/filters/${f.id}`, "DELETE");
}

// ------------------------------------------------------- what is already in ---
const days = Number(arg("tidy") || 0);
if (days) {
  const find = async (q) => {
    const out = []; let page;
    do {
      const r = await api(`/messages?q=${encodeURIComponent(q)}&maxResults=500${page ? `&pageToken=${page}` : ""}`);
      out.push(...(r.messages || []).map((m) => m.id)); page = r.nextPageToken;
    } while (page);
    return out;
  };
  const change = async (list, body) => { for (let i = 0; i < list.length; i += 900) await api("/messages/batchModify", "POST", { ids: list.slice(i, i + 900), ...body }); };
  const news = `to:(${emails.map((e) => `news@news.${e.split("@")[1]}`).join(" OR ")})`;
  const bury = new Set();
  for (const q of [BOUNCE_FROM, `${news} ${AUTO_REPLY}`, newsletterAutoReplies(emails)]) {
    const l = await find(`in:inbox newer_than:${days}d ${q}`);
    say(`archive ${l.length}: ${q.slice(0, 60)}`);
    l.forEach((x) => bury.add(x));
  }
  const undo = { archived: [...bury], notices: {} };
  if (APPLY) await change([...bury], { addLabelIds: [NOISE], removeLabelIds: ["INBOX", "UNREAD"] });
  const since = arg("unread");
  for (const [kind, subject] of Object.entries(NOTICE_SUBJECT)) {
    const l = await find(`newer_than:${days}d ${SITES} ${subject}`);
    const fresh = since ? await find(`after:${since.replace(/-/g, "/")} ${SITES} ${subject}`) : [];
    say(`${DISPLAY[kind].name}: label ${l.length}, mark ${fresh.length} unread`);
    undo.notices[kind] = { labelled: l, unread: fresh };
    if (!APPLY) continue;
    const old = ["Topics/Noise", "Noise"].map((n) => ids.get(n)).filter(Boolean);
    await change(l, { addLabelIds: [ids.get(DISPLAY[kind].name)], removeLabelIds: old });
    await change(fresh, { addLabelIds: ["UNREAD", "INBOX"] });
  }
  if (APPLY) { const file = `hub-tidy-${Date.now()}.json`; writeFileSync(file, JSON.stringify(undo)); console.log(`what was changed: ${file}`); }
}
console.log(APPLY ? "Applied." : "Dry run only. Re-run with --apply.");
