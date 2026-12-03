// One-off, 3 Dec 2026, approved by JB: bring the 17 Nov titles' WordPress level
// with the other ten.
//   1. Admin user #1 displays as "Cogent Admin", not "James Burke", so
//      authorForSite() cannot pick it over the real byline user (#3).
//   2. Yoast publisher logo (and site icon if unset) = the child theme's own
//      shipped assets/brand/avatar-512.png. Same method as _logo-golive.mjs;
//      no artwork is drawn here.
//   3. Supplier hub: a published "Suppliers" page with the same copy and
//      shortcode as the other titles, and cogent_suppliers_live = 1.
// Each step is skipped if already done.
//   node --import ./scripts/_register.mjs scripts/_new-titles-wp-golive.mjs [--dry]
import os from "node:os";
import { execFileSync } from "node:child_process";
import { prisma } from "../lib/prisma.js";
import { siteCredentials } from "../lib/site.js";

const DRY = process.argv.includes("--dry");
const SLUGS = ["data-centre-today", "fm-weekly", "retail-business-magazine", "stadium-arena-business", "travel-business-news"];

const PAGE = `<!-- wp:group {"align":"wide","layout":{"type":"default"}} -->
<div class="wp-block-group alignwide"><!-- wp:paragraph -->
<p>Every company we have written about, and every article we have published about each one.</p>
<!-- /wp:paragraph --></div>
<!-- /wp:group -->

<!-- wp:shortcode -->
[cogent_suppliers]
<!-- /wp:shortcode -->`;

const STATE = `<?php
$t = get_option('wpseo_titles'); $u = get_userdata(1);
echo json_encode(array('logo'=>$t['company_logo']??'', 'icon'=>(int) get_option('site_icon'),
 'live'=>(bool) get_option('cogent_suppliers_live'), 'page'=>(bool) get_page_by_path('suppliers'),
 'u1'=>$u ? $u->display_name : null, 'u1posts'=>count_user_posts(1,'post')));`;

const HUB = `<?php
if (!get_page_by_path('suppliers')) {
  $id = wp_insert_post(array('post_type'=>'page','post_status'=>'publish','post_title'=>'Suppliers','post_name'=>'suppliers',
    'post_author'=>3,'post_content'=>wp_slash(${JSON.stringify(PAGE)})), true);
  echo is_wp_error($id) ? 'page FAILED '.$id->get_error_message() : "page $id created";
}
update_option('cogent_suppliers_live', 1);
echo " live=".get_option('cogent_suppliers_live');`;

for (const slug of SLUGS) {
  const site = await prisma.site.findUnique({ where: { slug } });
  const { creds } = await siteCredentials(site.id);
  const s = creds.sftp;
  const key = s.privateKeyPath.replace(/^~/, os.homedir());
  const docroot = s.themePath.replace(/\/wp-content\/themes\/.*$/, "");
  const ssh = (cmd, input) =>
    execFileSync("ssh", ["-i", key, "-o", "BatchMode=yes", "-p", String(s.port || 18765), `${s.username}@${s.host}`, `cd '${docroot}' && ${cmd}`],
      { encoding: "utf8", timeout: 180000, input }).trim();

  console.log(`\n=== ${site.name} ===`);
  const st = JSON.parse(ssh("wp eval-file - 2>/dev/null", STATE));
  console.log("  before", JSON.stringify(st));
  if (DRY) continue;

  if (st.u1 === "James Burke") {
    if (Number(st.u1posts) > 0) console.log(`  admin has ${st.u1posts} posts, NOT renamed`);
    else { ssh(`wp user update 1 --display_name='Cogent Admin' 2>&1 | tail -1`); console.log("  admin display name -> Cogent Admin"); }
  }

  if (!st.logo) {
    const file = `${s.themePath}/assets/brand/avatar-512.png`;
    const id = ssh(`wp media import '${file}' --title='${site.name} logo' --alt='${site.name} logo' --porcelain 2>/dev/null`);
    if (!/^\d+$/.test(id)) console.log(`  media import FAILED: ${id.slice(0, 200)}`);
    else {
      const url = ssh(`wp eval 'echo wp_get_attachment_url(${id});'`);
      ssh(`wp option patch update wpseo_titles company_logo '${url}'`);
      ssh(`wp option patch update wpseo_titles company_logo_id ${id}`);
      ssh(`wp option patch update wpseo_titles company_name '${site.name.replace(/'/g, "")}'`);
      if (!st.icon) ssh(`wp option update site_icon ${id}`);
      console.log(`  publisher logo -> ${url}${st.icon ? "" : " (and site icon)"}`);
    }
  }

  if (!st.live || !st.page) console.log("  " + ssh("wp eval-file - 2>/dev/null", HUB));

  ssh(`(wp sg purge >/dev/null 2>&1 || true); wp cache flush >/dev/null 2>&1; true`);
  console.log("  after ", ssh("wp eval-file - 2>/dev/null", STATE));
}
await prisma.$disconnect();
