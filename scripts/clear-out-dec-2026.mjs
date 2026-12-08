/**
 * The 8 Dec 2026 clean-up JB approved: redirect 20 duplicate posts, and hide
 * 144 Airport posts from Google. Works from the two CSVs in reports/.
 *
 *   node --import ./scripts/_register.mjs --env-file=<.env> scripts/clear-out-dec-2026.mjs <redirects|airport> [--apply | --undo]
 *
 * With neither flag it only reads. Nothing is deleted from WordPress.
 *
 * Redirects need no plugin: the duplicate becomes a draft and its slug is added
 * to the kept post as _wp_old_slug, which WordPress itself answers with a 301.
 * The app's Article rows are then pointed at the kept post; which rows moved is
 * saved in reports/ so --undo can put them back.
 */
import fs from "node:fs";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { prisma, forSite } from "../lib/prisma.js";
import { siteCredentials } from "../lib/site.js";

const what = process.argv[2];
const MODE = process.argv.includes("--undo") ? "undo" : process.argv.includes("--apply") ? "apply" : "dry";
const ONLY = (process.argv.find((a) => a.startsWith("--site=")) || "").split("=")[1];
const MOVED = "reports/redirect-article-rows-2026-12-08.json";

const read = (f) => {
  const [head, ...rows] = fs.readFileSync(f, "utf8").replace(/^\ufeff/, "").trim().split(/\r?\n/)
    .map((l) => [...l.matchAll(/"((?:[^"]|"")*)"/g)].map((m) => m[1].replace(/""/g, '"')));
  return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
};
const slugOf = (url) => new URL(url).pathname.split("/").filter(Boolean).pop();

async function remote(site, php) {
  const { creds } = await siteCredentials(site.id);
  const s = creds.sftp;
  if (!s?.host) throw new Error("no server login stored for this title");
  const docroot = s.themePath.replace(/\/wp-content\/themes\/.*$/, "");
  return execFileSync("ssh", [
    "-i", s.privateKeyPath.replace(/^~/, os.homedir()), "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=accept-new",
    "-p", String(s.port || 18765), `${s.username}@${s.host}`,
    `cd '${docroot}' && wp eval-file - --skip-themes${MODE === "dry" ? "" : " && (wp sg purge >/dev/null 2>&1; wp cache flush >/dev/null 2>&1; true)"}`,
  ], { encoding: "utf8", timeout: 240000, input: `<?php\n${php}`, maxBuffer: 8e6 }).trim();
}

// Every row is checked by id AND slug before anything is touched.
const CHECK = `
function cc_ok($id, $slug) { $p = get_post($id); return $p && $p->post_type === 'post' && $p->post_name === $slug ? $p : null; }
function cc_forget($id) { global $wpdb; $wpdb->delete($wpdb->prefix . 'yoast_indexable', array('object_id' => $id, 'object_type' => 'post')); clean_post_cache($id); }
`;
const data = (rows) => `$rows = json_decode(base64_decode('${Buffer.from(JSON.stringify(rows)).toString("base64")}'), true); $mode = '${MODE}';`;

async function redirects() {
  const all = read("reports/duplicate-posts-2026-12-08.csv").filter((r) => r.Action === "301 redirect");
  const sites = await prisma.site.findMany({ select: { id: true, name: true, slug: true } });
  const moved = fs.existsSync(MOVED) ? JSON.parse(fs.readFileSync(MOVED, "utf8")) : [];
  for (const name of new Set(all.map((r) => r.Title))) {
    const site = sites.find((s) => s.name === name);
    if (ONLY && site.slug !== ONLY) continue;
    const rows = all.filter((r) => r.Title === name).map((r) => ({
      keep: Number(r["Keep post ID"]), keepSlug: slugOf(r["Keep URL"]), drop: Number(r["Redirect post ID"]), dropSlug: slugOf(r["Redirect (301) URL"]),
    }));
    let out;
    try {
      out = JSON.parse(await remote(site, `${CHECK}${data(rows)}
$done = array();
foreach ($rows as $r) {
  $k = cc_ok($r['keep'], $r['keepSlug']); $d = cc_ok($r['drop'], $r['dropSlug']);
  if (!$k || !$d || $k->post_status !== 'publish') { $done[$r['drop']] = 'SKIPPED: posts do not match the list'; continue; }
  if ($mode === 'apply') {
    if (!in_array($r['dropSlug'], get_post_meta($r['keep'], '_wp_old_slug'), true)) add_post_meta($r['keep'], '_wp_old_slug', $r['dropSlug']);
    if ($d->post_status === 'publish') wp_update_post(array('ID' => $r['drop'], 'post_status' => 'draft'));
    // A header picture with the same slug catches the old address and 404s it.
    // Only its slug changes, never the file, and --undo has no need to put it back.
    global $wpdb;
    foreach ($wpdb->get_col($wpdb->prepare("SELECT ID FROM $wpdb->posts WHERE post_type = 'attachment' AND post_name = %s", $r['dropSlug'])) as $pic) {
      $wpdb->update($wpdb->posts, array('post_name' => 'picture-' . $pic), array('ID' => $pic));
      clean_post_cache((int) $pic);
    }
  } elseif ($mode === 'undo') {
    delete_post_meta($r['keep'], '_wp_old_slug', $r['dropSlug']);
    wp_update_post(array('ID' => $r['drop'], 'post_status' => 'publish'));
  }
  clean_post_cache($r['drop']);
  $done[$r['drop']] = get_post_status($r['drop']);
}
echo json_encode($done);`));
    } catch (e) {
      console.log(`${name}: FAILED ${String(e.stderr || e.message).slice(0, 300)}`);
      continue;
    }
    const db = forSite(site.id);
    for (const r of rows) {
      const state = out[r.drop];
      console.log(`${name}: ${r.dropSlug} -> ${r.keepSlug}  [${state}]`);
      if (MODE === "apply" && state === "draft") {
        for (const a of await db.article.findMany({ where: { wpPostId: r.drop }, select: { id: true } })) {
          moved.push({ siteId: site.id, article: a.id, from: r.drop, to: r.keep });
          fs.writeFileSync(MOVED, JSON.stringify(moved, null, 1));
          await db.article.update({ where: { id: a.id }, data: { wpPostId: r.keep } });
        }
      }
      if (MODE === "undo" && state === "publish") {
        for (const m of moved.filter((m) => m.siteId === site.id && m.from === r.drop)) {
          await db.article.update({ where: { id: m.article }, data: { wpPostId: m.from } });
        }
      }
    }
  }
}

async function airport() {
  const site = await prisma.site.findUnique({ where: { slug: "airport-business-magazine" } });
  const rows = read("reports/airport-clear-out-2026-12-08.csv").filter((r) => r.Decision === "HIDE").map((r) => ({ id: Number(r["Post ID"]), slug: slugOf(r.URL) }));
  console.log(`${rows.length} Airport posts on the list`);
  console.log(await remote(site, `${CHECK}${data(rows)}
$ok = 0; $bad = array(); $hidden = 0;
foreach ($rows as $r) {
  if (!cc_ok($r['id'], $r['slug'])) { $bad[] = $r['id']; continue; }
  $ok++;
  if ($mode === 'apply') { update_post_meta($r['id'], '_yoast_wpseo_meta-robots-noindex', '1'); cc_forget($r['id']); }
  if ($mode === 'undo') { delete_post_meta($r['id'], '_yoast_wpseo_meta-robots-noindex'); cc_forget($r['id']); }
  if (get_post_meta($r['id'], '_yoast_wpseo_meta-robots-noindex', true) === '1') $hidden++;
}
echo "matched $ok, skipped " . count($bad) . ($bad ? ' (' . implode(',', $bad) . ')' : '') . ", hidden now $hidden";`));
}

console.log(`Mode: ${MODE}`);
if (what === "redirects") await redirects();
else if (what === "airport") await airport();
else console.log("Say redirects or airport");
process.exit(0);
