import { prisma } from "./prisma";

// The fleet-wide switches for things that run on their own, gathered in one
// place for App settings → Automations.
//
// Each one was already a GlobalSetting read by its own module, with its own
// default, and none had a screen: changing one meant a database edit. This file
// owns the list and how each value reads; the modules that act on them keep
// their own readers (trending.autoCommissionOn, press-intake.linkAskMode,
// social-overlay.overlaysOn), which read the same keys with the same defaults.
//
// Two are new: pauses for the eNewsletters and the subscriber drip. Those were
// Vercel variables only (NEWSLETTER_ENABLED, DRIP_ENABLED), which take a
// redeploy to change. The variable still works as before; the pause sits on
// top, so either one stops the send.

export const AUTOMATIONS = [
  {
    key: "pause_newsletters",
    label: "eNewsletters",
    detail: "The Monday briefing and the Thursday weekly, on every title.",
    options: [
      { value: "off", label: "Sending" },
      { value: "on", label: "Paused" },
    ],
    fallback: "off",
    env: "NEWSLETTER_ENABLED",
  },
  {
    key: "pause_drip",
    label: "Subscriber drip",
    detail: "The weekly top-up of new subscribers into each title's Mailchimp list.",
    options: [
      { value: "off", label: "Running" },
      { value: "on", label: "Paused" },
    ],
    fallback: "off",
    env: "DRIP_ENABLED",
  },
  {
    key: "contract_leads",
    label: "Contract list",
    detail: "The lists of contracts to bid for, rebuilt from official notices: FM Weekly every Tuesday, Smart SME every Wednesday, Stadium every Thursday, MEPCA every Friday (no email). The email goes only to readers who asked for the list.",
    options: [
      { value: "send", label: "Publish and email" },
      { value: "publish", label: "Publish only" },
      { value: "off", label: "Off" },
    ],
    fallback: "off",
  },
  {
    key: "inspection_watch",
    label: "Inspection Watch",
    detail: "Nursery Daily's monthly count of what Ofsted inspectors praise and mark down, rebuilt on the first Monday of each month from the latest nursery report cards. Readers get the full edition by email link.",
    options: [
      { value: "publish", label: "Publish" },
      { value: "off", label: "Off" },
    ],
    fallback: "off",
  },
  {
    key: "dental_inspection_watch",
    label: "Dental Inspection Watch",
    detail: "Dental Business News's monthly count of what CQC inspectors praise and pull dental practices up on, rebuilt on the first Monday of each month from the latest CQC dental reports. Readers get the full edition by email link.",
    options: [
      { value: "publish", label: "Publish" },
      { value: "off", label: "Off" },
    ],
    fallback: "off",
  },
  {
    key: "fleet_prices",
    label: "Fleet prices",
    detail: "The Fleet Magazine's What fleets are really paying list, refreshed on the first Monday of each month from newly signed public vehicle contracts. Every deal is proven against Find a Tender before it shows; if the list looks wrong, last month's stays up.",
    options: [
      { value: "publish", label: "Publish" },
      { value: "off", label: "Off" },
    ],
    fallback: "off",
  },
  {
    key: "barber_prices",
    label: "Haircut Price Tracker",
    detail: "Barbering Business's list of what UK barbershops charge, reread on the first Thursday of each month from each shop's own website. A changed price goes up only when two separate readings agree and its words are on the page; if the list looks wrong, last month's stays up.",
    options: [
      { value: "publish", label: "Publish" },
      { value: "off", label: "Off" },
    ],
    fallback: "off",
  },
  {
    key: "airport_league",
    label: "Airport league table",
    detail: "Airport Business Magazine's monthly UK Airport League Table: every UK airport ranked on passengers, flights, freight and punctuality from the CAA's own files, rebuilt when the CAA publishes a new month (about seven weeks after it ends). Readers get the full table by email link.",
    options: [
      { value: "publish", label: "Publish" },
      { value: "off", label: "Off" },
    ],
    fallback: "off",
  },
  {
    key: "farm_grants",
    label: "Farm grants tracker",
    detail: "Smart Farming News's weekly Farm Grants Tracker: every farm grant and scheme taking applications across the UK, with its official closing date and link, each checked on its own government page every Monday morning. Readers get the full list by email link.",
    options: [
      { value: "publish", label: "Publish" },
      { value: "off", label: "Off" },
    ],
    fallback: "off",
  },
  {
    key: "green_fees",
    label: "Green Fee Tracker",
    detail: "Golf Resort Magazine's monthly list of what UK golf courses charge a visitor for a round, reread on the first Wednesday of each month from each course's own website. A price goes up only when two separate readings agree and its quote is on the page. Readers get the full list by email link.",
    options: [
      { value: "publish", label: "Publish" },
      { value: "off", label: "Off" },
    ],
    fallback: "publish",
  },
  {
    key: "gym_fees",
    label: "Gym Membership Fee Tracker",
    detail: "Gym Business News's list of what UK gyms charge a month, reread on the first Tuesday of each month from each gym's own website. A changed price goes up only when its exact words are on the page; if the list looks wrong, last month's stays up.",
    options: [
      { value: "publish", label: "Publish" },
      { value: "off", label: "Off" },
    ],
    fallback: "publish",
  },
  {
    key: "retail_pay",
    label: "Shop Floor Pay Tracker",
    detail: "Retail Business Magazine's list of what big retailers pay store staff an hour, checked on the second Tuesday of each month: every source reread, and one search per retailer for a new rise. The legal minimum comes from GOV.UK. If the list looks wrong, last month's stays up.",
    options: [
      { value: "publish", label: "Publish" },
      { value: "off", label: "Off" },
    ],
    fallback: "publish",
  },
  {
    key: "village_tracker",
    label: "Retirement Village Tracker",
    detail: "Senior Lifestyle Business's list of UK retirement villages and extra care schemes planned, being built or newly open, checked on the second Wednesday of each month, with new schemes added. If the list looks wrong, last month's stays up.",
    options: [
      { value: "publish", label: "Publish" },
      { value: "off", label: "Off" },
    ],
    fallback: "publish",
  },
  {
    key: "dc_pipeline",
    label: "UK Data Centre Pipeline",
    detail: "Data Centre Today's list of UK data centre projects, checked on the last Monday of each month against planning records, operators and the trade press. If the list looks wrong, last month's stays up.",
    options: [
      { value: "publish", label: "Publish" },
      { value: "off", label: "Off" },
    ],
    fallback: "publish",
  },
  {
    key: "trending_autocommission",
    label: "Trending auto-commission",
    detail: "Commissions an article from a strong trending match on its own, at most three a title a day.",
    options: [
      { value: "on", label: "On" },
      { value: "off", label: "Off" },
    ],
    fallback: "off",
  },
  {
    key: "interview_overlays",
    label: "Interview social pictures",
    detail: "The branded picture made for each published interview's social posts. A title can still opt out in its own settings.",
    options: [
      { value: "on", label: "On" },
      { value: "off", label: "Off" },
    ],
    fallback: "off",
  },
  {
    key: "press_link_ask",
    label: "Press desk replies",
    detail: "What happens when a press release goes live: email the sender the link, leave it in press@ Drafts, or nothing.",
    options: [
      { value: "send", label: "Send" },
      { value: "draft", label: "Draft only" },
      { value: "off", label: "Off" },
    ],
    fallback: "draft",
  },
];

const BY_KEY = new Map(AUTOMATIONS.map((a) => [a.key, a]));

/** A stored value normalised to one of the automation's options. */
function normalise(a, raw) {
  const v = String(raw || "").trim().toLowerCase();
  return a.options.some((o) => o.value === v) ? v : a.fallback;
}

/** Every automation with its current value, for the settings page. */
export async function readAutomations() {
  const rows = await prisma.globalSetting.findMany({ where: { key: { in: AUTOMATIONS.map((a) => a.key) } } });
  const stored = new Map(rows.map((r) => [r.key, r.value]));
  return AUTOMATIONS.map((a) => ({
    ...a,
    value: normalise(a, stored.get(a.key)),
    // The Vercel variable can still stop it regardless of the switch here.
    envOff: a.env ? process.env[a.env] === "false" : false,
  }));
}

export function automationSpec(key) {
  return BY_KEY.get(key) || null;
}

/** One automation's current value. An unreadable database gives the default. */
export async function automationValue(key) {
  const a = BY_KEY.get(key);
  const row = await prisma.globalSetting.findUnique({ where: { key } }).catch(() => null);
  return normalise(a, row?.value);
}

/**
 * Whether a pause switch is on. Fails OPEN: a database that can't be read
 * leaves sending to the Vercel variable, exactly as before this switch
 * existed, rather than silently cancelling a week's issues.
 */
export async function isPaused(key) {
  try {
    const row = await prisma.globalSetting.findUnique({ where: { key } });
    return String(row?.value || "").trim().toLowerCase() === "on";
  } catch {
    return false;
  }
}
