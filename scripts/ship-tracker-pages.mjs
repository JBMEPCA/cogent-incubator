// Put the small page changes the automatic trackers need on Retail and Golf.
//
//   node --env-file=<app .env> --import ./scripts/_register.mjs scripts/ship-tracker-pages.mjs [--check]
//
// Retail: the page copes when no next minimum wage has been set (April to about
// November), and both pages stop saying we keep a copy of every page we read. A
// file is changed only if the one on the site is the one this was tested against.
// PHP is checked by the host's own PHP first, and if the home page or the tracker
// stops loading the old file goes straight back. --check changes nothing.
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

const JOBS = [
  { slug: "retail-business-magazine", page: "shop-floor-pay-tracker", want: "Shop Floor Pay", files: [
    { rel: "inc/shop-floor-pay.php", was: "6122978044c4509acdfeefebc452fd9b", src: "retail-business-magazine-website/child/inc/shop-floor-pay.php" },
    { rel: "inc/shop-floor-pay-page.php", was: "41c85a398087685bd915034d6f7eca0a", src: "retail-business-magazine-website/child/inc/shop-floor-pay-page.php" },
  ] },
  { slug: "golf-resort-magazine", page: "green-fee-tracker", want: "Green Fee", files: [
    { rel: "inc/green-fees-page.php", was: "d3b93ee8016e1bd08defe5ef47600db7", src: "golf-resort-magazine-website/child/inc/green-fees-page.php" },
  ] },
];

/** Where the file sits on the host, and how to reach it. */
async function target(job) {
  const key = (p) => p.replace(/^~/, os.homedir());
  const site = await prisma.site.findUnique({ where: { slug: job.slug } });
  const s = (await siteCredentials(site.id)).creds.sftp;
  const theme = s.themePath.replace(/\/$/, "");
  return { root: theme.replace(/\/wp-content\/.*$/, ""), dir: theme, home: `${(await siteCredentials(site.id)).creds.wordpress.url.replace(/\/$/, "")}/`, ssh: ["-i", key(s.privateKeyPath), "-p", String(s.port || 18765), `${s.username}@${s.host}`] };
}

const run = (t, cmd, input) =>
  new Promise((ok, no) => {
    const p = execFile("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=20", "-o", "StrictHostKeyChecking=accept-new", ...t.ssh, cmd], { encoding: "buffer", timeout: 90_000 }, (e, out, err) => (e ? no(new Error((String(err).trim().split("\n").pop() || e.message).replace(/\S+@\S+/g, "the host").slice(0, 160))) : ok(out)));
    p.stdin.end(input);
  });

/** True when the home page and the tracker both load whole, past the cache. */
async function loads(home, job) {
  return (await whole(home, "")) && whole(`${home}${job.page}/`, job.want);
}
async function whole(url, want) {
  try {
    const res = await fetch(`${url}?page-check=${Date.now()}`, { signal: AbortSignal.timeout(40_000) });
    const html = await res.text();
    return res.ok && /<\/html>/i.test(html) && html.includes(want);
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
    const file = `${t.dir}/${f.rel}`;
    const now = await run(t, `cat '${file}'`);
    if (md5(now) === md5(next)) continue;
    if (md5(now) !== f.was) throw new Error(`${f.rel} on the site has changed since this was tested, so it was left alone`);
    const lint = String(await run(t, "php -l 2>&1 || true", next));
    if (!/No syntax errors/.test(lint)) throw new Error(`the host's PHP would not accept ${f.rel}`);
    ready++;
    undo.push({ file, now, next });
  }
  if (CHECK) return ready ? `ready, ${ready} to change` : "already done";

  const put = (file, data) => run(t, `T=$(mktemp ~/.tracker-page.XXXXXX) && cat > "$T" && chmod 644 "$T" && mv "$T" '${file}'`, data);
  const purge = () => run(t, `cd '${t.root}' && (wp sg purge >/dev/null 2>&1 || true)`);
  try {
    for (const u of undo) {
      await put(u.file, u.next);
      if (md5(await run(t, `cat '${u.file}'`)) !== md5(u.next)) throw new Error("the file on the host does not match");
    }
    await purge();
    if (!(await loads(t.home, job)) && !(await wait(8000).then(() => loads(t.home, job)))) throw new Error("the site did not load properly with it");
  } catch (e) {
    for (const u of undo) await put(u.file, u.now);
    await purge();
    throw new Error(`${e.message}, so the old version was put back`);
  }
  return ready ? "done, home page and tracker load" : "already done";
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
