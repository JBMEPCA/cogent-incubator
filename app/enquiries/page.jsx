import Link from "next/link";
import FleetNav from "@/app/components/FleetNav";
import SubTabs, { FLEET_COMMERCIAL_TABS } from "@/app/components/SubTabs";
import { EnquiryNewForm, AutoSelect, CheckInboxesButton } from "@/app/components/EnquiryForms";
import { prisma } from "@/lib/prisma";
import { listSites } from "@/lib/site";
import { shortTitle } from "@/lib/black-book-labels";
import { deleteEnquiry, setEnquiryStatus } from "@/lib/enquiry-actions";
import ConfirmSubmit from "@/app/components/ConfirmSubmit";
import {
  ASSIGNEES,
  ENQUIRY_SOURCES,
  ENQUIRY_STAGES,
  OPEN_ENQUIRY_STAGES,
  enquirySource,
  enquiryStage,
  isStage,
  ukTime,
} from "@/lib/enquiries";

export const dynamic = "force-dynamic";
export const metadata = { title: "Enquiries" };

const UNASSIGNED = "none";
// Server-rendered per request (force-dynamic), so "now" is fixed for the render.
const daysAgo = (n) => new Date(Date.now() - n * 864e5);

const SHOW = [
  { value: "", label: "Open" },
  { value: "all", label: "All stages" },
  { value: "closed", label: "Won and lost" },
  { value: "dismissed", label: "Not enquiries" },
];

export default async function EnquiriesPage({ searchParams }) {
  const sp = await searchParams;
  const sites = await listSites();
  const title = sites.find((s) => s.slug === sp.title) || null;
  const stage = isStage(sp.stage) ? sp.stage : "";
  // Assignee filter: a name, "none" for unassigned, or everyone. A name no
  // longer in ASSIGNEES still filters, so old rows stay findable.
  const who = sp.who === UNASSIGNED ? UNASSIGNED : (sp.who || "").toString();
  const show = SHOW.some((s) => s.value === sp.show) ? sp.show : "";

  const where = { dismissedAt: show === "dismissed" ? { not: null } : null };
  if (title) where.siteId = title.id;
  if (stage) where.stage = stage;
  else if (show === "") where.stage = { in: OPEN_ENQUIRY_STAGES };
  else if (show === "closed") where.stage = { in: ["won", "lost"] };
  if (who === UNASSIGNED) where.assignee = null;
  else if (who) where.assignee = who;

  const weekAgo = daysAgo(7);
  const live = { dismissedAt: null };
  const [rows, open, unassigned, thisWeek, won, assigneesInUse, titleCounts] = await Promise.all([
    prisma.advertisingEnquiry.findMany({
      where,
      orderBy: { receivedAt: "desc" },
      take: 300,
      include: {
        site: { select: { name: true, slug: true } },
        events: { orderBy: { createdAt: "desc" }, take: 1 },
      },
    }),
    prisma.advertisingEnquiry.count({ where: { ...live, stage: { in: OPEN_ENQUIRY_STAGES } } }),
    prisma.advertisingEnquiry.count({ where: { ...live, stage: { in: OPEN_ENQUIRY_STAGES }, assignee: null } }),
    prisma.advertisingEnquiry.count({ where: { ...live, receivedAt: { gte: weekAgo } } }),
    prisma.advertisingEnquiry.count({ where: { ...live, stage: "won" } }),
    prisma.advertisingEnquiry.findMany({ where: { assignee: { not: null } }, distinct: ["assignee"], select: { assignee: true } }),
    prisma.advertisingEnquiry.groupBy({ by: ["siteId"], where: { ...live, stage: { in: OPEN_ENQUIRY_STAGES } }, _count: true }),
  ]);
  const openBySite = new Map(titleCounts.map((r) => [r.siteId, r._count]));
  const people = [...new Set([...ASSIGNEES, ...assigneesInUse.map((r) => r.assignee)])];

  const qs = (over) => {
    const p = new URLSearchParams();
    const merged = { title: title?.slug, stage, who, show, ...over };
    for (const [k, v] of Object.entries(merged)) if (v) p.set(k, v);
    const s = p.toString();
    return s ? `?${s}` : "";
  };

  const assigneeOptions = [{ value: "", label: "Unassigned" }, ...people.map((a) => ({ value: a, label: a }))];
  const stageOptions = ENQUIRY_STAGES.map((s) => ({ value: s.value, label: s.label }));

  return (
    <main className="fleet-wrap">
      <header className="fleet-head">
        <div>
          <span className="micro">Cogent Incubator</span>
          <h1>Enquiries</h1>
        </div>
        <div className="fleet-head-right">
          <FleetNav />
        </div>
      </header>
      <SubTabs items={FLEET_COMMERCIAL_TABS} active="/enquiries" />

      <div style={{ maxWidth: 1360, margin: "0 auto" }}>
        <section className="panel panel-glow stagger" style={{ marginBottom: 24 }}>
          <div style={{ display: "flex", gap: 28, alignItems: "flex-start", flexWrap: "wrap" }}>
            <div style={{ flex: 1, minWidth: 280 }}>
              <h2 style={{ margin: "0 0 6px", fontSize: 18 }}>People asking to advertise</h2>
              <p style={{ color: "var(--muted)", fontSize: 14, margin: "0 0 12px", maxWidth: 660 }}>
                One list for every title. Advertising enquiries in the titles&apos; inboxes arrive here by themselves
                every hour, unassigned and marked New; phone calls and anything else go in by hand below. Changing the
                stage or who has it is written to the enquiry&apos;s log. Once it is a real conversation, send it to
                that title&apos;s Pipeline.
              </p>
              <CheckInboxesButton />
            </div>
            <div style={{ display: "flex", gap: 24, flexWrap: "wrap" }}>
              {[
                { label: "Open", value: open },
                { label: "Unassigned", value: unassigned, alert: unassigned > 0, href: `/enquiries?who=${UNASSIGNED}` },
                { label: "Last 7 days", value: thisWeek },
                { label: "Won", value: won, href: "/enquiries?stage=won" },
              ].map((s) => {
                const body = (
                  <>
                    <div className="stat-value" style={{ fontSize: 24, color: s.alert ? "var(--neon-amber)" : undefined }}>
                      {s.value}
                    </div>
                    <div className="stat-label">{s.label}</div>
                  </>
                );
                return s.href ? (
                  <Link key={s.label} href={s.href} style={{ color: "inherit", textDecoration: "none" }}>
                    {body}
                  </Link>
                ) : (
                  <div key={s.label}>{body}</div>
                );
              })}
            </div>
          </div>
        </section>

        <details className="panel stagger adv-panel" style={{ marginBottom: 24 }}>
          <summary>
            <h2>Log an enquiry by hand</h2>
          </summary>
          <EnquiryNewForm sites={sites} sources={ENQUIRY_SOURCES} assignees={ASSIGNEES} />
        </details>

        <nav className="adv-tabs stagger" aria-label="Titles">
          {[{ slug: "", label: "All titles", emoji: "🌍", n: open }, ...sites.map((s) => ({ slug: s.slug, ...shortTitle(s.name), name: s.name, n: openBySite.get(s.id) || 0 }))].map((t) => (
            <Link
              key={t.slug || "all"}
              href={`/enquiries${qs({ title: t.slug })}`}
              className={`adv-tab${(title?.slug || "") === t.slug ? " is-active" : ""}`}
              title={t.name ? `${t.name}: ${t.n} open` : `${t.n} open`}
              aria-current={(title?.slug || "") === t.slug ? "page" : undefined}
            >
              <span aria-hidden="true">{t.emoji}</span> {t.label}
              <span className="adv-tab-n">{t.n}</span>
            </Link>
          ))}
        </nav>

        <section className="panel stagger">
          <form method="get" className="adv-filters">
            {title && <input type="hidden" name="title" value={title.slug} />}
            <select name="who" defaultValue={who} aria-label="Assigned to">
              <option value="">Everyone</option>
              <option value={UNASSIGNED}>Unassigned</option>
              {people.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
            <select name="stage" defaultValue={stage} aria-label="Stage">
              <option value="">Any stage</option>
              {ENQUIRY_STAGES.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
            <select name="show" defaultValue={show} aria-label="Show">
              {SHOW.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
            <button type="submit" className="btn">
              Filter
            </button>
            {(stage || who || show) && (
              <Link className="btn-ghost" href={`/enquiries${title ? `?title=${title.slug}` : ""}`}>
                Clear
              </Link>
            )}
          </form>

          <p className="micro" style={{ color: "var(--muted)", margin: "12px 0 6px" }}>
            {rows.length} enquir{rows.length === 1 ? "y" : "ies"}
            {stage ? ` · ${enquiryStage(stage).label}` : show ? ` · ${SHOW.find((s) => s.value === show).label}` : " · open"}
            {who === UNASSIGNED ? " · unassigned" : who ? ` · ${who}` : ""}
            {rows.length === 300 ? " · newest 300 shown" : ""}
          </p>

          {rows.length === 0 ? (
            <p style={{ color: "var(--muted)", fontSize: 14 }}>
              {open === 0 && !show && !stage && !who && !title
                ? "No open enquiries. New ones from the inboxes appear here within the hour."
                : "Nothing matches that filter."}
            </p>
          ) : (
            <div className="enq-list">
              <div className="enq-row enq-head micro" aria-hidden="true">
                <span>Received</span>
                <span>Title</span>
                <span>Who</span>
                <span>About</span>
                <span>Assigned to</span>
                <span>Stage</span>
                <span>Latest</span>
                <span />
              </div>
              {rows.map((e) => {
                const t = shortTitle(e.site.name);
                const st = enquiryStage(e.stage);
                const last = e.events[0];
                return (
                  <div key={e.id} className="enq-row">
                    <span className="micro enq-when">{ukTime(e.receivedAt)}</span>
                    <span className="adv-pill" title={e.site.name}>
                      {t.emoji} {t.label}
                    </span>
                    <span className="enq-who">
                      <Link href={`/enquiries/${e.id}`} className="enq-name">
                        {e.company || e.contactName || e.email || "Unnamed"}
                      </Link>
                      <span className="micro">
                        {[e.company && e.contactName, e.email].filter(Boolean).join(" · ")}
                      </span>
                    </span>
                    <span className="enq-about">
                      <span>{e.subject || "—"}</span>
                      <span className="micro">
                        {enquirySource(e.source).label}
                        {e.leadId ? " · in Pipeline" : ""}
                      </span>
                    </span>
                    <form action={setEnquiryStatus.bind(null, e.id)} className="enq-controls">
                      <AutoSelect name="assignee" value={e.assignee || ""} options={assigneeOptions} label="Assigned to" />
                    </form>
                    <form action={setEnquiryStatus.bind(null, e.id)} className="enq-controls">
                      <span className="enq-dot" style={{ background: st.color }} aria-hidden="true" />
                      <AutoSelect name="stage" value={e.stage} options={stageOptions} label="Stage" />
                    </form>
                    <span className="micro enq-latest" title={last ? `${last.author || ""} · ${ukTime(last.createdAt)}` : ""}>
                      {last ? (
                        <>
                          {last.text.length > 70 ? `${last.text.slice(0, 70)}…` : last.text}
                          <br />
                          <span style={{ opacity: 0.7 }}>
                            {last.author} · {ukTime(last.createdAt)}
                          </span>
                        </>
                      ) : (
                        "—"
                      )}
                    </span>
                    <ConfirmSubmit
                      action={deleteEnquiry.bind(null, e.id, false)}
                      question={`Delete "${e.company || e.contactName || e.email || "this enquiry"}" for good? It can't be undone, and the inbox check won't add it again.`}
                      label="✕"
                      className="btn-ghost enq-delete"
                    />
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
