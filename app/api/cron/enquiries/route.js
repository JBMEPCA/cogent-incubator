import { captureEnquiries } from "@/lib/enquiry-capture";
import { cronGuard } from "@/lib/cron";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Advertising enquiries from every title's inbox into /enquiries. Fleet-wide
// in one pass rather than forEachSite, because the hub holds a forwarded copy
// of every title's mail and the two copies have to be compared to file one.
// Cheap: one Gmail search per title, and only the few matches are read.
export async function GET(request) {
  const denied = cronGuard(request);
  if (denied) return denied;
  try {
    return Response.json(await captureEnquiries());
  } catch (e) {
    return Response.json({ error: e.message }, { status: 500 });
  }
}
