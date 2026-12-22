"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { auth } from "./auth";
import { prisma, forSite } from "./prisma";
import { requireEditor } from "./permissions";
import { captureEnquiries, DELETED_KEY, deletedKeys, loadDeleted } from "./enquiry-capture";
import {
  ASSIGNEES,
  TO_LEAD_STAGE,
  enquiryStage,
  enquirySource,
  isSource,
  isStage,
  ukTime,
} from "./enquiries";

// The Enquiries list (/enquiries). Fleet-wide, so these take an enquiry id
// rather than a bound site. Every change of stage or assignee writes a line to
// the enquiry's log, with who did it, so the log alone says where it is up to.

const LIST = "/enquiries";
const detail = (id) => `/enquiries/${id}`;

async function who() {
  const session = await auth();
  return session?.user?.name || session?.user?.email || "Someone";
}

const text = (fd, k) => fd.get(k)?.toString().trim() || "";

/** A name from ASSIGNEES, "" for unassigned, or undefined when not a choice. */
function readAssignee(fd) {
  if (!fd.has("assignee")) return undefined;
  const v = text(fd, "assignee");
  if (v === "") return null;
  return ASSIGNEES.includes(v) ? v : undefined;
}

function refresh(id) {
  revalidatePath(LIST);
  if (id) revalidatePath(detail(id));
}

async function readDetails(fd) {
  const siteId = text(fd, "siteId");
  const site = siteId ? await prisma.site.findUnique({ where: { id: siteId }, select: { id: true } }) : null;
  return {
    site,
    data: {
      company: text(fd, "company") || null,
      contactName: text(fd, "contactName") || null,
      email: text(fd, "email").toLowerCase() || null,
      phone: text(fd, "phone") || null,
      subject: text(fd, "subject") || null,
      source: isSource(text(fd, "source")) ? text(fd, "source") : "other",
    },
  };
}

/** "Log an enquiry" form: useActionState-shaped, then off to the new row. */
export async function createEnquiry(_prev, formData) {
  await requireEditor();
  const { site, data } = await readDetails(formData);
  if (!site) return { ok: false, message: "Pick the title it came in for." };
  if (!data.company && !data.contactName && !data.email) {
    return { ok: false, message: "Give a company, a name or an email, so it can be told apart." };
  }
  const assignee = readAssignee(formData) ?? null;
  const note = text(formData, "notes");
  const author = await who();
  const row = await prisma.advertisingEnquiry.create({
    data: {
      ...data,
      siteId: site.id,
      summary: note || null,
      assignee,
      createdBy: author,
      events: {
        create: [
          { kind: "created", author, text: `Logged by hand (${enquirySource(data.source).label})` },
          ...(assignee ? [{ kind: "assignee", author, text: `Assigned to ${assignee}` }] : []),
          ...(note ? [{ kind: "note", author, text: note }] : []),
        ],
      },
    },
    select: { id: true },
  });
  refresh();
  redirect(detail(row.id));
}

/** Contact details on the enquiry page. */
export async function updateEnquiry(id, formData) {
  await requireEditor();
  const before = await prisma.advertisingEnquiry.findUnique({ where: { id }, include: { site: { select: { name: true } } } });
  if (!before) return;
  const { site, data } = await readDetails(formData);
  const changed = Object.entries(data).filter(([k, v]) => (before[k] ?? null) !== v).map(([k]) => k);
  const moved = site && site.id !== before.siteId;
  if (!changed.length && !moved) return;
  const author = await who();
  let siteName = null;
  if (moved) siteName = (await prisma.site.findUnique({ where: { id: site.id }, select: { name: true } }))?.name;
  await prisma.advertisingEnquiry.update({
    where: { id },
    data: {
      ...data,
      ...(moved ? { siteId: site.id } : {}),
      events: {
        create: [
          ...(changed.length ? [{ kind: "edited", author, text: `Edited ${changed.join(", ").replace("contactName", "name")}` }] : []),
          ...(moved ? [{ kind: "edited", author, text: `Moved from ${before.site.name} to ${siteName}` }] : []),
        ],
      },
    },
  });
  refresh(id);
}

/**
 * Stage and/or assignee, from the list's row controls or the enquiry page.
 * Only what changed is written, and each change is logged.
 */
export async function setEnquiryStatus(id, formData) {
  await requireEditor();
  const before = await prisma.advertisingEnquiry.findUnique({ where: { id }, select: { stage: true, assignee: true } });
  if (!before) return;
  const stage = isStage(text(formData, "stage")) ? text(formData, "stage") : before.stage;
  const assignee = readAssignee(formData);
  const events = [];
  const author = await who();
  if (stage !== before.stage) {
    events.push({ kind: "stage", author, text: `Stage: ${enquiryStage(before.stage).label} → ${enquiryStage(stage).label}` });
  }
  if (assignee !== undefined && assignee !== before.assignee) {
    events.push({
      kind: "assignee",
      author,
      text: assignee ? (before.assignee ? `Reassigned from ${before.assignee} to ${assignee}` : `Assigned to ${assignee}`) : `Unassigned (was ${before.assignee})`,
    });
  }
  if (!events.length) return;
  await prisma.advertisingEnquiry.update({
    where: { id },
    data: {
      stage,
      ...(assignee !== undefined ? { assignee } : {}),
      events: { create: events },
    },
  });
  refresh(id);
}

export async function addEnquiryNote(id, formData) {
  await requireEditor();
  const note = text(formData, "note");
  if (!note) return;
  await prisma.enquiryEvent.create({ data: { enquiryId: id, kind: "note", author: await who(), text: note.slice(0, 5000) } });
  await prisma.advertisingEnquiry.update({ where: { id }, data: { updatedAt: new Date() } });
  refresh(id);
}

/** "Not an enquiry": hidden from the list, kept so the inbox scan skips it. */
export async function dismissEnquiry(id) {
  await requireEditor();
  await prisma.advertisingEnquiry.update({
    where: { id },
    data: { dismissedAt: new Date(), events: { create: { kind: "dismissed", author: await who(), text: "Marked not an enquiry" } } },
  });
  refresh(id);
}

export async function restoreEnquiry(id) {
  await requireEditor();
  await prisma.advertisingEnquiry.update({
    where: { id },
    data: { dismissedAt: null, events: { create: { kind: "restored", author: await who(), text: "Put back on the list" } } },
  });
  refresh(id);
}

/**
 * Delete for good: the enquiry and its log. One found in an inbox is also
 * remembered by its email and thread (DELETED_KEY), so neither the hourly
 * check nor a backfill brings it back. `back` sends the enquiry page back to
 * the list, since its page no longer exists.
 */
export async function deleteEnquiry(id, back = false) {
  await requireEditor();
  const e = await prisma.advertisingEnquiry.findUnique({ where: { id } });
  if (e) {
    const keys = deletedKeys(e);
    if (keys.length) {
      const all = [...new Set([...(await loadDeleted()), ...keys])];
      const value = JSON.stringify(all);
      await prisma.globalSetting.upsert({ where: { key: DELETED_KEY }, create: { key: DELETED_KEY, value }, update: { value } });
    }
    await prisma.advertisingEnquiry.delete({ where: { id } });
  }
  revalidatePath(LIST);
  if (back) redirect(LIST);
}

/**
 * A qualified or won enquiry becomes a Lead on its title's Pipeline, once.
 * The lead carries the contact and a note pointing back here; the enquiry
 * keeps the lead's id and stays on the list with its log.
 */
export async function sendEnquiryToPipeline(id) {
  await requireEditor();
  const e = await prisma.advertisingEnquiry.findUnique({ where: { id }, include: { site: { select: { id: true, slug: true, name: true } } } });
  if (!e || e.leadId) return;
  const leadStage = TO_LEAD_STAGE[e.stage];
  if (!leadStage) return;
  const author = await who();
  const lead = await forSite(e.site.id).lead.create({
    data: {
      company: e.company || e.contactName || e.email || "Enquiry",
      contactName: e.contactName,
      email: e.email,
      phone: e.phone,
      stage: leadStage,
      lastContacted: new Date(),
      notes: [
        `From an advertising enquiry received ${ukTime(e.receivedAt)} (${enquirySource(e.source).label}${e.assignee ? `, ${e.assignee}` : ""}).`,
        e.subject ? `Subject: ${e.subject}` : "",
        `Log: /enquiries/${e.id}`,
      ]
        .filter(Boolean)
        .join("\n"),
    },
    select: { id: true },
  });
  await prisma.advertisingEnquiry.update({
    where: { id },
    data: { leadId: lead.id, events: { create: { kind: "lead", author, text: `Sent to the ${e.site.name} Pipeline as a lead` } } },
  });
  refresh(id);
  revalidatePath(`/s/${e.site.slug}/crm`);
}

/** "Check inboxes now": the hourly capture, run on demand. */
export async function checkInboxesNow() {
  await requireEditor();
  try {
    const r = await captureEnquiries();
    refresh();
    const n = r.created.length;
    return {
      ok: true,
      message:
        `${n ? `${n} new enquir${n === 1 ? "y" : "ies"} added` : "No new enquiries"} from ${r.checked} inbox${r.checked === 1 ? "" : "es"}.` +
        (r.unavailable.length ? ` Couldn't read: ${r.unavailable.join(", ")}.` : ""),
    };
  } catch (err) {
    return { ok: false, message: `The check failed: ${err.message}` };
  }
}
