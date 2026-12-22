"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useFleet } from "./FleetContext";

// Sub-navigation for sections that own more than one page: Advertisers lives
// under CRM, SEO under Analytics. Keeps the top nav to five items without
// rewriting the pages themselves.
//
// The tab tables below stay written as bare segments ("/crm", "/seo") and this
// component prefixes the active title. That is deliberate: it means the ten
// pages importing CRM_TABS and ANALYTICS_TABS did not have to change at all
// when every route moved under /s/[slug].

export default function SubTabs({ items, active }) {
  const { slug } = useFleet();
  const pathname = usePathname() || "";
  const base = slug ? `/s/${slug}` : "";

  // `active` is still passed as a bare segment by the pages, so compare on the
  // segment rather than the resolved href.
  const current = active ?? (base && pathname.startsWith(base) ? pathname.slice(base.length) || "/" : pathname);

  return (
    // Styling moved to .subtabs in globals.css so the phone rules can turn
    // this from a wrapping block into a single scrolling line.
    <div className="subtabs">
      {items.map((t) =>
        t.external ? (
          <a key={t.href} href={t.href} target="_blank" rel="noopener noreferrer" className="nav-link">
            {t.label}
            <span aria-hidden="true"> ↗</span>
          </a>
        ) : (
        <Link
          key={t.href}
          // fleet: a fleet-wide page reached from inside a title (Enquiries on
          // the CRM tabs), so the title prefix is left off.
          href={t.fleet ? t.href : `${base}${t.href}`}
          className="nav-link"
          style={
            t.href === current
              ? {
                  color: "var(--neon-cyan)",
                  background: "rgba(91, 141, 239,0.08)",
                  textShadow: "0 0 14px rgba(91, 141, 239,0.7)",
                }
              : undefined
          }
        >
          {t.label}
        </Link>
        )
      )}
    </div>
  );
}

// The groupings here and the sections in nav-sections.js are one design: a
// section's `also` list is exactly the other hrefs in its tab set.

export const CRM_TABS = [
  { href: "/crm", label: "Pipeline" },
  { href: "/advertisers", label: "Advertisers" },
  // One list for the whole fleet, so this opens the fleet page.
  { href: "/enquiries", label: "Enquiries", fleet: true },
];

// Measurement only. The things you send and the replies to them moved out to
// Distribution.
export const ANALYTICS_TABS = [
  { href: "/analytics", label: "Performance" },
  { href: "/seo", label: "SEO" },
];

export const DISTRIBUTION_TABS = [
  { href: "/mail", label: "Inbox" },
  { href: "/newsletter", label: "Newsletter" },
  { href: "/linkedin", label: "LinkedIn" },
  { href: "/outreach", label: "Backlinks" },
];

export const CONTENT_TABS = [
  { href: "/content", label: "Articles" },
  { href: "/content?tab=schedule", label: "Schedule" },
  { href: "/content?tab=pr", label: "PR Sources" },
  { href: "/interviews", label: "Interviews" },
];

// Fleet-level sets, one per FleetNav group. No title in the URL there, so
// SubTabs leaves them unprefixed.
export const FLEET_ENGINE_TABS = [
  { href: "/engine-hub", label: "The team" },
  { href: "/costs", label: "Costs" },
];

export const FLEET_ANALYTICS_TABS = [
  { href: "/analytics", label: "Performance" },
  { href: "/trending", label: "Trending" },
  { href: "/lists", label: "eNewsletter lists" },
];

export const FLEET_EDITORIAL_TABS = [
  { href: "/interviews", label: "Interviews" },
  { href: "/press", label: "PR" },
  { href: "/newsletters", label: "eNewsletters" },
  { href: "/needs-image", label: "Needs an image" },
];

// Media packs and other team documents live in a shared Google Drive folder,
// not in the app, so Files opens in a new tab.
export const FILES_URL = "https://drive.google.com/drive/folders/1mgveqN4PRsWVqYDcU6dd1H63GZSST6vM";

export const FLEET_COMMERCIAL_TABS = [
  { href: "/advertisers", label: "Advertisers" },
  { href: "/enquiries", label: "Enquiries" },
  { href: "/campaigns", label: "Campaigns" },
  { href: "/campaigns/availability", label: "Availability" },
  { href: FILES_URL, label: "Files", external: true },
];

// App settings (the cog at the end of the fleet bar).
export const APP_SETTINGS_TABS = [
  { href: "/settings", label: "Accounts" },
  { href: "/settings/automations", label: "Automations" },
  { href: "/settings/connections", label: "Connections" },
];
