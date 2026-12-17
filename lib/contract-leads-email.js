import { mc, ensureLogo, sendingDomainReady, isNewsletterEnabled, LEADS_TITLE_MARK } from "./newsletter";
import { tagged, themeFor } from "./newsletter-template";
import { wordmarkFor, mastheadDisplayWidth } from "./brand/wordmarks";

// The Tuesday email that tells readers this week's contract list is up.
//
// It goes ONLY to people who asked for the list: the theme tags them in
// Mailchimp with the page's name when they open their link. The rest of the
// title's audience never asked for a third email a week and never gets one, and
// the send is refused if Mailchimp is about to mail more people than the tag
// holds.

const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const UK = { timeZone: "Europe/London" };

/** Same rounding as cogent_leads_money() in the theme, so the two agree. */
export function money(value, gross) {
  if (!(value > 0)) return "";
  const text =
    value >= 999_500
      ? `£${(value / 1e6).toFixed(value >= 1e7 ? 0 : 1).replace(/\.0$/, "")}m`
      : value >= 1000
        ? `£${Math.round(value / 1000)}k`
        : `£${Math.round(value)}`;
  return text + (gross ? "*" : "");
}

export const subjectOf = (cfg, run) => cfg.subject.replace("%d", run.open);

export function renderLeadsEmail({ site, cfg, run, logoUrl, logoWidth }) {
  const C = themeFor(site);
  const font = `font-family:${C.sans}`;
  const campaign = `contract-list-${run.issue}`;
  const open = esc(tagged(run.link, { campaign, content: "open-list" }));
  const gap = (px) => `<tr><td height="${px}" style="height:${px}px;font-size:0;line-height:${px}px;">&nbsp;</td></tr>`;
  const first = run.email.picks;
  const starred = first.some((p) => p.gross);
  // Nobody is told "0 new", or given a count on the first one.
  const fresh = run.added > 0 ? ` ${run.added} ${run.added === 1 ? "is" : "are"} new since last week.` : "";
  const by = (d) => new Date(d).toLocaleDateString("en-GB", { ...UK, day: "numeric", month: "long" });

  const pick = (p) => `
    <tr><td style="padding:0;${font};font-size:22px;line-height:1.2;font-weight:700;color:${C.brand};">${esc(money(p.value, p.gross))}</td></tr>
    ${gap(4)}
    <tr><td style="padding:0;${font};font-size:18px;line-height:1.35;font-weight:700;"><a href="${open}" style="color:${C.ink};text-decoration:none;">${esc(p.title)}</a></td></tr>
    ${gap(4)}
    <tr><td style="padding:0;${font};font-size:15px;line-height:1.5;color:${C.muted};">${esc(p.why)}</td></tr>
    ${gap(4)}
    <tr><td style="padding:0;${font};font-size:15px;line-height:1.5;color:${C.ink};">${esc(p.where)}. Bid by <b>${by(p.end)}</b></td></tr>
    ${gap(26)}`;

  return `<!doctype html>
<html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(subjectOf(cfg, run))}</title>
<!--[if !mso]><!--><link href="${esc(C.fontCss)}" rel="stylesheet"><!--<![endif]--></head>
<body style="margin:0;padding:0;background:${C.surface};">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.surface}"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;" bgcolor="#FFFFFF"><tr><td style="padding:28px 28px 8px 28px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
    <tr><td style="padding:0;${font};font-size:22px;font-weight:700;color:${C.ink};"><a href="${open}" style="color:${C.ink};text-decoration:none;">${
      logoUrl ? `<img src="${esc(logoUrl)}" width="${logoWidth}" alt="${esc(site.name)}" style="display:block;border:0;width:${logoWidth}px;height:auto;">` : esc(site.name)
    }</a></td></tr>
    ${gap(28)}
    <tr><td style="padding:0;${font};font-size:32px;line-height:1.12;font-weight:700;color:${C.ink};">${esc(cfg.headline.replace("%d", run.open))}</td></tr>
    ${gap(12)}
    <tr><td style="padding:0;${font};font-size:17px;line-height:1.5;color:${C.muted};">${esc(cfg.intro.replace("%s", money(run.email.total)))}${esc(fresh)}</td></tr>
    ${gap(22)}
    <tr><td style="padding:0;"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="${C.ink}" style="border-radius:8px;"><a href="${open}" style="display:inline-block;padding:15px 24px;${font};font-size:16px;font-weight:700;color:#FFFFFF;text-decoration:none;">Open the full list</a></td></tr></table></td></tr>
    ${gap(34)}
    <tr><td style="padding:0;${font};font-size:20px;line-height:1.3;font-weight:700;color:${C.ink};">Worth a look first</td></tr>
    ${gap(16)}
    ${first.map(pick).join("")}
    <tr><td style="padding:0;${font};font-size:16px;line-height:1.5;"><a href="${open}" style="color:${C.brand};font-weight:700;text-decoration:underline;">See all ${run.open} contracts</a></td></tr>
    ${gap(30)}
    <tr><td style="padding:0;${font};font-size:12px;line-height:1.7;color:${C.muted};">Values are the buyer's estimate for the whole contract${starred ? ". Those marked * include VAT" : ""}. Check the deadline on the official notice before you bid. Contains public sector information licensed under the Open Government Licence v3.0.</td></tr>
    ${gap(12)}
    <tr><td style="padding:0;${font};font-size:12px;line-height:1.7;color:${C.muted};">You asked for this list at ${esc(new URL(run.link).hostname.replace(/^www\./, ""))}. <a href="*|UNSUB|*" style="color:${C.ink};font-weight:700;">Unsubscribe</a></td></tr>
    ${gap(8)}
    <tr><td style="padding:0;${font};font-size:11px;line-height:1.7;color:${C.muted};">*|HTML:LIST_ADDRESS_HTML|*</td></tr>
    ${gap(20)}
</table></td></tr></table></td></tr></table></body></html>`;
}

const dateOf = (issue) => new Date(`${issue}T12:00:00Z`).toLocaleDateString("en-GB", { ...UK, day: "numeric", month: "long", year: "numeric" });

/** Readers who asked for the list: the Mailchimp tag and how many carry it. */
async function readers(audienceId, tag) {
  const { segments = [] } = await mc(`/lists/${audienceId}/segments?type=static&count=1000&fields=segments.id,segments.name,segments.member_count`);
  return segments.find((s) => s.name === tag) || null;
}

/**
 * Send one week's email, once. Returns { note } and, if it went, { campaignId }.
 *
 * Asks Mailchimp rather than our own records whether this week's has gone,
 * because a run can die between the send and the note saying it was sent.
 */
export async function sendLeadsEmail(site, cfg, run, mailchimp) {
  if (!isNewsletterEnabled()) return { note: "Not emailed: NEWSLETTER_ENABLED is false." };
  if (!run.link) return { note: "Not emailed: the site gave no link to send. Its theme needs updating." };
  const { audienceId, fromEmail: from } = mailchimp || {};
  if (!audienceId || !from) return { note: "Not emailed: no Mailchimp details for this title." };
  const domain = await sendingDomainReady(from);
  if (!domain.ok) return { note: `Not emailed: ${domain.why}.` };

  const tag = await readers(audienceId, cfg.page);
  if (!tag?.member_count) return { note: "Nobody has asked for the list yet, so no email was sent." };

  const title = `${site.name} ${LEADS_TITLE_MARK} - ${dateOf(run.issue)}`;
  const recent = await mc(`/campaigns?list_id=${audienceId}&count=20&sort_field=create_time&sort_dir=DESC&fields=campaigns.id,campaigns.status,campaigns.settings.title`);
  for (const c of (recent.campaigns || []).filter((x) => x.settings?.title === title)) {
    if (c.status !== "save") return { note: "Already emailed.", campaignId: c.id };
    // A draft from a run that died before sending. Nobody has had it.
    await mc(`/campaigns/${c.id}`, { method: "DELETE" });
  }

  const mark = wordmarkFor(site.slug);
  const logo = mark?.masthead || mark?.png;
  const html = renderLeadsEmail({
    site,
    cfg,
    run,
    logoUrl: logo ? await ensureLogo(site, logo.toString("base64")) : "",
    logoWidth: mastheadDisplayWidth(mark),
  });
  if (/undefined|NaN|\[object|src=""/.test(html)) throw new Error("the contract email contains a broken value");

  const made = await mc("/campaigns", {
    method: "POST",
    body: JSON.stringify({
      type: "regular",
      recipients: { list_id: audienceId, segment_opts: { saved_segment_id: tag.id } },
      settings: {
        subject_line: subjectOf(cfg, run),
        preview_text: run.email.picks.map((p) => p.title).join(". ").slice(0, 145),
        title,
        from_name: `${site.authorName || "The editor"} | ${site.name}`,
        reply_to: from,
        auto_footer: false,
      },
    }),
  });
  await mc(`/campaigns/${made.id}/content`, { method: "PUT", body: JSON.stringify({ html }) });

  // The one mistake that could not be taken back: mailing everybody.
  const ready = await mc(`/campaigns/${made.id}?fields=recipients.recipient_count,recipients.segment_opts`);
  const count = ready.recipients?.recipient_count;
  if (!(count <= tag.member_count) || !ready.recipients?.segment_opts?.saved_segment_id) {
    await mc(`/campaigns/${made.id}`, { method: "DELETE" });
    throw new Error(`contract email stopped: it was about to go to ${count} people and only ${tag.member_count} asked for it`);
  }

  await mc(`/campaigns/${made.id}/actions/send`, { method: "POST" });
  return { note: `Emailed to ${count}.`, campaignId: made.id };
}
