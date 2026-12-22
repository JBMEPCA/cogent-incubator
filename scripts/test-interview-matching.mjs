/**
 * Asserts that an interview reply is matched to the right InterviewTarget row.
 *
 * The case that started it: on 14 Dec 2026 "Re: Seven questions for AbFabFit
 * Club" was matched to the Fit Club row, because the old test was a substring
 * one, and Jaine Alderson's answers were drafted as an article about Puneet
 * Walia. No network and no database.
 *
 * Run: node --import ./scripts/_register.mjs scripts/test-interview-matching.mjs
 */
import { matchTarget } from "../lib/interviews.js";

let failed = 0;
const check = (name, got, want) => {
  const ok = got === want;
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
  if (!ok) console.log(`      got  ${got}\n      want ${want}`);
};
const row = (id, company, extra = {}) => ({ id, company, email: `${id}@example.com`, companyDomain: null, ...extra });
const msg = (subject, fromEmail = "someone@elsewhere.test") => ({ subject, fromEmail });
const id = (r) => r?.id ?? null;

const fitClub = row("fitclub", "Fit Club", { email: "northwood@fitclubgyms.com", companyDomain: "fitclubgyms.com" });
const abFab = row("abfab", "AbFabFit Club", { email: "info@abfabfitclub.co.uk", companyDomain: "abfabfitclub.co.uk" });

check("AbFabFit reply, both rows open", id(matchTarget(msg("Re: Seven questions for AbFabFit Club", "info@abfabfitclub.co.uk"), [fitClub, abFab])), "abfab");
check("AbFabFit reply, Fit Club listed first and AbFabFit already closed", id(matchTarget(msg("Re: Seven questions for AbFabFit Club", "info@abfabfitclub.co.uk"), [fitClub])), null);
check("Fit Club's own reply", id(matchTarget(msg("RE: Seven questions for Fit Club"), [abFab, fitClub])), "fitclub");
check("longest name wins when both are whole words", id(matchTarget(msg("Re: Seven questions for Fit Club Northwood"), [fitClub, row("fcn", "Fit Club Northwood")])), "fcn");
check("punctuation in the name", id(matchTarget(msg("Re: Seven questions for Albi & Us"), [row("albi", "Albi & Us")])), "albi");
check("apostrophe in the name", id(matchTarget(msg("Re: Seven questions for Meadow Lane Children’s Nursery"), [row("ml", "Meadow Lane Children's Nursery")])), "ml");
check("case and spacing", id(matchTarget(msg("re:  seven questions for  TONIC housing"), [row("tonic", "Tonic Housing")])), "tonic");
check("no subject match falls back to the address", id(matchTarget(msg("Answers attached", "info@abfabfitclub.co.uk"), [fitClub, abFab])), "abfab");
check("then to the domain", id(matchTarget(msg("Answers attached", "jaine@abfabfitclub.co.uk"), [fitClub, abFab])), "abfab");
check("nothing matches", id(matchTarget(msg("Re: Seven questions for Somebody Else", "x@nowhere.test"), [fitClub, abFab])), null);

console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
