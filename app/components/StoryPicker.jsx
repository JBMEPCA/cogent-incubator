"use client";

import { useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";

// The tick boxes on /newsletters. Every change saves itself, one request at a
// time and always the latest state, so quick ticking cannot land out of order.

const never = () => () => {};

export default function StoryPicker({
  slug, kind, date, slots, heading, closes, stories, saved, pinned, editable, olderHref,
}) {
  const byId = new Map(stories.map((s) => [s.id, s]));
  const [picks, setPicks] = useState(() => saved.filter((id) => byId.has(id)));
  const [lost] = useState(() => saved.filter((id) => !byId.has(id)).length);
  const [status, setStatus] = useState("idle");
  const [error, setError] = useState(null);
  const [find, setFind] = useState("");
  // False until the page is interactive. A box clicked before then would show a
  // tick that nothing had heard, and so never saved.
  const ready = useSyncExternalStore(never, () => true, () => false);
  const usable = editable && ready;
  const server = useRef(saved);
  const wanted = useRef(null);
  const busy = useRef(false);

  async function flush() {
    if (busy.current) return;
    busy.current = true;
    setStatus("saving");
    setError(null);
    try {
      while (wanted.current) {
        const ids = wanted.current;
        const res = await fetch("/api/newsletters/picks", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ slug, kind, date, ids, was: server.current }),
          // Finishes even if they click straight on to another title.
          keepalive: true,
        });
        const out = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(out.error || `Not saved (error ${res.status}).`);
        server.current = ids;
        if (wanted.current === ids) wanted.current = null;
      }
      setStatus("saved");
    } catch (e) {
      setStatus("error");
      setError(e.message === "Failed to fetch" ? "Not saved: no connection." : e.message);
    } finally {
      busy.current = false;
    }
  }

  function change(next) {
    setPicks(next);
    wanted.current = next;
    flush();
  }

  const full = picks.length >= slots;
  const toggle = (id) => {
    if (picks.includes(id)) change(picks.filter((x) => x !== id));
    else if (!full) change([...picks, id]);
  };
  const needle = find.trim().toLowerCase();
  const shown = needle ? stories.filter((s) => `${s.title} ${s.category}`.toLowerCase().includes(needle)) : stories;

  return (
    <>
      <section className="lists-card">
        <h2>{heading}</h2>
        {lost > 0 && (
          <p className="np-warn">
            {lost === 1 ? "1 story ticked earlier is" : `${lost} stories ticked earlier are`} no longer available, so
            {lost === 1 ? " its slot is" : " those slots are"} open again.
          </p>
        )}
        {pinned && !picks.length && (
          <p className="np-warn">A running order is already pinned for the next issue. Ticking stories here replaces it.</p>
        )}
        {/* Every slot is drawn from the start, so ticking never shifts the grid. */}
        <ol className="np-list" style={{ "--rows": Math.ceil(slots / 2) }}>
          {Array.from({ length: slots }, (_, i) => {
            const id = picks[i];
            if (!id) return <li key={`open-${i}`} className="is-auto"><span className="np-list-title">Picked automatically</span></li>;
            const title = byId.get(id)?.title ?? `Article ${id}`;
            return (
              <li key={id}>
                <span className="np-list-title" title={title}>{title}</span>
                {i === 0 ? (
                  <span className="np-lead">Lead and subject line</span>
                ) : (
                  usable && (
                    <button type="button" className="np-link" onClick={() => change([id, ...picks.filter((x) => x !== id)])}>
                      Make lead
                    </button>
                  )
                )}
              </li>
            );
          })}
        </ol>
        <p className="lists-note np-foot">
          The first story you tick leads the issue. Slots left open are filled when it sends.{" "}
          {editable ? `Closes ${closes}.` : "This account is read-only."}
        </p>
      </section>

      <div className="np-tools">
        <input type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find an article" aria-label="Find an article" />
        <span className={`np-filled${full ? " is-full" : ""}`}>{picks.length} of {slots} chosen</span>
        <span className="np-status" role="status">
          {status === "saving" ? "Saving…" : status === "saved" ? "Saved" : ""}
        </span>
        {error && (
          <p className="np-error" role="alert">
            {error}{" "}
            <button type="button" className="np-link" onClick={flush}>Try again</button>{" "}
            <button type="button" className="np-link" onClick={() => window.location.reload()}>Reload</button>
          </p>
        )}
      </div>

      <div className="np-grid">
        {shown.map((s) => {
          const at = picks.indexOf(s.id);
          const on = at >= 0;
          return (
            <article key={s.id} className={`np-card${on ? " is-on" : ""}${!on && full ? " is-off" : ""}`}>
              <label>
                <span className="np-pic">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={s.image} alt="" loading="lazy" />
                  {on && <span className="np-num">{at === 0 ? "Lead" : at + 1}</span>}
                </span>
                <span className="np-text">
                  <input type="checkbox" checked={on} disabled={!usable || (!on && full)} onChange={() => toggle(s.id)} />
                  <span>{s.title}</span>
                </span>
              </label>
              <span className="np-meta">
                {s.category} · {s.date} ·{" "}
                <a href={s.link} target="_blank" rel="noreferrer noopener">Read ↗</a>
              </span>
            </article>
          );
        })}
      </div>
      {!shown.length && <p className="lists-note">No article matches.</p>}
      {olderHref && (
        <p className="np-older">
          <Link href={olderHref} scroll={false} className="np-link">Show older articles</Link>
        </p>
      )}
    </>
  );
}
