// Sending mail as a real person from a real mailbox.
//
// Outreach lands in a stranger's inbox and asks them to act, so it has to come
// from jb@smartsme.co.uk itself: replies belong in the inbox JB already reads,
// and the domain's own reputation is the only sending reputation this engine
// has. That rules out a transactional provider on a fresh subdomain and points
// at Gmail, which a service account can only reach by impersonating the user
// through domain-wide delegation. Hence the `subject` argument below.
import { getGoogleAccessToken, isGoogleConfigured, googleServiceAccountEmail } from "./google";

const SCOPES = ["https://www.googleapis.com/auth/gmail.send"];
const READ_SCOPES = ["https://www.googleapis.com/auth/gmail.readonly"];
const MODIFY_SCOPES = ["https://www.googleapis.com/auth/gmail.modify"];

// The sending identity comes from the title's `outreach` credential, not the
// environment. The service-account key stays fleet-wide — one Google project
// impersonates every title's mailbox — but WHICH mailbox is per title, and
// twenty-five titles cannot share one OUTREACH_FROM_EMAIL.
export function outreachSender(outreach) {
  const email = outreach?.fromEmail;
  if (!email) return null;
  return {
    email,
    name: outreach.fromName || "James Burke",
    replyTo: outreach.replyTo || email,
  };
}

export function isGmailConfigured(outreach) {
  return Boolean(isGoogleConfigured() && outreach?.fromEmail);
}

// Why sending is unavailable, in the words of whoever has to fix it.
export function gmailSetupHint(outreach) {
  if (!isGoogleConfigured()) return "No Google service-account key (GOOGLE_SERVICE_ACCOUNT_JSON).";
  if (!outreach?.fromEmail)
    return "Add the outreach credential: the mailbox this title sends from.";
  return null;
}

const b64url = (buf) =>
  Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

// Headers are latin-1 on the wire, so anything outside it needs RFC 2047. A
// brand called Wärtsilä in the subject line is not hypothetical in this sector.
function encodeHeader(value) {
  const v = String(value || "");
  if (/^[\x20-\x7E]*$/.test(v)) return v;
  return `=?UTF-8?B?${Buffer.from(v, "utf-8").toString("base64")}?=`;
}

function formatAddress(email, name) {
  if (!name) return email;
  return `${encodeHeader(name)} <${email}>`;
}

// Base64 for both parts rather than quoted-printable: it sidesteps line-length
// limits and 8-bit characters in one go, and Gmail is happy to take it.
function buildMime({ from, to, subject, text, html, replyTo, unsubscribeUrl, unsubscribeMailto, inReplyTo }) {
  const boundary = `mime-${b64url(`${subject}${to}`).slice(0, 24)}`;
  const headers = [
    `From: ${from}`,
    `To: ${to}`,
    replyTo ? `Reply-To: ${replyTo}` : null,
    `Subject: ${encodeHeader(subject)}`,
    // Answering a live conversation out of thread reads like a different
    // sender and loses everything the reader already agreed to. Both headers,
    // because clients disagree about which one they honour.
    inReplyTo ? `In-Reply-To: ${inReplyTo}` : null,
    inReplyTo ? `References: ${inReplyTo}` : null,
    "MIME-Version: 1.0",
  ];
  // One-click unsubscribe. Required by Gmail and Yahoo for bulk senders, and
  // the honest version of the opt-out promised in the footer.
  const unsub = [
    unsubscribeMailto ? `<mailto:${unsubscribeMailto}?subject=unsubscribe>` : null,
    unsubscribeUrl ? `<${unsubscribeUrl}>` : null,
  ].filter(Boolean);
  if (unsub.length) {
    headers.push(`List-Unsubscribe: ${unsub.join(", ")}`);
    if (unsubscribeUrl) headers.push("List-Unsubscribe-Post: List-Unsubscribe=One-Click");
  }
  headers.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);

  const part = (type, body) =>
    [
      `--${boundary}`,
      `Content-Type: ${type}; charset="UTF-8"`,
      "Content-Transfer-Encoding: base64",
      "",
      Buffer.from(body, "utf-8").toString("base64").replace(/(.{76})/g, "$1\r\n"),
      "",
    ].join("\r\n");

  return [
    headers.filter(Boolean).join("\r\n"),
    "",
    part("text/plain", text),
    part("text/html", html),
    `--${boundary}--`,
    "",
  ].join("\r\n");
}

export async function sendGmail({
  outreach,
  to,
  toName,
  subject,
  text,
  html,
  unsubscribeUrl,
  unsubscribeMailto,
  // Message-Id of the mail being answered, and the Gmail thread it sits in.
  // Supply both: the headers make other clients thread it, threadId makes
  // Gmail file our own copy in the same conversation.
  inReplyTo,
  threadId,
}) {
  const sender = outreachSender(outreach);
  if (!sender) throw new Error(gmailSetupHint(outreach) || "Gmail sending is not configured.");
  if (!to) throw new Error("No recipient address.");

  const raw = buildMime({
    from: formatAddress(sender.email, sender.name),
    to: formatAddress(to, toName),
    replyTo: sender.replyTo === sender.email ? null : sender.replyTo,
    subject,
    text,
    html,
    unsubscribeUrl,
    unsubscribeMailto: unsubscribeMailto || sender.replyTo,
    inReplyTo,
  });

  const token = await getGoogleAccessToken(SCOPES, sender.email);
  const res = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ raw: b64url(raw), ...(threadId ? { threadId } : {}) }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = body?.error?.message || `HTTP ${res.status}`;
    // Two different 403s that need two different consoles, and Google's own
    // wording is the only way to tell them apart. Guessing wrong sends you to
    // the wrong admin screen, so match the API-disabled case explicitly first.
    if (/has not been used in project|is disabled/i.test(msg)) {
      throw new Error(
        `The Gmail API is not enabled on the Google Cloud project. Enable it at console.cloud.google.com → APIs and services → Library → Gmail API, then retry. Full message: ${msg}`
      );
    }
    if (res.status === 403) {
      throw new Error(
        `Gmail refused the send: ${msg}. Check that gmail.send is one of the scopes on the domain-wide delegation for ${googleServiceAccountEmail() || "the service account"}.`
      );
    }
    throw new Error(`Gmail send failed: ${msg}`);
  }
  return { id: body.id, threadId: body.threadId };
}

// Has this address written back?
//
// Replies land in a human inbox, so without this the queue only knows what JB
// remembers to tick off, and "who replied" becomes a question the engine cannot
// answer. Read access is a SEPARATE scope from sending: if it has not been added
// to the domain-wide delegation this returns null rather than throwing, and the
// caller falls back to whatever has been marked by hand.
export async function repliedSince(outreach, fromEmail, sinceDate) {
  if (!isGmailConfigured(outreach) || !fromEmail) return null;
  const sender = outreachSender(outreach);
  // Gmail's after: takes a date, not a timestamp, and rounds the wrong way for
  // us. A day of slack costs nothing here and avoids missing a same-day reply.
  const after = new Date((sinceDate ? new Date(sinceDate).getTime() : Date.now()) - 86400000)
    .toISOString()
    .slice(0, 10)
    .replace(/-/g, "/");
  const q = `from:${fromEmail} after:${after}`;

  let token;
  try {
    token = await getGoogleAccessToken(READ_SCOPES, sender.email);
  } catch {
    return null; // readonly not delegated
  }

  const res = await fetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=1&q=${encodeURIComponent(q)}`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!res.ok) return null;
  const body = await res.json().catch(() => ({}));
  return Boolean(body.resultSizeEstimate) && Array.isArray(body.messages) && body.messages.length > 0;
}

// The inbox itself, read for display on the Mail tab rather than for the
// engine. Same delegation and the same graceful degradation as repliedSince:
// a mailbox whose readonly scope is missing renders a hint, not a crash.
//
// `q` narrows it with Gmail's own search syntax, so a job looking for one
// kind of mail fetches only the few that might be it instead of the latest
// `max` of everything (the enquiry capture, lib/enquiry-capture.js). That job
// also sets inboxOnly: false (the whole mailbox, filtered by q), includeSpam
// (the junk folder too) and pages (up to that many pages of `max`, for a
// backfill over all history). Each message says whether it is in the inbox
// or junk.
export async function listInbox(outreach, { max = 25, q = "", inboxOnly = true, includeSpam = false, pages = 1 } = {}) {
  const empty = { available: false, reason: gmailSetupHint(outreach) || "Gmail is not configured." };
  if (!isGmailConfigured(outreach)) return empty;
  const sender = outreachSender(outreach);

  let token;
  try {
    token = await getGoogleAccessToken(READ_SCOPES, sender.email);
  } catch {
    return { available: false, reason: `gmail.readonly is not delegated for ${sender.email}.` };
  }

  const ids = [];
  let pageToken = "";
  for (let page = 0; page < pages; page++) {
    const params = new URLSearchParams({ maxResults: String(max) });
    if (inboxOnly) params.set("labelIds", "INBOX");
    if (q) params.set("q", q);
    if (includeSpam) params.set("includeSpamTrash", "true");
    if (pageToken) params.set("pageToken", pageToken);
    const list = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages?${params}`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    });
    if (!list.ok) return { available: false, reason: `Gmail refused the inbox read (HTTP ${list.status}).` };
    const body = await list.json().catch(() => ({}));
    ids.push(...(body.messages || []));
    pageToken = body.nextPageToken || "";
    if (!pageToken) break;
  }

  // Read in batches of 25: the inbox views ask for 15-40 and are unaffected,
  // but a backfill of hundreds at once is how Gmail starts answering 429.
  const read = async ({ id }) => {
    const res = await fetch(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Reply-To&metadataHeaders=Subject&metadataHeaders=Date&metadataHeaders=Message-ID&metadataHeaders=List-Unsubscribe&metadataHeaders=Auto-Submitted&metadataHeaders=Precedence&metadataHeaders=X-Auto-Response-Suppress`,
      { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" }
    );
    if (!res.ok) return null;
    const m = await res.json().catch(() => null);
    if (!m) return null;
    const h = Object.fromEntries((m.payload?.headers || []).map((x) => [x.name.toLowerCase(), x.value]));
    return {
      id: m.id,
      threadId: m.threadId,
      from: h.from || "",
      // The websites' enquiry form sends from noreply@ with the reader in
      // Reply-To; see formEnquiry in lib/mail-triage.js.
      replyTo: h["reply-to"] || "",
      subject: h.subject || "(no subject)",
      date: h.date ? new Date(h.date).toISOString() : null,
      snippet: m.snippet || "",
      // Kept intact by Gmail forwarding, so the same email reaching two of
      // our inboxes can be recognised as one (lib/fleet-mail.js).
      messageId: h["message-id"] || "",
      unread: (m.labelIds || []).includes("UNREAD"),
      // Bulk-mail and auto-reply markers, for the triage on the fleet
      // dashboard. Real correspondence carries none of these.
      listUnsubscribe: Boolean(h["list-unsubscribe"]),
      autoSubmitted:
        (h["auto-submitted"] || "no").toLowerCase() !== "no" ||
        // Exchange's way of saying "I am a robot, please don't reply".
        Boolean(h["x-auto-response-suppress"]),
      precedence: (h.precedence || "").toLowerCase(),
      inInbox: (m.labelIds || []).includes("INBOX"),
      spam: (m.labelIds || []).includes("SPAM"),
    };
  };
  const messages = [];
  for (let i = 0; i < ids.length; i += 25) {
    messages.push(...(await Promise.all(ids.slice(i, i + 25).map(read))).filter(Boolean));
  }

  return { available: true, address: sender.email, messages };
}

/**
 * Mark messages as read in this title's mailbox, for "Mark all read" on the
 * home page. Needs gmail.modify, a separate grant from the readonly scope the
 * inbox is listed with; the inbox labelling job already uses it. Returns
 * { ok, reason } rather than throwing, so one mailbox without the grant does
 * not stop the others.
 */
export async function markRead(outreach, ids) {
  if (!ids?.length) return { ok: true, count: 0 };
  if (!isGmailConfigured(outreach)) return { ok: false, reason: "Gmail is not configured." };
  const sender = outreachSender(outreach);
  let token;
  try {
    token = await getGoogleAccessToken(MODIFY_SCOPES, sender.email);
  } catch {
    return { ok: false, reason: `gmail.modify is not delegated for ${sender.email}.` };
  }
  for (let i = 0; i < ids.length; i += 900) {
    const res = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/batchModify", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ids: ids.slice(i, i + 900), removeLabelIds: ["UNREAD"] }),
      cache: "no-store",
    });
    if (!res.ok) return { ok: false, reason: `Gmail refused the change (HTTP ${res.status}).` };
  }
  return { ok: true, count: ids.length };
}

/** One full message for the reading pane. Body is returned as plain text:
 * a stranger's HTML email rendered inside the dashboard is an XSS looking
 * for somewhere to happen, so the HTML part is stripped, never displayed. */
export async function readInboxMessage(outreach, id) {
  if (!isGmailConfigured(outreach)) return null;
  const sender = outreachSender(outreach);
  let token;
  try {
    token = await getGoogleAccessToken(READ_SCOPES, sender.email);
  } catch {
    return null;
  }

  const res = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=full`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  if (!res.ok) return null;
  const m = await res.json().catch(() => null);
  if (!m) return null;

  const h = Object.fromEntries((m.payload?.headers || []).map((x) => [x.name.toLowerCase(), x.value]));
  const part = (payload, mime) => {
    if (!payload) return null;
    if (payload.mimeType === mime && payload.body?.data) return dsnDecode(payload.body.data);
    for (const p of payload.parts || []) {
      const hit = part(p, mime);
      if (hit) return hit;
    }
    return null;
  };

  let body = part(m.payload, "text/plain");
  if (!body) {
    const html = part(m.payload, "text/html");
    if (html) {
      body = html
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<\/(p|div|h[1-6]|li|br|tr)>/gi, "\n")
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;/g, " ")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&#0?39;/g, "'")
        .replace(/[ \t]+/g, " ")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
    }
  }

  return {
    id: m.id,
    threadId: m.threadId,
    from: h.from || "",
    to: h.to || "",
    subject: h.subject || "(no subject)",
    date: h.date ? new Date(h.date).toISOString() : null,
    body: body || m.snippet || "(no readable body)",
    // What a reply needs: who it goes back to and which message it answers.
    cc: h.cc || "",
    replyTo: h["reply-to"] || "",
    messageId: h["message-id"] || "",
    attachments: attachmentParts(m.payload).map((p) => ({
      filename: p.filename,
      mimeType: p.mimeType,
      size: p.body?.size || 0,
    })),
  };
}

// Every named attachment in a message, inline images included.
function attachmentParts(payload) {
  const out = [];
  (function walk(p) {
    if (!p) return;
    if (p.filename && p.body?.attachmentId) out.push(p);
    for (const child of p.parts || []) walk(child);
  })(payload);
  return out;
}

/**
 * Inbox search, headers and snippet only: the cheap first look before reading
 * any one message in full. `query` is Gmail's own search syntax.
 */
export async function searchInbox(outreach, query, max = 10) {
  if (!isGmailConfigured(outreach)) return { available: false, reason: gmailSetupHint(outreach), messages: [] };
  const sender = outreachSender(outreach);
  let token;
  try {
    token = await getGoogleAccessToken(READ_SCOPES, sender.email);
  } catch {
    return { available: false, reason: `gmail.readonly is not delegated for ${sender.email}.`, messages: [] };
  }
  const auth = { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" };
  const list = await fetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=${max}&q=${encodeURIComponent(query)}`,
    auth
  );
  if (!list.ok) return { available: false, reason: `Gmail refused the search (HTTP ${list.status}).`, messages: [] };
  const ids = (await list.json().catch(() => ({}))).messages || [];
  const messages = (
    await Promise.all(
      ids.map(async ({ id }) => {
        const res = await fetch(
          `https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject&metadataHeaders=Date`,
          auth
        );
        if (!res.ok) return null;
        const m = await res.json().catch(() => null);
        if (!m) return null;
        const h = Object.fromEntries((m.payload?.headers || []).map((x) => [x.name.toLowerCase(), x.value]));
        return {
          id: m.id,
          from: h.from || "",
          to: h.to || "",
          subject: h.subject || "(no subject)",
          date: h.date ? new Date(h.date).toISOString() : null,
          snippet: m.snippet || "",
        };
      })
    )
  ).filter(Boolean);
  return { available: true, address: sender.email, messages };
}

/** One attachment's bytes, by filename. Null when there is no such file. */
export async function attachmentData(outreach, messageId, filename) {
  if (!isGmailConfigured(outreach)) return null;
  const sender = outreachSender(outreach);
  const token = await getGoogleAccessToken(READ_SCOPES, sender.email);
  const auth = { headers: { Authorization: `Bearer ${token}` } };
  const res = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${messageId}?format=full`, auth);
  if (!res.ok) return null;
  const part = attachmentParts((await res.json()).payload).find((p) => p.filename === filename);
  if (!part) return null;
  const r = await fetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages/${messageId}/attachments/${part.body.attachmentId}`,
    auth
  );
  if (!r.ok) return null;
  const a = await r.json();
  return {
    filename: part.filename,
    contentType: part.mimeType,
    data: Buffer.from(String(a.data || "").replace(/-/g, "+").replace(/_/g, "/"), "base64"),
  };
}

// Which addresses have permanently bounced.
//
// A hard bounce is the only reliable proof that an address does not exist, and
// without reading them the engine cannot tell "nobody replied yet" from "nobody
// ever received it". Nine of the first sends bounced and every one of them sat
// in the queue afterwards as a live prospect waiting on a reply.
//
// Read out of the delivery-status report rather than by searching Gmail for the
// address inside the bounce text: Final-Recipient is a header defined by RFC
// 3464 and names the failed address exactly, whereas Gmail's search tokenises
// addresses in ways that quietly miss.
const dsnDecode = (data) =>
  Buffer.from(String(data || "").replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf-8");

// A bounce is multipart: a human-readable part, the machine-readable
// delivery-status part, and usually the original message. The one we need is
// nested, so flatten the lot rather than guess at the tree shape.
function flattenParts(payload) {
  const out = [];
  const walk = (part) => {
    if (!part) return;
    if (part.body?.data) out.push(dsnDecode(part.body.data));
    for (const child of part.parts || []) walk(child);
  };
  walk(payload);
  return out.join("\n");
}

/**
 * Inbound mail matching a Gmail query, with bodies.
 *
 * repliedSince() answers "did THIS address write back", which is the wrong
 * question for the interview franchise and quietly lost us a yes. Of the first
 * three replies, one came from a different mailbox at the same company after a
 * shared inbox forwarded it internally, and one came from the subject's PR
 * agency on a different domain entirely. Both are invisible to a from: check
 * and both were real.
 *
 * So: sweep by subject, read the body, and let the caller work out who it
 * belongs to.
 */
export async function inboundMatching(outreach, query, max = 25) {
  if (!isGmailConfigured(outreach)) return [];
  const sender = outreachSender(outreach);

  let token;
  try {
    token = await getGoogleAccessToken(READ_SCOPES, sender.email);
  } catch {
    return []; // readonly not delegated
  }
  const auth = { headers: { Authorization: `Bearer ${token}` } };

  const listRes = await fetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=${max}&q=${encodeURIComponent(query)}`,
    auth
  );
  if (!listRes.ok) return [];
  const { messages = [] } = await listRes.json();

  const decode = (d) => Buffer.from(String(d || "").replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
  const textOf = (part) => {
    if (!part) return "";
    if (part.mimeType === "text/plain" && part.body?.data) return decode(part.body.data);
    for (const p of part.parts || []) {
      const t = textOf(p);
      if (t) return t;
    }
    return "";
  };

  const out = [];
  for (const m of messages) {
    const res = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${m.id}?format=full`, auth);
    if (!res.ok) continue;
    const md = await res.json();
    const h = Object.fromEntries((md.payload?.headers || []).map((x) => [x.name.toLowerCase(), x.value]));
    out.push({
      id: md.id,
      threadId: md.threadId,
      from: h.from || "",
      fromEmail: (h.from || "").replace(/.*<|>.*/g, "").trim().toLowerCase(),
      subject: h.subject || "",
      messageId: h["message-id"] || "",
      date: h.date ? new Date(h.date) : null,
      body: textOf(md.payload),
    });
  }
  return out;
}

export async function bouncedSince(outreach, sinceDate, max = 40) {
  const empty = { available: false, addresses: new Map() };
  if (!isGmailConfigured(outreach)) return empty;
  const sender = outreachSender(outreach);
  const after = new Date((sinceDate ? new Date(sinceDate).getTime() : Date.now()) - 86400000)
    .toISOString()
    .slice(0, 10)
    .replace(/-/g, "/");

  let token;
  try {
    token = await getGoogleAccessToken(READ_SCOPES, sender.email);
  } catch {
    return empty; // readonly not delegated
  }
  const auth = { headers: { Authorization: `Bearer ${token}` } };

  const q = `from:(mailer-daemon OR postmaster) after:${after}`;
  const listRes = await fetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=${max}&q=${encodeURIComponent(q)}`,
    auth
  );
  if (!listRes.ok) return empty;
  const list = await listRes.json().catch(() => ({}));

  const addresses = new Map();
  for (const { id } of list.messages || []) {
    const res = await fetch(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=full`,
      auth
    );
    if (!res.ok) continue;
    const msg = await res.json().catch(() => null);
    if (!msg?.payload) continue;

    const text = flattenParts(msg.payload);
    let found = 0;
    for (const m of text.matchAll(/final-recipient:\s*rfc822;\s*([^\s<>]+)/gi)) {
      // Status and Diagnostic-Code belong to the recipient block they follow, so
      // read them from the text after this match rather than from the message.
      const block = text.slice(m.index, m.index + 600);
      const status = block.match(/status:\s*(\d)\.\d+\.\d+/i);
      // 4.x.x is a deferral, not a refusal: the mail may still be delivered, and
      // treating it as dead would retire a perfectly good address.
      if (status && status[1] !== "5") continue;
      const diagnostic = block.match(/diagnostic-code:\s*[^;]*;\s*([^\n]+)/i);
      addresses.set(m[1].toLowerCase().replace(/^<|>$/g, ""), (diagnostic?.[1] || "address not found").trim().slice(0, 300));
      found += 1;
    }

    // Some senders emit no delivery-status part at all. Google still names the
    // casualty in a header, so fall back to it rather than lose the bounce.
    if (!found) {
      const header = (msg.payload.headers || []).find((h) => h.name?.toLowerCase() === "x-failed-recipients");
      for (const addr of String(header?.value || "").split(",")) {
        const clean = addr.trim().toLowerCase();
        if (clean) addresses.set(clean, "address not found");
      }
    }
  }
  return { available: true, addresses };
}

/**
 * The image attachments on one message, largest first.
 *
 * The interview franchise asks every subject for "a high-res headshot you are
 * happy for us to use" and promises "we publish a full profile with your
 * photo". They send one. Nothing read it, so the promise was broken on every
 * instalment and the headshotUrl column stayed null.
 *
 * Signature furniture is the whole difficulty. A reply from anyone with a
 * corporate footer carries two or three inline images that are logos and
 * address bars, and they arrive as attachments exactly like the portrait does.
 * Two cheap filters separate them: Outlook names inline signature parts
 * imageNNN.ext, and a usable headshot is far larger than a logo. Brenda
 * Sunley's reply carried a 42KB imageNNN banner, a 162KB imageNNN square and
 * the 8.9MB portrait we actually wanted.
 */
export async function imageAttachments(outreach, messageId, { minBytes = 200000, maxBytes = 12000000 } = {}) {
  if (!isGmailConfigured(outreach)) return [];
  const sender = outreachSender(outreach);
  if (!sender) return [];

  let token;
  try {
    token = await getGoogleAccessToken(READ_SCOPES, sender.email);
  } catch {
    return [];
  }

  const res = await fetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages/${messageId}?format=full`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!res.ok) return [];
  const msg = await res.json();

  const parts = [];
  (function walk(p) {
    if (!p) return;
    if (p.filename && p.mimeType && p.mimeType.startsWith("image/")) parts.push(p);
    for (const child of p.parts || []) walk(child);
  })(msg.payload);

  const wanted = parts
    .filter((p) => p.body?.attachmentId)
    .filter((p) => (p.body.size || 0) >= minBytes)
    // The sweep runs inside a 60 second function, so an enormous original is
    // skipped rather than allowed to time the whole tick out. Anything this
    // big is a print file and wants handling by a person anyway.
    .filter((p) => (p.body.size || 0) <= maxBytes)
    // Inline signature images, which are never the headshot.
    .filter((p) => !/^image[0-9]+[.]/i.test(p.filename))
    .sort((a, b) => (b.body.size || 0) - (a.body.size || 0));

  const out = [];
  for (const p of wanted) {
    const r = await fetch(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages/${messageId}/attachments/${p.body.attachmentId}`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (!r.ok) continue;
    const a = await r.json();
    if (!a.data) continue;
    out.push({
      filename: p.filename,
      contentType: p.mimeType,
      data: Buffer.from(String(a.data).replace(/-/g, "+").replace(/_/g, "/"), "base64"),
    });
  }
  return out;
}
