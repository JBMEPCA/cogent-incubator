/**
 * Smart SME Weekly — the email itself.
 *
 * The shell is FLAT and never changes. Ten mc:edit regions (lead, story2..10)
 * ship empty in the Mailchimp template; each week's campaign fills them via the
 * /content `sections` parameter. That split matters: if the stories lived in the
 * template, editing the chrome later would rewrite every issue already in the
 * *|ARCHIVE|* view with this week's articles.
 *
 * Email rules this obeys, every one of them learned from a proof that broke:
 *   - table layout, styles inline
 *   - NOTHING relies on padding or margin on a <div> or an inline element. JB's
 *     client strips those, which silently collapsed the CTA button onto the copy
 *     above it. Vertical space is always a spacer <tr>.
 *   - no background-coloured hairline cells and no thin rules anywhere. Both got
 *     reinterpreted by dark-mode transforms and drew phantom lines in the footer.
 *   - Space Grotesk via an mso-guarded Google Fonts link, Arial underneath
 *   - every image wrapped in a link, no underlines, no em dashes
 */

import { paletteFor } from "./brand/palettes";

// Smart SME's brand tokens, and the fallback theme. Each title's own come from
// lib/brand/palettes.js through themeFor() below.
export const BRAND = {
  brand: "#2E3EEE",
  ink: "#0A0C16",
  surface: "#F4F5FA",
  line: "#E3E5EF",
  muted: "#5A5E75",
  mutedLight: "#A9AECB",
  white: "#FFFFFF",
};

// Mirrors the --cat-color rules in the theme's style.css.
export const CAT_COLOR = {
  Finance: "#059669",
  Operations: "#0891B2",
  Marketing: "#8B5CF6",
  "Case Studies": "#D97706",
  News: "#D0202B",
  "AI & Automation": BRAND.brand,
};

const SANS = "'Space Grotesk', Arial, Helvetica, sans-serif";

// Headlines and standfirsts are set in a serif, the editorial layout JB chose on
// 3 Dec 2026. Labels, links and buttons stay in the title's own face, so each
// issue still reads as that title. Georgia is on every machine, so this needs no
// web font and looks the same in Outlook as it does in Apple Mail.
const SERIF = "Georgia, 'Times New Roman', Times, serif";

/**
 * The colours and typeface for one title's newsletter.
 *
 * BRAND, CAT_COLOR and SANS above are Smart SME's, and they used to be the only
 * theme there was: every title's newsletter carried Smart SME's blue links,
 * blue button and blue rule under its own masthead, in Smart SME's typeface.
 * Each title now takes its palette and face from its own website theme.json
 * (lib/brand/palettes.js). Smart SME keeps its per-category kicker colours,
 * which mirror its site; the other titles' sites colour every category with the
 * brand, so their emails do too. A site with no palette falls back to Smart
 * SME's, which is what every caller got before.
 */
export function themeFor(site) {
  const palette = paletteFor(site?.slug);
  const base = palette || {
    ...BRAND,
    brandBright: "#7A86FF",
    font: "Space Grotesk",
    fontCss: "https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@400;500;700&display=swap",
  };
  return {
    ...base,
    sans: `'${base.font}', Arial, Helvetica, sans-serif`,
    catColor: !palette || site?.slug === "smart-sme" ? CAT_COLOR : null,
  };
}

export const SECTION_KEYS = [
  "lead",
  ...Array.from({ length: 9 }, (_, i) => `story${i + 2}`),
];

// ---- text helpers ----

// WordPress mixes named and numeric entities and double encodes ampersands as
// &#038; in titles. Numeric first, then named.
export const decode = (s = "") =>
  s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#?39;/g, "'")
    .replace(/&amp;/g, "&");

export const strip = (s = "") =>
  decode(s.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();

// House rule: no em dashes in anything published.
export const noEmDash = (s = "") => s.replace(/\s*[—–]\s*/g, ", ");

const esc = (s = "") =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const clip = (s, n) => (s.length <= n ? s : s.slice(0, s.lastIndexOf(" ", n)) + "...");

const clean = (s, n) => esc(noEmDash(n ? clip(strip(s), n) : strip(s)));

// ---- link tagging ----

/**
 * Every link out of the email carries UTM parameters, applied here rather than
 * written by hand, because a link added later without them is invisible.
 *
 * A click from an email client arrives with no referrer, so GA4 files an
 * untagged newsletter click under Direct, next to bookmarks and typed-in
 * addresses. That made the newsletter impossible to measure: the analytics page
 * showed a large Direct number that could not be attributed to anything.
 * Tagged, the same clicks land in the Email channel and can be counted.
 */
export const UTM_SOURCE = "newsletter";
export const UTM_MEDIUM = "email";

/** Stable, sortable, one per issue: newsletter-2026-08-17. */
export const campaignId = (date = new Date()) => `newsletter-${date.toISOString().slice(0, 10)}`;

/**
 * Tag one URL. Anything that is not ours to tag comes back untouched: Mailchimp
 * merge tags (*|ARCHIVE|*, *|UNSUB|*), anchors, and mailto: links. Tagging that
 * is already present is never overwritten.
 */
export function tagged(url, { campaign, content } = {}) {
  if (!/^https?:\/\//i.test(url || "")) return url;
  let u;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  if (u.searchParams.has("utm_source")) return u.toString();
  u.searchParams.set("utm_source", UTM_SOURCE);
  u.searchParams.set("utm_medium", UTM_MEDIUM);
  if (campaign) u.searchParams.set("utm_campaign", campaign);
  // Which slot earned the click. The lead is expensive real estate and this is
  // the only way to find out whether it is worth what it costs.
  if (content) u.searchParams.set("utm_content", content);
  return u.toString();
}

const spacer = (px) =>
  `<tr><td height="${px}" style="height:${px}px;font-size:0;line-height:${px}px;">&nbsp;</td></tr>`;

// ---- story slots (the only thing that changes week to week) ----

/**
 * An interview headline split into its franchise and its own words.
 *
 * Interviews publish as "SME Leaders: Penny Joyner-Platt on finding the real
 * story", sometimes with an emoji in front. As a lead the franchise belongs on
 * the label above the picture, not repeated in 30px type under it. Anything
 * that does not look like a franchise prefix is left as an ordinary headline.
 */
export function interviewParts(title = "") {
  const plain = strip(title);
  const m = plain.match(/^(.{3,40}?(?:Leaders?|In the Chair|Meets|Profile|Interview|with))\s*(:?)\s+(.+)$/i);
  if (!m) return null;
  // "with" only counts with a colon after it. Without one, any news title
  // with "with" in its first forty characters read as an interview: on 4 Nov
  // 2026 "Dalaman Golf Club Opens With Ministers, Republic Cup Host" was
  // labelled The interview and cut to "Ministers, Republic Cup Host".
  if (/with$/i.test(m[1]) && !m[2]) return null;
  const franchise = m[1].replace(/^[^A-Za-z]+/, "").trim();
  return { franchise, headline: m[3].trim() };
}

// A section's label: small capitals in the title's colour.
const kicker = (cat, t, raw = false) =>
  `<span style="font-family:${t.sans};font-size:11px;font-weight:700;letter-spacing:0.1em;text-transform:uppercase;color:${
    (t.catColor && t.catColor[cat]) || t.brand
  };">${raw ? cat : esc(cat)}</span>`;

const imageLink = (href, src, width, alt, extra = "") => `
      <a href="${href}" style="text-decoration:none;display:block;">
        <img src="${esc(src)}" width="${width}" alt="${alt}"
          style="display:block;width:100%;max-width:${width}px;height:auto;border:0;outline:none;${extra}" />
      </a>`;

export function renderLead(s, { campaign, theme } = {}) {
  const t = theme || themeFor(null);
  const href = esc(tagged(s.link, { campaign, content: "lead" }));
  const interview = interviewParts(s.title);
  const label = interview ? `The interview &nbsp;&#183;&nbsp; ${esc(interview.franchise)}` : "Top story";
  const headline = interview ? clean(interview.headline) : clean(s.title);
  return `
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="border-collapse:collapse;">
  <tr><td style="padding:0;">${imageLink(href, s.imageLead, 520, clean(s.title))}</td></tr>
  ${spacer(20)}
  <tr><td style="padding:0;">${kicker(label, t, true)}</td></tr>
  ${spacer(10)}
  <tr>
    <td style="padding:0;">
      <a href="${href}" style="text-decoration:none;color:${t.ink};">
        <span class="ss-lead-h" style="font-family:${SERIF};font-size:32px;line-height:1.15;font-weight:400;color:${t.ink};">${headline}</span>
      </a>
    </td>
  </tr>
  ${spacer(12)}
  <tr><td style="padding:0;font-family:${SERIF};font-size:17px;line-height:1.6;color:${t.muted};">${clean(s.excerpt)}</td></tr>
  ${spacer(18)}
  <tr>
    <td style="padding:0;">
      <a href="${href}" style="font-family:${t.sans};font-size:15px;font-weight:700;color:${t.brand};text-decoration:none;border-bottom:2px solid ${t.brand};">${
        interview ? "Read the interview" : "Read the full story"
      }</a>
    </td>
  </tr>
</table>`;
}

/** Slots 2 and 3, the editor's picks: two cards that sit side by side. */
export function renderPick(s, { campaign, slot = "story", theme } = {}) {
  const t = theme || themeFor(null);
  const href = esc(tagged(s.link, { campaign, content: slot }));
  return `
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="border-collapse:collapse;">
  <tr><td style="padding:0;">${imageLink(href, s.imageLead || s.imageThumb, 250, clean(s.title))}</td></tr>
  ${spacer(14)}
  <tr><td style="padding:0;">${kicker(s.category, t)}</td></tr>
  ${spacer(6)}
  <tr>
    <td style="padding:0;">
      <a href="${href}" style="text-decoration:none;color:${t.ink};">
        <span style="font-family:${SERIF};font-size:19px;line-height:1.3;font-weight:400;color:${t.ink};">${clean(s.title)}</span>
      </a>
    </td>
  </tr>
  ${spacer(6)}
  <tr><td style="padding:0;font-family:${SERIF};font-size:14px;line-height:1.55;color:${t.muted};">${clean(s.excerpt, 110)}</td></tr>
</table>`;
}

/** Slots 4 to 10: a picture on the left, the label and headline beside it. */
export function renderRow(s, { campaign, slot = "story", theme } = {}) {
  const t = theme || themeFor(null);
  const href = esc(tagged(s.link, { campaign, content: slot }));
  return `
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="border-collapse:collapse;">
  <tr>
    <td class="ss-thumb" width="150" valign="top" style="width:150px;padding:0 18px 0 0;">${imageLink(href, s.imageThumb || s.imageLead, 150, clean(s.title))}</td>
    <td class="ss-copy" valign="top" style="padding:0;">
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="border-collapse:collapse;">
        <tr><td style="padding:0 0 6px 0;">${kicker(s.category, t)}</td></tr>
        <tr>
          <td style="padding:0;">
            <a href="${href}" style="text-decoration:none;color:${t.ink};">
              <span style="font-family:${SERIF};font-size:18px;line-height:1.3;font-weight:400;color:${t.ink};">${clean(s.title)}</span>
            </a>
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>`;
}

// How many of slots 2-10 get the full-width card treatment.
const PICKS = 2;

/** The ten section values for a campaign, keyed to the mc:edit regions. */
export function renderSections(stories, { campaign, site } = {}) {
  const t = themeFor(site);
  if (stories.length !== 10) throw new Error(`Need exactly 10 stories, got ${stories.length}`);
  const [lead, ...rest] = stories;
  const sections = { lead: renderLead(lead, { campaign, theme: t }) };
  rest.forEach((s, i) => {
    const slot = `story${i + 2}`;
    sections[slot] = i < PICKS ? renderPick(s, { campaign, slot, theme: t }) : renderRow(s, { campaign, slot, theme: t });
  });
  return sections;
}

// ---- the shell (fixed forever) ----

export function renderShell({ site, issueDate, logoUrl, logoWidth = 190, campaign }) {
  const NAME = site?.name || "";
  const HOME = site?.domain ? `https://${String(site.domain).replace(/^https?:\/\//, "")}` : "#";
  // The chrome links are tagged too, and separately from the stories: a click on
  // the wordmark is a different signal from a click on a headline.
  const home = (content) => esc(tagged(HOME, { campaign, content }));
  const t = themeFor(site);
  const slot = (key, attrs = `style="padding:0;"`) => `<td mc:edit="${key}" ${attrs}></td>`;

  // A section label in small capitals. Plain text, no rule under it: the one
  // coloured rule in the issue is the one under the masthead.
  const heading = (label) => `
      <tr>
        <td style="padding:0 0 18px 0;font-family:${t.sans};font-size:12px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;white-space:nowrap;color:${t.ink};">${label}</td>
      </tr>`;

  // Slots 4 to 10, each on its own row under a light divider.
  const rows = Array.from(
    { length: 7 },
    (_, i) => `
      <tr>
        <td style="padding:18px 0;border-top:1px solid ${t.line};">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="border-collapse:collapse;">
            <tr>${slot(`story${i + 4}`)}</tr>
          </table>
        </td>
      </tr>`
  ).join("\n");

  return `<!doctype html>
<html lang="en" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<meta name="x-apple-disable-message-reformatting" />
<meta name="color-scheme" content="light" />
<meta name="supported-color-schemes" content="light" />
<title>${esc(NAME)}</title>
<!--[if !mso]><!-->
<link href="${t.fontCss}" rel="stylesheet" />
<!--<![endif]-->
<!--[if mso]>
<style>* { font-family: Arial, Helvetica, sans-serif !important; }</style>
<![endif]-->
<style>
  :root { color-scheme: light only; supported-color-schemes: light only; }
  @media only screen and (max-width:520px) {
    .ss-wrap { width:100% !important; }
    .ss-pad { padding-left:20px !important; padding-right:20px !important; }
    .ss-col { display:block !important; width:100% !important; padding:0 0 30px 0 !important; }
    .ss-col img { max-width:100% !important; }
    .ss-thumb, .ss-copy { display:block !important; width:100% !important; padding:0 !important; }
    .ss-thumb { padding-bottom:12px !important; }
    .ss-thumb img { width:100% !important; max-width:100% !important; }
    .ss-lead-h { font-size:25px !important; }
  }
</style>
</head>
<body style="margin:0;padding:0;background-color:${t.surface};">
<div style="display:none;font-size:1px;color:${t.surface};line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;">*|MC_PREVIEW_TEXT|*</div>

<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="border-collapse:collapse;background-color:${t.surface};">
<tr>
<td align="center" style="padding:0;">

<table role="presentation" class="ss-wrap" cellpadding="0" cellspacing="0" border="0" width="600" style="width:600px;max-width:600px;border-collapse:collapse;">

  <tr>
    <td align="center" style="padding:14px 24px 12px 24px;font-family:${t.sans};font-size:12px;color:${t.mutedLight};">
      <a href="*|ARCHIVE|*" style="text-decoration:none;color:${t.mutedLight};">View this email in your browser</a>
    </td>
  </tr>

  <tr>
    <td align="center" class="ss-pad" style="padding:40px 40px 18px 40px;background-color:${t.white};">
      <a href="${home("logo")}" style="text-decoration:none;display:inline-block;">
        ${
          logoUrl
            ? `<img src="${esc(logoUrl)}" width="${logoWidth}" alt="${esc(NAME)}"
          style="display:block;width:${logoWidth}px;height:auto;border:0;outline:none;" />`
            : `<span style="font-family:${t.sans};font-size:24px;font-weight:700;color:${t.ink};">${esc(NAME)}</span>`
        }
      </a>
    </td>
  </tr>
  <tr>
    <td align="center" class="ss-pad" style="padding:0 40px 22px 40px;background-color:${t.white};font-family:${t.sans};font-size:12px;letter-spacing:0.12em;text-transform:uppercase;color:${t.muted};">
      The weekly briefing &nbsp;&#183;&nbsp; ${esc(issueDate)}
    </td>
  </tr>
  <tr>
    <td class="ss-pad" style="padding:0 40px;background-color:${t.white};">
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="border-collapse:collapse;">
        <tr><td height="3" bgcolor="${t.brand}" style="height:3px;background-color:${t.brand};font-size:3px;line-height:3px;">&nbsp;</td></tr>
      </table>
    </td>
  </tr>

  <tr>
    <td class="ss-pad" style="padding:30px 40px 0 40px;background-color:${t.white};">
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="border-collapse:collapse;">
        <tr>${slot("lead")}</tr>
      </table>
    </td>
  </tr>

  <tr>
    <td class="ss-pad" style="padding:44px 40px 0 40px;background-color:${t.white};">
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="border-collapse:collapse;">
${heading("Editor's picks")}
        <tr>
          <td style="padding:0;">
            <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="border-collapse:collapse;">
              <tr>
                ${slot("story2", `class="ss-col" width="50%" valign="top" style="width:50%;padding:0 10px 0 0;"`)}
                ${slot("story3", `class="ss-col" width="50%" valign="top" style="width:50%;padding:0 0 0 10px;"`)}
              </tr>
            </table>
          </td>
        </tr>
      </table>
    </td>
  </tr>

  <tr>
    <td class="ss-pad" style="padding:40px 40px 0 40px;background-color:${t.white};">
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="border-collapse:collapse;">
${heading("More this week")}
${rows}
      </table>
    </td>
  </tr>

  <tr>
    <td align="center" class="ss-pad" style="padding:30px 40px 44px 40px;background-color:${t.white};">
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="border-collapse:separate;">
        <tr>
          <td align="center" bgcolor="${t.ink}" style="background-color:${t.ink};padding:15px 34px;mso-padding-alt:15px 34px;">
            <a href="${home("cta")}" style="display:block;font-family:${t.sans};font-size:15px;font-weight:700;line-height:1;color:${t.white};text-decoration:none;white-space:nowrap;">Visit ${esc(NAME)}</a>
          </td>
        </tr>
      </table>
    </td>
  </tr>

  <tr>
    <td class="ss-pad" style="padding:36px 40px 40px 40px;background-color:${t.surface};">
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="border-collapse:collapse;">
        <tr>
          <td style="padding:0;font-family:${t.sans};font-size:16px;font-weight:700;color:${t.ink};line-height:1.3;">
            ${esc(NAME)}
          </td>
        </tr>
        ${spacer(8)}
        <tr>
          <td style="padding:0;font-family:${t.sans};font-size:13px;line-height:1.6;color:${t.muted};">
            ${site?.strapline || `Practical guidance for ${site?.audience || "our readers"}.`}
          </td>
        </tr>
        ${spacer(22)}
        <tr>
          <td style="padding:0;font-family:${t.sans};font-size:12px;line-height:1.8;color:${t.muted};">
            You are receiving this because you are a named contact at a UK business in a sector we cover. We use your business contact details to send this weekly briefing under our legitimate interest as a trade publisher. You can stop it at any time with one click.
          </td>
        </tr>
        ${spacer(18)}
        <tr>
          <td style="padding:0;font-family:${t.sans};font-size:12px;line-height:1.8;color:${t.muted};">
            Published by Cogent Multimedia Ltd, 5 Jubilee Way, Faversham, Kent.
          </td>
        </tr>
        ${spacer(10)}
        <tr>
          <td style="padding:0;font-family:${t.sans};font-size:12px;line-height:1.8;color:${t.muted};">
            <a href="${esc(tagged(`${HOME}/privacy-policy/`, { campaign, content: "footer" }))}" style="color:${t.muted};text-decoration:none;">Privacy policy</a>
            &nbsp;&nbsp;&#183;&nbsp;&nbsp;
            <a href="${esc(tagged(`${HOME}/editorial-standards/`, { campaign, content: "footer" }))}" style="color:${t.muted};text-decoration:none;">Editorial standards</a>
            &nbsp;&nbsp;&#183;&nbsp;&nbsp;
            <a href="${esc(tagged(`${HOME}/contact/`, { campaign, content: "footer" }))}" style="color:${t.muted};text-decoration:none;">Contact</a>
          </td>
        </tr>
        ${spacer(18)}
        <tr>
          <td style="padding:0;font-family:${t.sans};font-size:12px;line-height:1.8;color:${t.muted};">
            <a href="*|UNSUB|*" style="color:${t.ink};text-decoration:none;font-weight:700;">Unsubscribe</a>
            &nbsp;&nbsp;&#183;&nbsp;&nbsp;
            <a href="*|UPDATE_PROFILE|*" style="color:${t.muted};text-decoration:none;">Update your preferences</a>
          </td>
        </tr>
      </table>
    </td>
  </tr>

  <tr><td align="center" class="ss-pad" style="padding:22px 32px 40px 32px;font-family:${t.sans};font-size:11px;line-height:1.7;color:${t.mutedLight};">
    <span style="font-family:${t.sans};font-size:11px;line-height:1.7;color:${t.mutedLight};">*|HTML:LIST_ADDRESS_HTML|*</span>
  </td></tr>

</table>

</td>
</tr>
</table>
</body>
</html>`;
}

/**
 * The shell with its ten regions filled in — what the issue will actually look
 * like in an inbox.
 *
 * Mailchimp does this itself at send time by substituting each `mc:edit`
 * region, so nothing in the sending path needs it. A proof does: the shell and
 * the sections are useless separately, and the only way anyone reviewed an
 * issue before sending was to send it.
 *
 * Mailchimp merge tags (*|UNSUB|*, *|HTML:LIST_ADDRESS_HTML|*) are left alone.
 * They are inert in a browser and visible as themselves, which is the honest
 * thing for a proof: they show where the real values will land rather than
 * pretending the footer is finished.
 */
export function spliceSections(shell, sections) {
  return shell.replace(
    /<td mc:edit="([a-z0-9]+)"([^>]*)><\/td>/gi,
    (whole, key, attrs) => (sections[key] ? `<td${attrs}>${sections[key]}</td>` : whole)
  );
}
