import { cronGuard } from "@/lib/cron";
import { refreshGoogleHealth } from "@/lib/google-health";
import { runRecoveryGuides } from "@/lib/recovery";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Once a day from vercel.json: sort the titles by whether Google is indexing
// them, then research a guide for each one in recovery that is due. Here rather
// than on the Cloudflare ladder because the research outlasts its ~100s limit.
export async function GET(request) {
  const denied = cronGuard(request);
  if (denied) return denied;
  try {
    const health = await refreshGoogleHealth();
    return Response.json({ ...health, guides: await runRecoveryGuides() });
  } catch (e) {
    return Response.json({ error: e.message }, { status: 500 });
  }
}
