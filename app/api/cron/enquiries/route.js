import { captureEnquiries } from "@/lib/enquiry-capture";
import { cronGuard } from "@/lib/cron";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Advertising enquiries from every title's inbox into /enquiries. Fleet-wide
// in one pass rather than forEachSite, because the hub holds a forwarded copy
// of every title's mail and the two copies have to be compared to file one.
// Cheap: one Gmail search per title, and only the few matches are read.
// ?backfill=1 reads every mailbox's whole history instead of the last three
// days: run once by hand (22 Dec 2026), far too long for the 60s limit on
// Vercel, so from a local server.
export async function GET(request) {
  const denied = cronGuard(request);
  if (denied) return denied;
  const backfill = new URL(request.url).searchParams.get("backfill") === "1";
  try {
    return Response.json(await captureEnquiries({ backfill }));
  } catch (e) {
    return Response.json({ error: e.message }, { status: 500 });
  }
}
