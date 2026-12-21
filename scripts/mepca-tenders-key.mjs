// Tell MEPCA's site which token the weekly contract list will arrive with.
//
//   node --env-file=<app .env> --import ./scripts/_register.mjs scripts/mepca-tenders-key.mjs [--check]
//
// Run once, and again only if PULSE_TOKEN changes. The app works the token out
// from PULSE_TOKEN (mepcaToken in lib/contract-leads.js); this saves the same one
// in WordPress as mepca_tenders_token. It goes down the SSH connection's input,
// never on a command line, and is never printed. --check changes nothing: it says
// whether the site already has the right one.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mepcaToken } from "../lib/contract-leads.js";

const CHECK = process.argv.includes("--check");
const token = mepcaToken();

const projects = path.dirname(fileURLToPath(import.meta.url)).split(/cogent-incubator[\\/]/)[0];
const env = Object.fromEntries(
  fs
    .readFileSync(path.join(projects, "mepca-website/.env"), "utf8")
    .split(/\r?\n/)
    .map((l) => l.match(/^\s*(MEPCA_\w+)\s*=\s*"?([^"]*)"?\s*$/))
    .filter(Boolean)
    .map((m) => [m[1], m[2].trim()])
);
if (!env.MEPCA_SSH_HOST || !env.MEPCA_SSH_USER) throw new Error("MEPCA_SSH_HOST and MEPCA_SSH_USER are not in mepca-website/.env");
const root = env.MEPCA_DOCROOT || "www/mepca-engineering.com/public_html";

/** Run PHP inside WordPress. The token arrives on STDIN as $t. Its answer is one word. */
const php = (code) =>
  new Promise((ok, no) => {
    const cmd = `cd '${root}' && wp --skip-themes eval '$t = trim(stream_get_contents(STDIN)); if (!preg_match("/^[0-9a-f]{64}$/", $t)) { echo "GARBLED"; return; } ${code}'`;
    const args = ["-i", path.join(os.homedir(), ".ssh/cogent-deploy"), "-o", "BatchMode=yes", "-o", "ConnectTimeout=20", "-o", "StrictHostKeyChecking=accept-new", "-p", "18765", `${env.MEPCA_SSH_USER}@${env.MEPCA_SSH_HOST}`, cmd];
    const p = execFile("ssh", args, { encoding: "utf8", timeout: 90_000 }, (e, out, err) => {
      const said = String(out).trim().split("\n").pop().trim();
      if (!e && /^(SAME|DIFFERENT|EMPTY|NOPLUGIN)$/.test(said)) ok(said);
      else no(new Error(`MEPCA's site did not answer as expected: ${(e ? String(err).trim().split("\n").pop() || "the connection failed" : said).replaceAll(token, "(token)").replace(/\S+@\S+/g, "the host").slice(0, 160)}`));
    });
    p.stdin.on("error", () => {});
    p.stdin.end(token);
  });

const look = 'if (!function_exists("mepca_tn_handle_issue")) { echo "NOPLUGIN"; return; } $o = (string) get_option("mepca_tenders_token", ""); echo $o === "" ? "EMPTY" : (hash_equals($o, $t) ? "SAME" : "DIFFERENT");';

let state = await php(look);
if (state === "NOPLUGIN") throw new Error("the tenders plugin is not on MEPCA's site");
if (state === "SAME") console.log("MEPCA's site already has the right token. Nothing to do.");
else if (CHECK) console.log(`MEPCA's site has ${state === "EMPTY" ? "no token yet" : "a different token"}. Run this again without --check to set it.`);
else {
  state = await php(`update_option("mepca_tenders_token", $t, false); wp_cache_delete("mepca_tenders_token", "options"); ${look}`);
  if (state !== "SAME") throw new Error("the token did not save");
  console.log("Done. MEPCA's site will now accept its weekly list from the app.");
}
