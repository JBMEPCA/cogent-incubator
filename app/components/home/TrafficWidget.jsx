import { Widget, WidgetNote } from "./Widget";
import TrafficCard from "./TrafficCard";
import { fleetTraffic, fleetTrafficPulse } from "@/lib/fleet-traffic";

// Visitors across the fleet, counted first-party by Cogent Pulse, with the
// card's own period switch. Every period arrives with the page, so switching
// never goes back to the server.
//
// Pulse rather than GA4 since 7 December 2026. The consent banner holds GA4 to
// about a third of arrivals, so this card read 2.2k while the analytics page
// read 15k for the same fleet over the same month, and showed a 43% fall on a
// month when the first-party count was flat and search was at a record. GA4
// stays as the fallback for a fleet where Pulse is not counting yet.
export default async function TrafficWidget() {
  let data = null;
  try {
    data = await fleetTrafficPulse();
  } catch {
    data = null;
  }
  if (!data?.periods || !data.connected) {
    try {
      data = await fleetTraffic();
    } catch {
      data = null;
    }
  }

  if (!data?.periods || !data.connected) {
    return (
      <Widget span={8} className="dw-traffic" title="Fleet traffic" href="/analytics" linkLabel="Open analytics">
        <WidgetNote>No visitor figures yet. Cogent Pulse counts these, so a title appears once its plugin is installed.</WidgetNote>
      </Widget>
    );
  }
  return <TrafficCard data={data} />;
}
