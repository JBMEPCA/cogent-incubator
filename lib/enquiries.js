// Inbound advertising enquiries: the fixed lists the page, the actions and the
// inbox capture share. See AdvertisingEnquiry in prisma/schema.prisma.

// Who can pick an enquiry up. The one place to edit when the team changes:
// stored on the row as the name itself, so removing someone here leaves their
// old enquiries showing their name, and the page still lists them.
//
// "Hames" is as JB wrote it on 22 Dec 2026. It may be a typo for James; left
// as written until JB says.
export const ASSIGNEES = ["Lucas", "Tom", "JB", "Hames", "Dec"];

// Same colour scheme as the Pipeline's stages (lib/crm.js), so "won" looks
// the same in both places.
export const ENQUIRY_STAGES = [
  { value: "new", label: "New", color: "#b0bdd8", bg: "rgba(100,116,139,0.16)" },
  { value: "contacted", label: "Contacted", color: "#67e8f9", bg: "rgba(8,145,178,0.16)" },
  { value: "in_discussion", label: "In discussion", color: "#c4b5fd", bg: "rgba(139,92,246,0.14)" },
  { value: "proposal_sent", label: "Proposal sent", color: "#fcd34d", bg: "rgba(217,119,6,0.14)" },
  { value: "won", label: "Won", color: "#6ee7b7", bg: "rgba(5,150,105,0.16)" },
  { value: "lost", label: "Lost", color: "#fda4af", bg: "rgba(190,18,60,0.16)" },
];

export const OPEN_ENQUIRY_STAGES = ["new", "contacted", "in_discussion", "proposal_sent"];

// Far enough along to be worth a Pipeline lead, and the lead stage each
// becomes there. "New" and "contacted" have not been qualified yet; "lost"
// has nothing to sell.
export const TO_LEAD_STAGE = { in_discussion: "in_talks", proposal_sent: "offer_sent", won: "won" };

export const ENQUIRY_SOURCES = [
  { value: "email", label: "Email" },
  { value: "phone", label: "Phone" },
  { value: "web_form", label: "Web form" },
  { value: "linkedin", label: "LinkedIn" },
  { value: "other", label: "Other" },
];

export const enquiryStage = (v) => ENQUIRY_STAGES.find((s) => s.value === v) || ENQUIRY_STAGES[0];
export const enquirySource = (v) => ENQUIRY_SOURCES.find((s) => s.value === v) || ENQUIRY_SOURCES[4];
export const isStage = (v) => ENQUIRY_STAGES.some((s) => s.value === v);
export const isSource = (v) => ENQUIRY_SOURCES.some((s) => s.value === v);

/** Day and time in UK local: "22 Dec 2026, 14:05". */
export function ukTime(d) {
  if (!d) return "—";
  return new Date(d).toLocaleString("en-GB", {
    timeZone: "Europe/London",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}
