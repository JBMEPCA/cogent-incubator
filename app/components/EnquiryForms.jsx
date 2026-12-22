"use client";

import { useActionState } from "react";
import { createEnquiry, checkInboxesNow } from "@/lib/enquiry-actions";
import { shortTitle } from "@/lib/black-book-labels";

// The client half of /enquiries: forms that report back, and selects that
// save themselves. The actions live in lib/enquiry-actions.js.

/** "Log an enquiry" by hand. Goes to the new enquiry's page on success. */
export function EnquiryNewForm({ sites, sources, assignees }) {
  const [state, action, pending] = useActionState(createEnquiry, null);
  return (
    <form action={action} className="bb-form">
      <label className="field">
        <span className="micro">Title</span>
        <select name="siteId" required defaultValue="">
          <option value="" disabled>
            Which magazine?
          </option>
          {sites.map((s) => (
            <option key={s.id} value={s.id}>
              {shortTitle(s.name).emoji} {s.name}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span className="micro">Came in by</span>
        <select name="source" defaultValue="phone">
          {sources.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span className="micro">Company</span>
        <input name="company" placeholder="Company name" />
      </label>
      <label className="field">
        <span className="micro">Contact name</span>
        <input name="contactName" placeholder="Who got in touch" />
      </label>
      <label className="field">
        <span className="micro">Email</span>
        <input name="email" type="email" placeholder="name@company.co.uk" />
      </label>
      <label className="field">
        <span className="micro">Phone</span>
        <input name="phone" placeholder="Optional" />
      </label>
      <label className="field">
        <span className="micro">What about</span>
        <input name="subject" placeholder="e.g. Banner on the homepage in March" />
      </label>
      <label className="field">
        <span className="micro">Assign to</span>
        <select name="assignee" defaultValue="">
          <option value="">Unassigned</option>
          {assignees.map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </select>
      </label>
      <label className="field field-wide">
        <span className="micro">First note</span>
        <textarea name="notes" rows={3} placeholder="What they asked, budget, timing" />
      </label>
      <div className="bb-actions field-wide">
        <button type="submit" className="btn" disabled={pending}>
          {pending ? "Saving…" : "Log enquiry"}
        </button>
        {state?.message && (
          <span className="micro" style={{ color: state.ok ? "var(--neon-green)" : "var(--neon-amber)" }}>
            {state.message}
          </span>
        )}
      </div>
    </form>
  );
}

/**
 * A select that saves as soon as it changes: the stage and assignee controls
 * on each row. The action gets the whole form, so a row's two selects share
 * one form and the unchanged one is simply written back as it was.
 */
export function AutoSelect({ name, value, options, label, className = "enq-select" }) {
  // Keyed on the saved value. React resets a form once its action finishes,
  // back to the defaultValue it first rendered with, so without the key the
  // select showed the OLD choice after saving, and the row's next change
  // would have written that old choice back (unassigning someone).
  return (
    <select
      key={value}
      name={name}
      defaultValue={value}
      aria-label={label}
      className={className}
      onChange={(e) => e.currentTarget.form?.requestSubmit()}
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

/** "Check inboxes now": the hourly capture, on demand. */
export function CheckInboxesButton() {
  const [state, action, pending] = useActionState(checkInboxesNow, null);
  return (
    <form action={action} style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
      <button type="submit" className="btn-ghost" disabled={pending}>
        {pending ? "Checking…" : "Check inboxes now"}
      </button>
      {state?.message && (
        <span className="micro" style={{ color: state.ok ? "var(--muted)" : "var(--neon-amber)" }}>
          {state.message}
        </span>
      )}
    </form>
  );
}
