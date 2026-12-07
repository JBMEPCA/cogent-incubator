// Run the daily Google health check by hand and print the tiers.
import "./_env.mjs";
const { refreshGoogleHealth } = await import("../lib/google-health.js");
const r = await refreshGoogleHealth();
console.table(Object.entries(r.sites).map(([slug, s]) => ({ slug, ...s })));
console.log("errors", r.errors);
process.exit(0);
