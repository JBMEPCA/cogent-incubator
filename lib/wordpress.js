// WordPress publishing arm.
//
// Every function takes the title's own `wp` credential — { url, username,
// appPassword } out of SiteCredential — instead of reading three environment
// variables. That is the whole multi-tenant change here: one fleet, many
// WordPress installs, and the only thing that decides which one gets written to
// is the argument passed in.
//
// The integration account behind these credentials is deliberately an EDITOR,
// not an administrator: it can publish posts and pages over REST but gets
// rest_forbidden on /wp/v2/settings. Site settings stay a human job in wp-admin.
export function isWordPressConfigured(wp) {
  return Boolean(wp?.url && wp?.username && wp?.appPassword);
}

function wpAuth(wp) {
  return Buffer.from(`${wp.username}:${wp.appPassword}`).toString("base64");
}

function wpBase(wp) {
  return `${wp.url.replace(/\/$/, "")}/wp-json/wp/v2`;
}

/**
 * Find an image ALREADY in this title's media library, by its URL.
 *
 * Needed because the host blocks datacentre traffic. An image served from our
 * own WordPress answers every request from a laptop and 403s from Vercel, so
 * anything sideloaded or supplied by hand — a commissioned graphic, an original
 * illustration — could never be fetched back by the publisher that was about to
 * re-upload it. The picture gate failed it on "image fetch 403" and deferred the
 * article for ever, on an image that was sitting in the library the whole time.
 *
 * Returns the media id, or null when the URL is not ours.
 */
export async function findMediaByUrl(wp, url) {
  const file = String(url).split("/").pop()?.replace(/\.[a-z0-9]+$/i, "");
  if (!file) return null;
  const res = await fetch(`${wpBase(wp)}/media?search=${encodeURIComponent(file)}&per_page=20`, {
    headers: { authorization: `Basic ${wpAuth(wp)}` },
  });
  if (!res.ok) return null;
  const items = await res.json();
  if (!Array.isArray(items)) return null;
  const bare = (u) => String(u).split("?")[0];
  return items.find((m) => bare(m.source_url) === bare(url))?.id ?? null;
}

/** Write alt text onto an attachment already in the library. */
export async function setMediaAlt(wp, mediaId, alt) {
  if (!alt) return;
  await fetch(`${wpBase(wp)}/media/${mediaId}`, {
    method: "POST",
    headers: { authorization: `Basic ${wpAuth(wp)}`, "content-type": "application/json" },
    body: JSON.stringify({ alt_text: alt }),
  });
}

// Sideload an external image into the WP media library with SEO alt text.
/**
 * Put an image in the media library, from a URL or from bytes we already hold.
 *
 * The bytes path exists for the interview franchise. A subject's photo arrives
 * as an email attachment, so there is no URL to fetch and nowhere to host one,
 * and the house rule is that supplied photos are the only ones we may use. Pass
 * `data` (a Buffer) with `contentType` instead of `imageUrl`.
 *
 * `caption` is worth setting on anything whose rights are not yet settled: it
 * shows in the editor next to the image, where a person about to hit publish
 * will actually see it.
 */
export async function uploadMedia(wp, { imageUrl, data, contentType: given, alt, caption, filename, lead = false }) {
  let contentType = given || "image/jpeg";
  let buffer = data;

  if (!buffer) {
    const imgRes = await fetch(imageUrl, {
      headers: { "user-agent": "CogentBot/1.0" },
    });
    if (!imgRes.ok) throw new Error(`image fetch ${imgRes.status}`);
    contentType = imgRes.headers.get("content-type") || "image/jpeg";
    buffer = Buffer.from(await imgRes.arrayBuffer());
  }

  // `lead: true` means this picture is going to be a featured image, where the
  // theme crops to 16/9 with object-fit cover and would otherwise take the
  // middle band, cutting the face off a tall portrait. Opt-in rather than
  // automatic because this same function also sideloads company logos and
  // inline pictures, which must not be recomposed. See lib/lead-crop.js.
  if (lead) {
    const { cropToLead } = await import("./lead-crop");
    const r = await cropToLead(buffer, contentType);
    if (r.cropped) console.log(`[lead-crop] ${filename}: ${r.note}`);
    buffer = r.buffer;
    contentType = r.contentType;
  }

  const ext = contentType.includes("png") ? "png" : contentType.includes("webp") ? "webp" : "jpg";

  const res = await fetch(`${wpBase(wp)}/media`, {
    method: "POST",
    headers: {
      authorization: `Basic ${wpAuth(wp)}`,
      "content-type": contentType,
      "content-disposition": `attachment; filename="${filename}.${ext}"`,
    },
    body: buffer,
  });
  if (!res.ok) throw new Error(`WP media ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const media = await res.json();

  if (alt || caption) {
    await fetch(`${wpBase(wp)}/media/${media.id}`, {
      method: "POST",
      headers: { authorization: `Basic ${wpAuth(wp)}`, "content-type": "application/json" },
      body: JSON.stringify({ ...(alt ? { alt_text: alt } : {}), ...(caption ? { caption } : {}) }),
    });
  }
  return { id: media.id, url: media.source_url };
}

// Published post count per category, straight from WordPress.
//
// The live site is the authority here rather than the Article table: the
// homepage renders what WordPress holds, and several posts were published by
// hand or by an earlier script and have no app record at all. Counting our own
// rows would report sections as thin when they are not.
export async function categoryCounts(wp) {
  if (!isWordPressConfigured(wp)) return {};
  try {
    const res = await fetch(`${wpBase(wp)}/categories?per_page=100&_fields=name,count,slug`, {
      headers: { authorization: `Basic ${wpAuth(wp)}`, "user-agent": "CogentBot/1.0" },
    });
    if (!res.ok) return {};
    const out = {};
    for (const c of await res.json()) {
      if (c.slug === "uncategorized") continue;
      out[c.name.replace(/&amp;/g, "&").trim()] = c.count || 0;
    }
    return out;
  } catch {
    return {};
  }
}

// Resolve a category name to its WP term id (creating it if missing).
/**
 * An existing tag's id by slug, or null. Never creates one: a tag only means
 * something where a theme acts on it, and Smart SME's child theme keeps
 * `guest-perspective` off the homepage. On a title without that tag this
 * returns null and the post goes out untagged.
 */
export async function findTagId(wp, slug) {
  try {
    const res = await fetch(`${wpBase(wp)}/tags?slug=${encodeURIComponent(slug)}&_fields=id`, {
      headers: { authorization: `Basic ${wpAuth(wp)}`, "user-agent": "CogentBot/1.0" },
    });
    if (!res.ok) return null;
    return (await res.json())?.[0]?.id || null;
  } catch {
    return null;
  }
}

/**
 * The id of the tag with this name, creating it when the site has none. Used
 * for the press desk's "Press release" / "Industry news" label. Null on any
 * failure: a missing tag never stops a post.
 */
export async function ensureTag(wp, name) {
  const slug = String(name || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  if (!slug) return null;
  const found = await findTagId(wp, slug);
  if (found) return found;
  try {
    const res = await fetch(`${wpBase(wp)}/tags`, {
      method: "POST",
      headers: { authorization: `Basic ${wpAuth(wp)}`, "content-type": "application/json", "user-agent": "CogentBot/1.0" },
      body: JSON.stringify({ name, slug }),
    });
    if (!res.ok) return null;
    return (await res.json())?.id || null;
  } catch {
    return null;
  }
}

export async function resolveCategory(wp, name) {
  if (!name) return null;
  const res = await fetch(
    `${wpBase(wp)}/categories?per_page=100&_fields=id,name`,
    { headers: { authorization: `Basic ${wpAuth(wp)}`, "user-agent": "CogentBot/1.0" } }
  );
  if (res.ok) {
    const cats = await res.json();
    const clean = (s) => s.replace(/&amp;/g, "&").trim().toLowerCase();
    const hit = cats.find((c) => clean(c.name) === clean(name));
    if (hit) return hit.id;
  }
  const create = await fetch(`${wpBase(wp)}/categories`, {
    method: "POST",
    headers: { authorization: `Basic ${wpAuth(wp)}`, "content-type": "application/json", "user-agent": "CogentBot/1.0" },
    body: JSON.stringify({ name }),
  });
  if (!create.ok) return null;
  return (await create.json()).id;
}

/**
 * The WordPress user a title's posts should be attributed to.
 *
 * Site.bylineMode was set by the new-title wizard and then read by nothing, so
 * all three modes published identically: as whoever owns the application
 * password, which is the `Engine` integration account. A masthead title and a
 * named-editor title came out with the same byline, and it was the wrong one.
 *
 * It fails SOFT and returns null: an unresolvable author must not stop a
 * publish, it must only fall back to attributing to the authenticating account.
 * A title that cannot publish is a worse outcome than one whose byline needs
 * fixing in wp-admin.
 *
 * `who=authors` is load-bearing and was learned the hard way. The Engine is an
 * editor, not an administrator, so it lacks `list_users` — and for a role
 * without it, /wp/v2/users is silently narrowed to users who have already
 * PUBLISHED something. A freshly created byline account has published nothing,
 * so `?search=James Burke` returned an empty array while the user plainly
 * existed. `?who=authors` asks for users with authoring capability instead, and
 * returns them regardless of post count. The search fallback stays for hosts
 * that reject `who`.
 */
export async function resolveAuthor(wp, { name, email } = {}) {
  const needle = String(name || email || "").trim();
  if (!needle) return null;
  const norm = (s) => String(s || "").trim().toLowerCase();
  const headers = { authorization: `Basic ${wpAuth(wp)}`, "user-agent": "CogentBot/1.0" };

  for (const query of [`who=authors&per_page=100`, `search=${encodeURIComponent(needle)}&per_page=20`]) {
    try {
      const res = await fetch(`${wpBase(wp)}/users?${query}`, { headers });
      if (!res.ok) continue;
      const users = await res.json();
      if (!Array.isArray(users) || !users.length) continue;
      const hit = users.find((u) => norm(u.name) === norm(needle) || norm(u.slug) === norm(needle));
      if (hit?.id) return hit.id;
    } catch {
      // try the next strategy
    }
  }
  return null;
}

/**
 * The author id for a site, honouring its byline mode.
 *
 * masthead          — "The <Title> Team", a real WP user with no personal name
 * per_title_person  — this title's own named editor
 * shared_person     — one named editor across the fleet
 *
 * The last two resolve the same way; they differ in who is named on the Site
 * row, not in how publishing works.
 */
export async function authorForSite(wp, site) {
  if (!site) return null;
  if (site.bylineMode === "masthead") {
    return resolveAuthor(wp, { name: `The ${site.name} Team` });
  }
  return resolveAuthor(wp, { name: site.authorName, email: site.authorEmail });
}

/** The REST body for a post, shared by creating one and finishing one. */
export async function postPayload({
  title,
  slug,
  body,
  status = "draft",
  featuredMediaId,
  categoryId,
  keyphrase,
  metaDesc,
  authorId,
  // With status "future", when WordPress should put it live. The press desk
  // uses this for embargoes, so the site holds the piece rather than a cron.
  dateGmt,
  seoTitle,
  tagIds,
  // {name, role, url}: the real author of a contributed piece. The theme turns
  // the cogent_guest_author meta into the byline, author card, meta author and
  // schema; posts without it stay credited to the house identity.
  guestAuthor,
}) {
  // Every post goes out with the title Google will actually show. Undefined
  // means work it out here; a caller passing null opts out. See lib/seo-title.js.
  if (seoTitle === undefined) {
    const { seoTitleFor } = await import("./seo-title");
    seoTitle = await seoTitleFor(title);
  }
  return {
    title,
    ...(slug ? { slug } : {}),
    content: body,
    status,
    ...(dateGmt ? { date_gmt: dateGmt.replace(/\.\d{3}Z$/, "").replace(/Z$/, "") } : {}),
    ...(featuredMediaId ? { featured_media: featuredMediaId } : {}),
    ...(categoryId ? { categories: [categoryId] } : {}),
    ...(tagIds?.length ? { tags: tagIds } : {}),
    ...(authorId ? { author: authorId } : {}),
    ...(metaDesc ? { excerpt: metaDesc } : {}),
    ...(keyphrase || metaDesc || seoTitle || guestAuthor?.name
      ? {
          meta: {
            ...(keyphrase ? { _yoast_wpseo_focuskw: keyphrase } : {}),
            ...(metaDesc ? { _yoast_wpseo_metadesc: metaDesc } : {}),
            ...(seoTitle ? { _yoast_wpseo_title: seoTitle } : {}),
            ...(guestAuthor?.name
              ? {
                  cogent_guest_author: guestAuthor.name,
                  ...(guestAuthor.role ? { cogent_guest_author_role: guestAuthor.role } : {}),
                  ...(guestAuthor.url ? { cogent_guest_author_url: guestAuthor.url } : {}),
                }
              : {}),
          },
        }
      : {}),
  };
}

// Creates a NEW post every time it is called. To publish an Article row, use
// publishOnce in lib/publish-once.js, which cannot make a second one.
export async function publishToWordPress(wp, fields) {
  if (!isWordPressConfigured(wp)) throw new Error("WordPress is not configured");
  const res = await fetch(`${wpBase(wp)}/posts`, {
    method: "POST",
    headers: {
      authorization: `Basic ${wpAuth(wp)}`,
      "content-type": "application/json",
      "user-agent": "CogentBot/1.0",
    },
    body: JSON.stringify(await postPayload(fields)),
  });
  if (!res.ok) {
    throw new Error(`WordPress ${res.status}: ${(await res.text()).slice(0, 300)}`);
  }
  const post = await res.json();
  return { id: post.id, link: post.link };
}

/**
 * Where a post stands: { id, link, status }, or null when it is gone or in the
 * bin. Only a definite 404 or 410 counts as gone. Any other failure throws,
 * because "could not tell" must never be read as "make another one".
 */
export async function postState(wp, wpPostId) {
  const res = await fetch(`${wpBase(wp)}/posts/${wpPostId}?context=edit&_fields=id,link,status`, {
    headers: { authorization: `Basic ${wpAuth(wp)}`, "user-agent": "CogentBot/1.0" },
  });
  if (res.status === 404 || res.status === 410) return null;
  if (!res.ok || !(res.headers.get("content-type") || "").includes("json")) {
    throw new Error(`WP post ${wpPostId} check failed (${res.status})`);
  }
  const p = await res.json();
  return p.status === "trash" ? null : { id: p.id, link: p.link, status: p.status };
}

// Fetch published posts (for the SEO agent's audits).
/*
 * SiteGround challenges this one, so it retries.
 *
 * The host runs bot protection that answers with HTTP 202 and an HTML redirect
 * to /.well-known/sgcaptcha/ instead of the JSON. It only ever hits this call:
 * forty posts WITH full content is about half a megabyte in one request, where
 * publishing makes two small ones and is never touched. It blocked the SEO
 * sweep on 11 August while every article that day published normally.
 *
 * The challenge is transient and per-IP, so the fix is to wait and ask again
 * rather than to redesign the fetch. Three attempts with a widening gap; if it
 * is still challenging after that, say so in words rather than returning a
 * screenful of HTML as the agent's status.
 */
function isBotChallenge(status, contentType, body) {
  return (
    (status === 202 || status === 403 || status === 429) &&
    !contentType.includes("json") &&
    /sgcaptcha|captcha|challenge/i.test(body)
  );
}

// One 40-full-content-post request is the most bot-shaped call this app makes,
// and on 25 August SiteGround challenged it on two titles in the same cron
// minute - both SEO sweeps blocked while every smaller call sailed through.
// Paged fetches with a polite gap look like a reader, not a scraper, and a
// challenge on page 3 still leaves pages 1-2 usable rather than losing all 40.
const PAGE_SIZE = 10;
const PAGE_GAP_MS = 1500;

export async function fetchPosts(wp, limit = 20) {
  if (limit > PAGE_SIZE) {
    const all = [];
    for (let page = 1; all.length < limit && page <= Math.ceil(limit / PAGE_SIZE); page++) {
      if (page > 1) await new Promise((r) => setTimeout(r, PAGE_GAP_MS));
      try {
        const batch = await fetchPostsPage(wp, PAGE_SIZE, page);
        if (!batch.length) break;
        all.push(...batch);
      } catch (e) {
        // Partial beats nothing: a sweep over 20 posts is a smaller sweep, not
        // a failed one. Only an empty first page is a real failure.
        if (!all.length) throw e;
        break;
      }
    }
    return all.slice(0, limit);
  }
  return fetchPostsPage(wp, limit, 1);
}

async function fetchPostsPage(wp, perPage, page) {
  let lastPreview = "";
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await fetch(
      `${wpBase(wp)}/posts?per_page=${perPage}&page=${page}&orderby=date&order=desc&_fields=id,link,title,content,excerpt,date`,
      { headers: { authorization: `Basic ${wpAuth(wp)}`, "user-agent": "CogentBot/1.0" } }
    );
    const contentType = res.headers.get("content-type") || "";
    if (res.ok && contentType.includes("json")) return res.json();

    const body = await res.text();
    lastPreview = body.slice(0, 120).replace(/\s+/g, " ");

    if (isBotChallenge(res.status, contentType, body)) {
      // ONE more go, then leave it alone.
      //
      // This retried three times four and eight seconds apart, and that is what
      // turns a transient challenge into a lockout: probing the same host six
      // times in twelve seconds on 9 September took Smart SME from a clean
      // HTTP 200 to a solid 202 on every shape of request, small ones included.
      // The trigger is the rate, not the payload.
      //
      // The sweep runs twice a day against a ladder that ticks every half hour,
      // so deferring costs nothing and the host forgets us in the meantime.
      if (attempt < 2) {
        await new Promise((r) => setTimeout(r, 8000));
        continue;
      }
      throw transient(
        `SiteGround bot protection challenged the WordPress API (${res.status}). Not a code fault: the host is rate-limiting this request, which asks for ${perPage} posts with full content. Publishing is unaffected because it makes far smaller calls.`
      );
    }
    throw new Error(`WP posts fetch failed (${res.status}, ${contentType}): ${lastPreview}`);
  }
  throw new Error(`WP posts fetch failed after 3 attempts: ${lastPreview}`);
}

/**
 * Read a WordPress REST reply as JSON, retrying a bot challenge.
 *
 * fetchPostsPage has done this since 11 August; fetchPost and updatePost did
 * not, and the gap cost the fleet 182 links. SiteGround answers a challenge
 * with HTTP 202 and an HTML page, and 202 passes res.ok, so a bare res.json()
 * threw "Unexpected token '<'" and the SEO sweep recorded a permanent failure
 * against a suggestion whose text it had never once looked at. Every one of
 * those was a good link. They died on 27 and 31 August, on all five titles.
 *
 * The distinction that matters to the caller is not the status code, it is
 * whether the POST changed or the HOST got in the way. A challenge, a 5xx, or
 * a 2xx that is not JSON is the host, so it is thrown as retryable and the
 * sweep leaves the suggestion pending rather than burning it.
 */
function transient(message) {
  const e = new Error(message);
  e.retryable = true;
  return e;
}

async function wpJson(makeRequest, what) {
  let lastPreview = "";

  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await makeRequest();
    const contentType = res.headers.get("content-type") || "";

    if (res.ok && contentType.includes("json")) return res.json();

    const body = await res.text();
    lastPreview = body.slice(0, 120).replace(/\s+/g, " ");

    if (isBotChallenge(res.status, contentType, body)) {
      if (attempt < 3) {
        await new Promise((r) => setTimeout(r, attempt * 4000));
        continue;
      }
      throw transient(`${what}: SiteGround bot protection challenged the API (${res.status}) on all 3 attempts`);
    }

    if (res.ok || res.status >= 500) {
      throw transient(`${what}: host answered ${res.status} (${contentType || "no content-type"}): ${lastPreview}`);
    }

    throw new Error(`${what} failed (${res.status}): ${lastPreview}`);
  }

  throw transient(`${what} failed after 3 attempts: ${lastPreview}`);
}

// Posts matching a phrase, drafts and scheduled included, newest first. For the
// home page assistant, which is asked about a post by its subject, not its id.
export async function searchPosts(wp, query, limit = 8) {
  const params = new URLSearchParams({
    search: query,
    per_page: String(limit),
    status: "publish,future,draft,pending",
    context: "edit",
    _fields: "id,link,title,date,status,featured_media",
  });
  const posts = await wpJson(
    () =>
      fetch(`${wpBase(wp)}/posts?${params}`, {
        headers: { authorization: `Basic ${wpAuth(wp)}`, "user-agent": "CogentBot/1.0" },
      }),
    "WP post search"
  );
  return posts.map((p) => ({
    id: p.id,
    link: p.link,
    title: p.title?.raw ?? p.title?.rendered ?? "",
    date: p.date,
    status: p.status,
    featuredMedia: p.featured_media || null,
  }));
}

// One post by id, for when we already know which one we want — the outreach
// engine needs the live permalink for an article it published itself.
//
// { edit: true } asks for context=edit, which adds content.raw: the copy as
// stored, before the_content filters run. Anything that WRITES content back
// has to start from raw, or it bakes wptexturize, lazy-load attributes and
// whatever else a plugin adds at render time into the stored post.
export async function fetchPost(wp, wpPostId, { edit = false } = {}) {
  return wpJson(
    () =>
      fetch(`${wpBase(wp)}/posts/${wpPostId}?_fields=id,link,title,content,excerpt,date,status${edit ? "&context=edit" : ""}`, {
        headers: { authorization: `Basic ${wpAuth(wp)}`, "user-agent": "CogentBot/1.0" },
      }),
    `WP post ${wpPostId} fetch`
  );
}

// Update a post's title and/or content (for approved SEO suggestions).
export async function updatePost(wp, wpPostId, data) {
  return wpJson(
    () =>
      fetch(`${wpBase(wp)}/posts/${wpPostId}`, {
        method: "POST",
        headers: {
          authorization: `Basic ${wpAuth(wp)}`,
          "content-type": "application/json",
          "user-agent": "CogentBot/1.0",
        },
        body: JSON.stringify(data),
      }),
    `WP update ${wpPostId}`
  );
}

// The published post behind a URL, by its slug, in edit context so the stored
// content and the Yoast meta come back. Search Console reports pages, not post
// ids, and this is the bridge. Null when nothing matches.
export async function fetchPostByUrl(wp, url) {
  let slug = "";
  try {
    slug = new URL(url).pathname.split("/").filter(Boolean).pop() || "";
  } catch {
    return null;
  }
  if (!slug) return null;
  const rows = await wpJson(
    () =>
      fetch(
        `${wpBase(wp)}/posts?slug=${encodeURIComponent(slug)}&status=publish&context=edit&_fields=id,link,title,content,date,meta`,
        { headers: { authorization: `Basic ${wpAuth(wp)}`, "user-agent": "CogentBot/1.0" } }
      ),
    `WP post lookup ${slug}`
  );
  return Array.isArray(rows) && rows.length ? rows[0] : null;
}

// A post's stored (raw) content and permalink, for edits that must not round-trip
// through the rendered HTML: the headshot swap rewrites one credit line in place.
export async function fetchPostRaw(wp, wpPostId) {
  const res = await fetch(`${wpBase(wp)}/posts/${wpPostId}?context=edit&_fields=id,link,content,featured_media`, {
    headers: { authorization: `Basic ${wpAuth(wp)}`, "user-agent": "CogentBot/1.0" },
  });
  if (!res.ok) throw new Error(`WP post ${wpPostId} fetch ${res.status}`);
  const p = await res.json();
  return { id: p.id, link: p.link, raw: p.content?.raw ?? "", featuredMedia: p.featured_media || null };
}
