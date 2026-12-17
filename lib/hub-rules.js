// The hub inbox's Gmail queries that more than one script has to agree on.
//
// Written 17 Dec 2026, when JB came back from a week off to 250 emails: the
// out-of-office replies to every newsletter were in the inbox, and the website
// enquiries and new subscribers were there too, but already marked read.
//
// Both came from how Gmail combines filters. "Never spam" (remove SPAM) puts a
// message INTO the inbox, and beats a second filter that says "skip the inbox".
// So any mail a never-spam rule matches cannot be archived by a noise rule:
// the noise rule only gets to mark it read. Every never-spam rule here
// therefore leaves out the mail the noise rules are meant to bury.

export const BOUNCE_FROM = "from:(mailer-daemon OR postmaster)";

// Auto-replies by subject. Kept in step with ACK_SUBJECTS in mail-triage.js.
export const AUTO_REPLY =
  'subject:("out of office" OR "automatic reply" OR "auto-reply" OR "autoreply" OR "abwesenheit" OR "thank you for contacting" OR "we have received your")';

// Looser wording, only trusted on mail sent to a newsletter's own address,
// where a person writing "maternity leave" as a subject is not a conversation.
export const NEWSLETTER_AUTO =
  'subject:("out of the office" OR "maternity leave" OR "annual leave" OR "no longer work" OR "no longer works" OR "not always monitored" OR "risposta automatica" OR "automatische antwort" OR "réponse automatique" OR "respuesta automática")';

const domainOf = (email) => email.split("@")[1];

/** The address each title's website sends its own notices from. */
export const siteSenders = (emails) => `from:(${emails.map((e) => `noreply@${domainOf(e)}`).join(" OR ")})`;

/** Auto-replies to a newsletter. Mailchimp sends as news@news.<domain>. */
export const newsletterAutoReplies = (emails) =>
  `to:(${emails.map((e) => `news@news.${domainOf(e)}`).join(" OR ")}) ${NEWSLETTER_AUTO}`;

/**
 * Never-spam for the copies the other titles forward in. A forwarded copy fails
 * SPF at the second hop, so without this a real reply can land in spam. Split,
 * because Gmail refuses a filter over 1,500 characters.
 */
export function forwardedCopies(emails, size = 5) {
  const out = [];
  for (let i = 0; i < emails.length; i += size) {
    const a = emails.slice(i, i + size).join(" OR ");
    out.push(`(to:(${a}) OR cc:(${a}) OR deliveredto:(${a})) -${BOUNCE_FROM} -${AUTO_REPLY} -${NEWSLETTER_AUTO}`);
  }
  return out;
}

/**
 * What a website's own notice is, from its subject, or null. The wording is
 * cogent-base's inc/enquiries.php and inc/newsletter.php.
 */
export function noticeKind(fromEmail, subject, siteDomains) {
  const [local, domain] = String(fromEmail).toLowerCase().split("@");
  if (local !== "noreply" || !siteDomains.has(domain)) return null;
  const s = String(subject || "");
  if (/\]\s*New subscriber:/i.test(s)) return "subscriber";
  const m = s.match(/\]\s*(.+?)\s+enquiry from\s/i);
  if (!m) return null;
  return /advertis/i.test(m[1]) ? "advertising" : /editorial|story/i.test(m[1]) ? "editorial" : "website";
}

/** The same four kinds, as Gmail subject queries. */
export const NOTICE_SUBJECT = {
  subscriber: 'subject:"New subscriber"',
  advertising: 'subject:"Advertising enquiry from"',
  editorial: 'subject:"Editorial or a story tip enquiry from"',
  website: 'subject:"enquiry from" -subject:"Advertising enquiry from" -subject:"Editorial or a story tip enquiry from"',
};
