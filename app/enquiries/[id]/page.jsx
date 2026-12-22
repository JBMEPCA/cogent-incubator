import Link from "next/link";
import { notFound } from "next/navigation";
import FleetNav from "@/app/components/FleetNav";
import SubTabs, { FLEET_COMMERCIAL_TABS } from "@/app/components/SubTabs";
import { AutoSelect } from "@/app/components/EnquiryForms";
import ConfirmSubmit from "@/app/components/ConfirmSubmit";
import { prisma } from "@/lib/prisma";
import { listSites } from "@/lib/site";
import { shortTitle } from "@/lib/black-book-labels";
import {
  addEnquiryNote,
  deleteEnquiry,
  dismissEnquiry,
  restoreEnquiry,
  sendEnquiryToPipeline,
  setEnquiryStatus,
  updateEnquiry,
} from "@/lib/enquiry-actions";
import { ASSIGNEES, ENQUIRY_SOURCES, ENQUIRY_STAGES, TO_LEAD_STAGE, enquirySource, enquiryStage, ukTime } from "@/lib/enquiries";

export const dynamic = "force-dynamic";
export const metadata = { title: "Enquiry" };

const KIND_ICON = { note: "✎", stage: "→", assignee: "👤", created: "✉", lead: "★", dismissed: "✕", restored: "↺", edited: "•" };

export default async function EnquiryPage({ params }) {
  const { id } = await params;
  const [e, sites] = await Promise.all([
    prisma.advertisingEnquiry.findUnique({
      where: { id },
      include: { site: { select: { id: true, name: true, slug: true } }, events: { orderBy: { createdAt: "desc" } } },
    }),
    listSites(),
  ]);
  if (!e) notFound();

  const st = enquiryStage(e.stage);
  const t = shortTitle(e.site.name);
  const people = [...new Set([...ASSIGNEES, ...(e.assignee ? [e.assignee] : [])])];
  const canSend = !e.leadId && TO_LEAD_STAGE[e.stage];
  const status = setEnquiryStatus.bind(null, e.id);

  return (
    <main className="fleet-wrap">
      <header className="fleet-head">
        <div>
          <span className="micro">
            <Link href="/enquiries" style={{ color: "inherit" }}>
              ← Enquiries
            </Link>
          </span>
          <h1>{e.company || e.contactName || e.email || "Enquiry"}</h1>
        </div>
        <div className="fleet-head-right">
          <FleetNav />
        </div>
      </header>
      <SubTabs items={FLEET_COMMERCIAL_TABS} active="/enquiries" />

      <div className="enq-detail" style={{ maxWidth: 1360, margin: "0 auto" }}>
        <div>
          <section className="panel panel-glow stagger" style={{ marginBottom: 20 }}>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center", marginBottom: 14 }}>
              <span className="adv-pill" title={e.site.name}>
                {t.emoji} {e.site.name}
              </span>
              <span className="chip" style={{ color: st.color, background: st.bg }}>
                {st.label}
              </span>
              <span className="chip chip-general">{enquirySource(e.source).label}</span>
              <span className="micro" style={{ color: "var(--muted)" }}>
                Received {ukTime(e.receivedAt)}
                {e.mailbox ? ` in ${e.mailbox}` : e.createdBy ? ` · logged by ${e.createdBy}` : ""}
              </span>
              {e.dismissedAt && <span className="chip chip-monetise">Not an enquiry</span>}
            </div>

            <form action={status} className="enq-status">
              <label className="field">
                <span className="micro">Assigned to</span>
                <AutoSelect
                  name="assignee"
                  value={e.assignee || ""}
                  label="Assigned to"
                  className=""
                  options={[{ value: "", label: "Unassigned" }, ...people.map((a) => ({ value: a, label: a }))]}
                />
              </label>
              <label className="field">
                <span className="micro">Stage</span>
                <AutoSelect
                  name="stage"
                  value={e.stage}
                  label="Stage"
                  className=""
                  options={ENQUIRY_STAGES.map((s) => ({ value: s.value, label: s.label }))}
                />
              </label>
            </form>

            {e.summary && (
              <blockquote className="enq-summary">
                {e.subject && <strong>{e.subject}</strong>}
                <p>{e.summary}</p>
              </blockquote>
            )}

            <div className="bb-actions" style={{ marginTop: 14 }}>
              {e.leadId ? (
                <Link className="btn" href={`/s/${e.site.slug}/crm/${e.leadId}`}>
                  Open the lead in {t.label}&apos;s Pipeline
                </Link>
              ) : canSend ? (
                <form action={sendEnquiryToPipeline.bind(null, e.id)}>
                  <button type="submit" className="btn">
                    Send to {t.label}&apos;s Pipeline
                  </button>
                </form>
              ) : (
                <span className="micro" style={{ color: "var(--muted)" }}>
                  It can go to the Pipeline once it is In discussion, Proposal sent or Won.
                </span>
              )}
              {e.dismissedAt ? (
                <form action={restoreEnquiry.bind(null, e.id)}>
                  <button type="submit" className="btn-ghost">
                    Put back on the list
                  </button>
                </form>
              ) : (
                <ConfirmSubmit
                  action={dismissEnquiry.bind(null, e.id)}
                  question="Hide this as not an advertising enquiry? It stays in the log, and the inbox check won't add it again."
                  label="Not an enquiry"
                />
              )}
              <ConfirmSubmit
                action={deleteEnquiry.bind(null, e.id, true)}
                question="Delete this enquiry and its log for good? It can't be undone, and the inbox check won't add it again."
                label="Delete"
                style={{ color: "var(--neon-red)" }}
              />
            </div>
          </section>

          <section className="panel stagger">
            <h2 style={{ margin: "0 0 12px", fontSize: 16 }}>Log</h2>
            <form action={addEnquiryNote.bind(null, e.id)} className="enq-note-form">
              <textarea name="note" rows={3} required placeholder="Called back, sent the media pack, they want March…" />
              <button type="submit" className="btn">
                Add note
              </button>
            </form>
            <ol className="enq-log">
              {e.events.map((ev) => (
                <li key={ev.id} className={`enq-log-item enq-log-${ev.kind}`}>
                  <span className="enq-log-icon" aria-hidden="true">
                    {KIND_ICON[ev.kind] || "•"}
                  </span>
                  <div>
                    <div className="micro" style={{ color: "var(--muted)" }}>
                      {ev.author || "—"} · {ukTime(ev.createdAt)}
                    </div>
                    <div style={{ whiteSpace: "pre-wrap" }}>{ev.text}</div>
                  </div>
                </li>
              ))}
            </ol>
          </section>
        </div>

        <aside className="panel stagger">
          <h2 style={{ margin: "0 0 12px", fontSize: 16 }}>Details</h2>
          {/* Keyed on the last change so React's post-action form reset lands
              on the saved values, not the ones first rendered. */}
          <form key={e.updatedAt.toISOString()} action={updateEnquiry.bind(null, e.id)} className="enq-edit">
            <label className="field">
              <span className="micro">Title</span>
              <select name="siteId" defaultValue={e.siteId}>
                {sites.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="micro">Came in by</span>
              <select name="source" defaultValue={e.source}>
                {ENQUIRY_SOURCES.map((s) => (
                  <option key={s.value} value={s.value}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="micro">Company</span>
              <input name="company" defaultValue={e.company || ""} />
            </label>
            <label className="field">
              <span className="micro">Contact name</span>
              <input name="contactName" defaultValue={e.contactName || ""} />
            </label>
            <label className="field">
              <span className="micro">Email</span>
              <input name="email" type="email" defaultValue={e.email || ""} />
            </label>
            <label className="field">
              <span className="micro">Phone</span>
              <input name="phone" defaultValue={e.phone || ""} />
            </label>
            <label className="field">
              <span className="micro">What about</span>
              <input name="subject" defaultValue={e.subject || ""} />
            </label>
            <button type="submit" className="btn-ghost">
              Save details
            </button>
          </form>
        </aside>
      </div>
    </main>
  );
}
