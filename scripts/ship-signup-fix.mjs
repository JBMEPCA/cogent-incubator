// Put the 21 December 2026 sign-up form fix on all 14 reader-page sites.
//
//   node --env-file=<app .env> --import ./scripts/_register.mjs scripts/ship-signup-fix.mjs [--check]
//
// One script file per site. A site is changed only if the file it has now is the
// one the fix was tested against, so newer work is never overwritten. Each is
// swapped in whole, the host's cache cleared, and the file read back.
// --check changes nothing. Safe to run again: sites already done are skipped.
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
const IW = "assets/js/inspection-watch.js";

const PARENT = { was: "3c4e87c86b11e67988791259e35a91cc", src: "cogent-base-theme/.claude/worktrees/leads/cogent-base/assets/js/leads.js", parent: true, rel: "assets/js/leads.js" };
const JOBS = [
  ...["fm-weekly", "smart-sme", "stadium-arena-business", "fleet-magazine", "airport-business-magazine", "smart-farming-news", "golf-resort-magazine", "gym-business-news", "barbering-business", "senior-lifestyle-business", "data-centre-today"].map((slug) => ({ slug, ...PARENT })),
  { slug: "nursery-daily", was: "0979789964a46e7d0b6bb23783634769", src: `nursery-daily-website/.claude/worktrees/inspection-watch/child/${IW}`, rel: IW },
  { slug: "dental-business-news", was: "e8c45301bfcb3301e02105f4e1231545", src: `dental-business-news-website/.claude/worktrees/inspection-watch/child/${IW}`, rel: IW },
  { slug: "mepca", was: "ffa7c1d9f111ccc4ea1e2b19c2c1a3f5", src: "mepca-website/.claude/worktrees/tenders/mu-plugins/mepca-tenders/tenders.js" },
];

/** Where the file sits on the host, and how to reach it. */
async function target(job) {
  const key = (p) => p.replace(/^~/, os.homedir());
  if (job.slug === "mepca") {
    const env = Object.fromEntries(fs.readFileSync(path.join(projects, "mepca-website/.env"), "utf8").split(/\r?\n/).map((l) => l.match(/^\s*(MEPCA_\w+)\s*=\s*"?([^"]*)"?\s*$/)).filter(Boolean).map((m) => [m[1], m[2].trim()]));
    const root = env.MEPCA_DOCROOT || "www/mepca-engineering.com/public_html";
    return { root, file: `${root}/wp-content/mu-plugins/mepca-tenders/tenders.js`, ssh: ["-i", key("~/.ssh/cogent-deploy"), "-p", "18765", `${env.MEPCA_SSH_USER}@${env.MEPCA_SSH_HOST}`] };
  }
  const site = await prisma.site.findUnique({ where: { slug: job.slug } });
  const s = (await siteCredentials(site.id)).creds.sftp;
  const theme = s.themePath.replace(/\/$/, "");
  const dir = job.parent ? `${path.posix.dirname(theme)}/cogent-base` : theme;
  return { root: theme.replace(/\/wp-content\/.*$/, ""), file: `${dir}/${job.rel}`, ssh: ["-i", key(s.privateKeyPath), "-p", String(s.port || 18765), `${s.username}@${s.host}`] };
}

const run = (t, cmd, input) =>
  new Promise((ok, no) => {
    const p = execFile("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=20", "-o", "StrictHostKeyChecking=accept-new", ...t.ssh, cmd], { encoding: "buffer", timeout: 90_000 }, (e, out, err) => (e ? no(new Error((String(err).trim().split("\n").pop() || e.message).replace(/\S+@\S+/g, "the host").slice(0, 160))) : ok(out)));
    p.stdin.end(input);
  });

async function ship(job) {
  const next = tidy(fs.readFileSync(path.join(projects, job.src)));
  if (!next.includes("trap.value")) throw new Error("our copy does not have the fix in it");
  const t = await target(job);
  const now = md5(await run(t, `cat '${t.file}'`));
  if (now !== md5(next)) {
    if (now !== job.was) throw new Error("the live file has changed since the fix was tested, so it was left alone");
    if (CHECK) return "ready";
    await run(t, `cat > '${t.file}.new' && mv '${t.file}.new' '${t.file}'`, next);
    if (md5(await run(t, `cat '${t.file}'`)) !== md5(next)) throw new Error("uploaded, but the file on the host does not match");
  } else if (CHECK) return "already done";
  await run(t, `cd '${t.root}' && (wp sg purge >/dev/null 2>&1 || true)`);
  return "fixed";
}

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
console.log(failed ? `\n${failed} not done. Send this to Claude.` : CHECK ? "\nAll ready. Nothing was changed." : "\nAll 14 done.");
process.exit(failed ? 1 : 0);
