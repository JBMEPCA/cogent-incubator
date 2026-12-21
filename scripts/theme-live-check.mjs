// Read-only. Copies named live theme files down and compares each with a git ref,
// to run before an upload that would replace them. The copies are kept as a backup.
//
//   node --env-file=<.env> scripts/theme-live-check.mjs --site=<slug> --repo=<theme repo> --files=functions.php,inc/x.php [--ref=origin/main]
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { prisma } from "../lib/prisma.js";
import { siteCredentials } from "../lib/site.js";

const arg = (k) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || "").slice(k.length + 3);
const files = arg("files").split(",").filter(Boolean);
const ref = arg("ref") || "origin/main";
const site = await prisma.site.findUnique({ where: { slug: arg("site") } });
if (!site || !files.length || !arg("repo")) throw new Error("needs --site, --repo and --files");
const { creds } = await siteCredentials(site.id);
await prisma.$disconnect();
const s = creds.sftp;

const out = path.join(os.homedir(), "theme-backups", `${site.slug}-${new Date().toISOString().slice(0, 16).replace(/:/g, "")}`);
const fwd = (p) => p.replace(/\\/g, "/");
const local = (f) => path.join(out, f.replace(/\//g, "__"));
fs.mkdirSync(out, { recursive: true });
const batch = path.join(out, "batch.txt");
fs.writeFileSync(batch, files.map((f) => `get "${s.themePath.replace(/\/$/, "")}/${f}" "${fwd(local(f))}"`).join("\n") + "\nquit\n");
execFileSync("sftp", ["-i", s.privateKeyPath.replace(/^~/, os.homedir()), "-o", "BatchMode=yes", "-b", batch, "-P", String(s.port || 18765), `${s.username}@${s.host}`], { stdio: ["ignore", "pipe", "pipe"], timeout: 60000 });
fs.rmSync(batch);

const tidy = (t) => t.replace(/\r/g, "").trimEnd();
let same = true;
for (const f of files) {
  const want = execFileSync("git", ["-C", arg("repo"), "show", `${ref}:child/${f}`], { encoding: "utf8", maxBuffer: 2e7 });
  const ok = tidy(want) === tidy(fs.readFileSync(local(f), "utf8"));
  same &&= ok;
  console.log(`${ok ? "SAME     " : "DIFFERENT"}  ${f}`);
}
console.log(`\nLive copies kept in ${out}`);
console.log(same ? "ALL SAME: safe to upload." : "STOP: do not upload. Tell Claude.");
process.exit(same ? 0 : 1);
