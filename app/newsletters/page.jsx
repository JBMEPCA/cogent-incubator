import Link from "next/link";
import FleetNav from "../components/FleetNav";
import SubTabs, { FLEET_EDITORIAL_TABS } from "@/app/components/SubTabs";
import StoryPicker from "../components/StoryPicker";
import { listSites, siteCredentials } from "@/lib/site";
import { fetchCandidates } from "@/lib/newsletter";
import { BRIEFING_TITLES } from "@/lib/briefing-template";
import { canRunMonday, getPicks, hasPin, NEWSLETTERS, pickCounts, upcomingSend } from "@/lib/newsletter-picks";
import { canEdit } from "@/lib/permissions";

export const dynamic = "force-dynamic";

// Choose the stories for the next Monday and Thursday eNewsletter, per title.
//
// The articles come from the same WordPress read the send itself uses, so
// anything offered here is something the email can really carry. Slots nobody
// ticks are filled at send time by the automatic choice (lib/newsletter-picks.js).

// The send looks at the newest 40. Older ones can be ticked too; it fetches
// those by id. 100 is WordPress's own page limit.
const RECENT = 40;
const OLDER = 100;

const longDate = (d) =>
  new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });

export default async function NewslettersPage({ searchParams }) {
  const q = await searchParams;
  const editable = await canEdit();
  const sites = (await listSites())
    .filter((s) => s.newsletterEnabled)
    .sort((a, b) => a.name.localeCompare(b.name));
  const site = sites.find((s) => s.slug === q.title) || sites[0];

  // Opens on whichever send is next.
  const dates = { monday: upcomingSend("monday"), thursday: upcomingSend("thursday") };
  const soonest = dates.monday < dates.thursday ? "monday" : "thursday";
  const kind = Object.hasOwn(NEWSLETTERS, q.send ?? "") ? q.send : soonest;
  const date = dates[kind];
  const { slots, sendHour, label } = NEWSLETTERS[kind];
  const older = q.older === "1";
  const noBriefing = kind === "monday" && site && !BRIEFING_TITLES[site.slug];

  let stories = [];
  let saved = [];
  let counts = {};
  let pinned = false;
  let error = null;
  if (site && !noBriefing) {
    try {
      const [{ creds }, ids, all, pin] = await Promise.all([
        siteCredentials(site.id),
        getPicks(site.id, kind, date),
        pickCounts(kind, date),
        hasPin(site.id, kind),
      ]);
      saved = ids;
      counts = all;
      pinned = pin;
      const recent = await fetchCandidates(creds.wordpress, older ? OLDER : RECENT, site);
      const missing = ids.filter((id) => !recent.some((p) => String(p.id) === id));
      const extra = missing.length ? await fetchCandidates(creds.wordpress, missing.length, site, missing) : [];
      stories = [...recent, ...extra]
        .filter((p) => kind !== "monday" || canRunMonday(p))
        .map((p) => ({
          id: String(p.id),
          title: p.title,
          link: p.link,
          category: p.category,
          image: p.imageLead,
          date: new Date(p.date).toLocaleDateString("en-GB", { day: "numeric", month: "short" }),
        }));
    } catch (e) {
      error = String(e.message).split("\n")[0];
    }
  } else if (site) {
    counts = await pickCounts(kind, date);
  }

  const href = (over) => {
    const p = { title: site?.slug, send: kind, ...over };
    return `/newsletters?${new URLSearchParams(p)}`;
  };

  return (
    <main className="fleet-wrap">
      <header className="fleet-head">
        <div>
          <span className="micro">Cogent Incubator</span>
          <h1>eNewsletters</h1>
        </div>
        <FleetNav />
      </header>
      <SubTabs items={FLEET_EDITORIAL_TABS} active="/newsletters" />

      {!site ? (
        <p className="lists-note">No title has its eNewsletter switched on.</p>
      ) : (
        <>
          <nav className="np-sends" aria-label="Which send">
            {Object.keys(NEWSLETTERS).sort((a, b) => dates[a].localeCompare(dates[b])).map((k) => (
              <Link
                key={k}
                href={href({ send: k })}
                className={`np-send${k === kind ? " is-on" : ""}`}
                aria-current={k === kind ? "page" : undefined}
              >
                <strong>{longDate(dates[k])}</strong>
                <span>{NEWSLETTERS[k].slots} stories</span>
              </Link>
            ))}
          </nav>

          <nav className="np-titles" aria-label="Title">
            {sites.map((s) => (
              <Link
                key={s.slug}
                href={href({ title: s.slug })}
                className={`np-title${s.slug === site.slug ? " is-on" : ""}`}
                aria-current={s.slug === site.slug ? "page" : undefined}
              >
                <span className="lists-dot" style={{ background: s.accentHex }} />
                {s.name}
                {s.slug !== site.slug && counts[s.id] > 0 && <span className="np-count">{counts[s.id]}</span>}
              </Link>
            ))}
          </nav>

          {noBriefing ? (
            <p className="lists-note">{site.name} does not send a Monday eNewsletter.</p>
          ) : error ? (
            <p className="lists-note" style={{ color: "var(--neon-red)" }}>
              Could not load {site.name}&#8217;s articles: {error}
            </p>
          ) : (
            <StoryPicker
              key={`${site.slug}:${kind}:${date}`}
              slug={site.slug}
              kind={kind}
              date={date}
              slots={slots}
              heading={`${site.name}, ${longDate(date)}`}
              closes={`${label} ${sendHour > 12 ? `${sendHour - 12}pm` : `${sendHour}am`}`}
              stories={stories}
              saved={saved}
              pinned={pinned}
              editable={editable}
              olderHref={older ? null : href({ older: "1" })}
            />
          )}
        </>
      )}
    </main>
  );
}
