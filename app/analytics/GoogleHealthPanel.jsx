import Link from "next/link";

// Which titles Google is indexing (lib/google-health.js), worst first.
const TIERS = {
  recovery: { label: "Recovery", colour: "var(--neon-red)", order: 0 },
  watch: { label: "Watch", colour: "var(--neon-amber)", order: 1 },
  healthy: { label: "Healthy", colour: "var(--neon-green)", order: 2 },
};
const int = (n) => (n == null ? "-" : Math.round(n).toLocaleString());

export default function GoogleHealthPanel({ health, names }) {
  if (!health?.sites) return null;
  const rows = Object.entries(health.sites)
    .map(([slug, s]) => ({ slug, ...s, share: s.sample ? s.indexed / s.sample : 0 }))
    .sort((a, b) => TIERS[a.tier].order - TIERS[b.tier].order || a.share - b.share);
  const checked = new Date(health.at).toLocaleString("en-GB", { timeZone: "Europe/London", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  return (
    <section className="panel" style={{ marginBottom: 24 }}>
      <h2 style={{ margin: "0 0 4px", fontSize: 18 }}>Is Google indexing us?</h2>
      <p className="micro" style={{ margin: "0 0 12px" }}>
        Recent posts Google has indexed, checked {checked}. Titles in recovery get no automatic trend pieces, fewer
        rewrites and researched guides until Google picks them up again.
      </p>
      <div style={{ overflowX: "auto" }}>
        <table className="adv-table">
          <thead>
            <tr><th>Title</th><th>Status</th><th className="num">Indexed</th><th className="num">Impressions, 7 days</th><th className="num">7 days before</th></tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.slug}>
                <td><Link href={`/s/${r.slug}`}>{names[r.slug] || r.slug}</Link></td>
                <td style={{ color: TIERS[r.tier].colour, fontWeight: 600 }}>{TIERS[r.tier].label}</td>
                <td className="num">{r.indexed} of {r.sample}</td>
                <td className="num">{int(r.week)}</td>
                <td className="num">{int(r.weekBefore)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
