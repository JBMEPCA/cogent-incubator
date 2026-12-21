// Put the 21 December 2026 sign-up form fix on every title.
//
//   node --env-file=<app .env> --import ./scripts/_register.mjs scripts/ship-signup-fix.mjs [--check]
//
// The reader pages went first (11 copies of leads.js, plus Nursery, Dental and
// MEPCA). This is the newsletter and enquiry forms. A file is changed only if the
// one on the site is the one the fix was tested against, so newer work is never
// overwritten. PHP is checked by the host's own PHP before it goes in, and if the
// home page stops loading the old file goes straight back. --check changes
// nothing. Safe to run again: files already done are skipped.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { prisma } from "../lib/prisma.js";
import { siteCredentials } from "../lib/site.js";

const CHECK = process.argv.includes("--check");
const here = path.dirname(fileURLToPath(import.meta.url));
const projects = path.join(here.split(/cogent-incubator[\\/]/)[0]);
const tidy = (b) => Buffer.from(b).toString("utf8").replace(/\r\n/g, "\n");
const md5 = (b) => crypto.createHash("md5").update(tidy(b)).digest("hex");

const TITLES = ["fm-weekly", "smart-sme", "stadium-arena-business", "fleet-magazine", "airport-business-magazine", "smart-farming-news", "golf-resort-magazine", "gym-business-news", "barbering-business", "senior-lifestyle-business", "data-centre-today", "nursery-daily", "dental-business-news", "retail-business-magazine", "travel-business-news"];
const THEME = "cogent-base-theme/.claude/worktrees/leads/cogent-base/";
const FILES = [
  { rel: "inc/newsletter.php", was: "99935efc4dc38fb5d94b056704f14b4e", src: `${THEME}inc/newsletter.php` },
  { rel: "inc/enquiries.php", was: "2265e8631c5c746c32df2ef06d142b3b", src: `${THEME}inc/enquiries.php` },
];
const JOBS = [
  ...TITLES.map((slug) => ({ slug, files: FILES })),
  { slug: "mepca", files: [{ rel: "mepca-newsletter.php", was: "b3ffe14c1f4a570851b316aa39940008", src: "mepca-website/.claude/worktrees/tenders/mu-plugins/mepca-newsletter.php" }] },
];

/** Where the file sits on the host, and how to reach it. */
async function target(job) {
  const key = (p) => p.replace(/^~/, os.homedir());
  if (job.slug === "mepca") {
    const env = Object.fromEntries(fs.readFileSync(path.join(projects, "mepca-website/.env"), "utf8").split(/\r?\n/).map((l) => l.match(/^\s*(MEPCA_\w+)\s*=\s*"?([^"]*)"?\s*$/)).filter(Boolean).map((m) => [m[1], m[2].trim()]));
    const root = env.MEPCA_DOCROOT || "www/mepca-engineering.com/public_html";
    return { root, dir: `${root}/wp-content/mu-plugins`, home: "https://mepca-engineering.com/", ssh: ["-i", key("~/.ssh/cogent-deploy"), "-p", "18765", `${env.MEPCA_SSH_USER}@${env.MEPCA_SSH_HOST}`] };
  }
  const site = await prisma.site.findUnique({ where: { slug: job.slug } });
  const s = (await siteCredentials(site.id)).creds.sftp;
  const theme = s.themePath.replace(/\/$/, "");
  return { root: theme.replace(/\/wp-content\/.*$/, ""), dir: `${path.posix.dirname(theme)}/cogent-base`, home: `${(await siteCredentials(site.id)).creds.wordpress.url.replace(/\/$/, "")}/`, ssh: ["-i", key(s.privateKeyPath), "-p", String(s.port || 18765), `${s.username}@${s.host}`] };
}

const run = (t, cmd, input) =>
  new Promise((ok, no) => {
    const p = execFile("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=20", "-o", "StrictHostKeyChecking=accept-new", ...t.ssh, cmd], { encoding: "buffer", timeout: 90_000 }, (e, out, err) => (e ? no(new Error((String(err).trim().split("\n").pop() || e.message).replace(/\S+@\S+/g, "the host").slice(0, 160))) : ok(out)));
    p.stdin.end(input);
  });

/** True when the home page loads, past the cache, with the new form box on it. */
async function loads(url) {
  try {
    const res = await fetch(`${url}?signup-check=${Date.now()}`, { signal: AbortSignal.timeout(40_000) });
    const html = await res.text();
    return res.ok && /<\/html>/i.test(html) && html.includes("press the button once more");
  } catch {
    return false;
  }
}

async function ship(job) {
  const t = await target(job);
  const undo = [];
  let ready = 0;
  for (const f of job.files) {
    const next = tidy(fs.readFileSync(path.join(projects, f.src)));
    if (!next.includes("press the button once more")) throw new Error(`our copy of ${f.rel} does not have the fix in it`);
    const file = `${t.dir}/${f.rel}`;
    const now = await run(t, `cat '${file}'`);
    if (md5(now) === md5(next)) continue;
    if (md5(now) !== f.was) throw new Error(`${f.rel} on the site has changed since the fix was tested, so it was left alone`);
    const lint = String(await run(t, "php -l 2>&1 || true", next));
    if (!/No syntax errors/.test(lint)) throw new Error(`the host's PHP would not accept ${f.rel}`);
    ready++;
    undo.push({ file, now, next });
  }
  if (CHECK) return ready ? `ready, ${ready} to change` : "already done";

  const put = (file, data) => run(t, `T=$(mktemp ~/.signup-fix.XXXXXX) && cat > "$T" && chmod 644 "$T" && mv "$T" '${file}'`, data);
  const purge = () => run(t, `cd '${t.root}' && (wp sg purge >/dev/null 2>&1 || true)`);
  try {
    for (const u of undo) {
      await put(u.file, u.next);
      if (md5(await run(t, `cat '${u.file}'`)) !== md5(u.next)) throw new Error("the file on the host does not match");
    }
    await purge();
    if (!(await loads(t.home)) && !(await wait(8000).then(() => loads(t.home)))) throw new Error("the home page did not load properly with it");
  } catch (e) {
    for (const u of undo) await put(u.file, u.now);
    await purge();
    throw new Error(`${e.message}, so the old version was put back`);
  }
  return ready ? "fixed, home page loads" : "already done, home page loads";
}

const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
let failed = 0;
const queue = [...JOBS];
await prisma.site.count().catch(() => new Promise((r) => setTimeout(r, 5000)));
await Promise.all(
  Array.from({ length: 5 }, async () => {
    while (queue.length) {
      const job = queue.shift();
      try {
        console.log(`${job.slug}: ${await ship(job)}`);
      } catch (e) {
        failed++;
        console.log(`${job.slug}: NOT DONE, ${e.message}`);
      }
    }
  })
);
console.log(failed ? `\n${failed} not done. Send this to Claude.` : CHECK ? "\nAll ready. Nothing was changed." : `\nAll ${JOBS.length} sites done.`);
process.exit(failed ? 1 : 0);
