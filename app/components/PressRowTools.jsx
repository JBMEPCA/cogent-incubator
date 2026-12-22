"use client";

import { useActionState, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { rescuePressRelease, reassignPressRelease, editPressPiece } from "@/lib/press-actions";

// The per-row tools on the Press Releases page that need a person's words:
// Rescue (with a one-line reason), Reassign (to another title), and Edit (our
// own parts of a middle-ground piece). Push, for held rows, stays in PressPush.
//
// Rescue and Reassign answer at once and do the work afterwards, like Push, so
// they poll the page until the row changes. See PressPush for why.

const POLL_MS = 8000;
const GIVE_UP_AFTER = 30;

function useWatch(state) {
  const [ticks, setTicks] = useState(0);
  const router = useRouter();
  const watching = state?.working && ticks < GIVE_UP_AFTER;
  useEffect(() => {
    if (!watching) return;
    const t = setTimeout(() => {
      setTicks((n) => n + 1);
      router.refresh();
    }, POLL_MS);
    return () => clearTimeout(t);
  }, [watching, ticks, router]);
  return ticks;
}

function Message({ state }) {
  if (!state) return null;
  return (
    <div className="micro" style={{ color: state.ok ? "var(--neon-cyan)" : "var(--neon-amber)", maxWidth: 360, marginTop: 4 }}>
      {state.message}
    </div>
  );
}

const field = {
  width: "100%",
  background: "var(--panel-2, rgba(255,255,255,.04))",
  color: "inherit",
  border: "1px solid var(--line)",
  borderRadius: 8,
  padding: "6px 8px",
  font: "inherit",
  fontSize: 13,
};

export function RescueForm({ id, subject, stale }) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState(rescuePressRelease.bind(null, id), null);
  useWatch(state);
  if (!open && !state) {
    return (
      <button type="button" className="btn" onClick={() => setOpen(true)} style={{ whiteSpace: "nowrap" }}>
        Rescue
      </button>
    );
  }
  return (
    <form
      action={action}
      onSubmit={(e) => {
        if (stale && !window.confirm(`This came in more than three days ago. Publish it now?\n\n${subject}`)) e.preventDefault();
      }}
      style={{ display: "flex", flexDirection: "column", gap: 6, minWidth: 240 }}
    >
      <input name="note" required minLength={4} maxLength={200} placeholder="Why it should run, in a line" style={field} autoFocus />
      <div style={{ display: "flex", gap: 6 }}>
        <button type="submit" className="btn" disabled={pending || state?.working}>
          {pending || state?.working ? "Writing it up…" : "Rescue and publish"}
        </button>
        {!state?.working && (
          <button type="button" className="btn-ghost" onClick={() => setOpen(false)}>
            Cancel
          </button>
        )}
      </div>
      <Message state={state} />
    </form>
  );
}

export function ReassignForm({ id, current, titles }) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState(reassignPressRelease.bind(null, id), null);
  useWatch(state);
  if (!open && !state) {
    return (
      <button type="button" className="btn-ghost micro" onClick={() => setOpen(true)} style={{ whiteSpace: "nowrap" }}>
        Move to another title
      </button>
    );
  }
  return (
    <form action={action} style={{ display: "flex", flexDirection: "column", gap: 6, minWidth: 220 }}>
      <select name="to" required defaultValue="" style={field}>
        <option value="" disabled>
          Move to…
        </option>
        {titles
          .filter((t) => t.slug !== current)
          .map((t) => (
            <option key={t.slug} value={t.slug}>
              {t.name}
            </option>
          ))}
      </select>
      <div style={{ display: "flex", gap: 6 }}>
        <button type="submit" className="btn" disabled={pending || state?.working}>
          {pending || state?.working ? "Moving…" : "Move and run it"}
        </button>
        {!state?.working && (
          <button type="button" className="btn-ghost" onClick={() => setOpen(false)}>
            Cancel
          </button>
        )}
      </div>
      <Message state={state} />
    </form>
  );
}

export function EditPiece({ piece }) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState(editPressPiece.bind(null, piece.id), null);
  const router = useRouter();
  useEffect(() => {
    if (state?.ok) router.refresh();
  }, [state, router]);
  if (!open) {
    return (
      <button type="button" className="btn-ghost micro" onClick={() => setOpen(true)} style={{ whiteSpace: "nowrap" }}>
        Edit our parts
      </button>
    );
  }
  const label = (text, el) => (
    <label className="micro" style={{ display: "flex", flexDirection: "column", gap: 3, color: "var(--muted)" }}>
      {text}
      {el}
    </label>
  );
  return (
    <form action={action} style={{ display: "flex", flexDirection: "column", gap: 8, minWidth: 360, maxWidth: 520, textAlign: "left" }}>
      {label("Label", (
        <select name="prLabel" defaultValue={piece.prLabel || "press_release"} style={field}>
          <option value="press_release">Press release</option>
          <option value="industry_news">Industry news</option>
        </select>
      ))}
      {label("Headline", <input name="title" defaultValue={piece.title} maxLength={120} style={field} />)}
      {label("Standfirst", <textarea name="standfirst" defaultValue={piece.standfirst || ""} rows={3} maxLength={500} style={field} />)}
      {label("Why it matters", <textarea name="whyItMatters" defaultValue={piece.whyItMatters || ""} rows={6} maxLength={1200} style={field} />)}
      {label("Meta description", <textarea name="metaDesc" defaultValue={piece.metaDesc || ""} rows={2} maxLength={170} style={field} />)}
      <p className="micro" style={{ color: "var(--muted)", margin: 0 }}>
        The release itself is the sender&rsquo;s text and is not edited here.
        {piece.live ? " Saving updates the live post." : ""}
      </p>
      <div style={{ display: "flex", gap: 6 }}>
        <button type="submit" className="btn" disabled={pending}>
          {pending ? "Saving…" : "Save"}
        </button>
        <button type="button" className="btn-ghost" onClick={() => setOpen(false)}>
          Close
        </button>
      </div>
      <Message state={state} />
    </form>
  );
}
