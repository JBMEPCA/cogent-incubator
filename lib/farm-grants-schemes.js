// The schemes the Farm Grants Tracker (lib/farm-grants.js) knows, and how each
// is proved. To add one, write an entry here: it goes out with the next list.

const GOV = "https://www.gov.uk/";
const WAL = "https://www.gov.wales/";
const RPS = "https://www.ruralpayments.org/topics/all-schemes/";
const NI = "https://www.daera-ni.gov.uk/";
const PUBS = `${GOV}government/publications/`;

const ALL_YEAR = "Open all year";
const NO_DATE = "No closing date published";
const LAND = "Land and environment";
const KIT = "Equipment and buildings";
const WOOD = "Woodland";
const ANIMALS = "Animal health";

/**
 * `url` is the page that proves it; `link` is where readers go if another page
 * is better. `open` must be on the page, or `closes` must give a date still
 * ahead. In `opens`, `closes` and `value` the first group is what we show.
 * `yearly` marks a guide reissued every January: {y} is the year, and the newest
 * edition that is not closed is used.
 * `about` and `note` are our words, checked by hand against the page on
 * 21 December 2026; a note with `noteIf` shows only while the page
 * (or `noteUrl`) still says so.
 */
export const SCHEMES = [
  // ---- England ----
  {
    id: "en-water-3", nation: "England", kind: KIT, name: "Water Management grant, round 3",
    url: `${PUBS}water-management-grant-round-3`,
    opens: /Applications opened ?: ([^.\n]+)\./, closes: /Closing date ?: ([^\n]*20\d\d)/, value: /Grant value ?: ([^.\n]+)\./,
    about: "For equipment and works to store and move water for irrigating crops, including reservoirs and tanks.",
    note: "Competitive: not every eligible application is funded.", noteUrl: `${PUBS}water-management-grant-round-3/about-water-management-grant-round-3-who-can-apply-what-the-grant-can-pay-for-and-how-to-apply`, noteIf: /Not all eligible applications may receive funding/,
  },
  {
    id: "en-poultry", nation: "England", kind: ANIMALS, name: "Poultry biosecurity reviews",
    url: `${GOV}guidance/poultry-biosecurity-review-funding-guidance-for-poultry-keepers-and-vets`,
    closes: /Applications close on ([^.\n]+)\./, value: /You can claim (£\d+ for each review)/,
    about: "Pays for a vet to review biosecurity on sites keeping chickens, ducks, geese or turkeys.",
    note: "Up to three reviews on each site.", noteIf: /maximum of 3 reviews on each site/,
  },
  {
    id: "en-health", nation: "England", kind: ANIMALS, name: "Animal health and welfare reviews: cattle, pigs and sheep",
    url: `${GOV}guidance/farmers-how-to-apply-for-funding-to-improve-animal-health-and-welfare`,
    open: /you must apply for an Improve Animal Health and Welfare \(\s?IAHW\s?\) agreement/, when: NO_DATE,
    about: "Pays for a vet visit to test and advise on your herd or flock, with a follow-up on disease.",
    note: "Claims must be in by 19 September 2027.", noteIf: /submit your claims by 19 September 2027/,
  },
  {
    id: "en-fipl", nation: "England", kind: LAND, name: "Farming in Protected Landscapes",
    url: `${GOV}guidance/funding-for-farmers-in-protected-landscapes`,
    open: /You can apply until March 2029\. Applications will close sooner if all funding is allocated/, when: "Open until March 2029, sooner if the money runs out",
    value: /You could get (up to 100% of the costs) of a project/,
    about: "For projects in, or that benefit, a National Park, a National Landscape or the Broads.",
    note: "The full 100% is only for projects that make no commercial gain.", noteIf: /if you will not make a commercial gain/,
  },
  {
    id: "en-higher-capital", nation: "England", kind: LAND, yearly: true, name: "Higher Tier Capital Grants {y}",
    url: `${PUBS}higher-tier-capital-grants-{y}/applicants-guide-higher-tier-capital-grants-{y}`,
    opens: /open for applications all year from (\d+ \w+ 20\d\d)/, open: /Applications will stay open until the funding is allocated/, when: "Open until the money is allocated",
    about: "Three-year agreements for environmental capital works, without needing a Higher Tier agreement.",
    note: "Talk to a Natural England adviser before you apply.", noteIf: /discuss your application with a Natural England adviser before you submit/,
  },
  {
    id: "en-csht", nation: "England", kind: LAND, name: "Countryside Stewardship Higher Tier: expressions of interest",
    url: `${PUBS}express-interest-in-countryside-stewardship-higher-tier/how-to-complete-your-expression-of-interest`,
    link: `${PUBS}express-interest-in-countryside-stewardship-higher-tier`,
    open: /You can submit an expression of interest \(\s?EOI\s?\) for/, when: NO_DATE,
    about: "For agroforestry, woodland improvement, species-rich grassland, scheduled monuments, traditional orchards and wet grassland.",
    note: "An expression of interest does not guarantee an agreement.", noteIf: /does not guarantee you will get a CSHT agreement/,
  },
  {
    id: "en-protection", nation: "England", kind: KIT, yearly: true, name: "Protection and Infrastructure grants {y}",
    url: `${PUBS}protection-and-infrastructure-grants-{y}/applicants-guide-protection-and-infrastructure-grants-{y}`,
    opens: /open for applications all year from (\d+ \w+ 20\d\d)/, open: /for applications all year|to applicants all year/, when: ALL_YEAR,
    about: "For woodland access roads, and for fencing, tree guards and dam management where beavers are active.",
  },
  {
    id: "en-plans", nation: "England", kind: LAND, yearly: true, name: "Capital grants plans {y}",
    url: `${PUBS}capital-grants-plans-{y}/applicants-guide-capital-grants-plans-{y}`,
    opens: /open for applications all year from (\d+ \w+ 20\d\d)/, open: /for applications all year|to applicants all year/, when: ALL_YEAR,
    about: "Pays for the plan behind a bigger project, such as a feasibility study, agroforestry plan or moorland mapping.",
  },
  {
    id: "en-pa3", nation: "England", kind: WOOD, yearly: true, name: "Woodland management plan (PA3) {y}",
    url: `${PUBS}pa3-woodland-management-plan-{y}/applicants-guide-pa3-woodland-management-plan-{y}`,
    opens: /available to applicants all year from (\d+ \w+ 20\d\d)/, open: /for applications all year|to applicants all year/, when: ALL_YEAR,
    value: /0\.5 hectares \(\s?ha\s?\) to 50\s?ha\s?: flat rate of (£[\d,]+)/, say: (v) => `${v} for 0.5 to 50 hectares, more for larger woods`,
    about: "A one-off payment towards a 10-year plan for managing your woodland.",
  },
  {
    id: "en-ewco", nation: "England", kind: WOOD, name: "England Woodland Creation Offer",
    url: `${GOV}guidance/england-woodland-creation-offer`,
    open: /You can apply at any time of the year/, when: ALL_YEAR,
    value: /You can get (up to £[\d,]+ per hectare) to create woodland/, say: (v) => `${v}, plus extra for wider benefits`,
    about: "Towards planting new woodland.",
  },
  {
    id: "en-wcpg", nation: "England", kind: WOOD, name: "Woodland Creation Planning Grant",
    url: `${GOV}guidance/woodland-creation-planning-grant`,
    open: /You can apply all year round/, when: ALL_YEAR,
    about: "Towards the design plan you need before planting new woodland.",
  },
  {
    id: "en-wth", nation: "England", kind: WOOD, yearly: true, name: "Woodland Tree Health grants {y}",
    url: `${PUBS}woodland-tree-health-grants-{y}/applicants-guide-woodland-tree-health-grants-{y}`,
    opens: /open for applications all year from (\d+ \w+ 20\d\d)/, open: /for applications all year|to applicants all year/, when: ALL_YEAR,
    about: "For restocking after felling for disease, and removing trees and rhododendron infected with Phytophthora.",
  },
  {
    id: "en-thp", nation: "England", kind: WOOD, name: "Tree health pilot scheme",
    url: `${PUBS}tree-health-pilot-scheme/how-to-apply-for-the-tree-health-pilot-scheme-2024`,
    link: `${PUBS}tree-health-pilot-scheme`,
    open: /complete and submit an expression of interest form/, when: NO_DATE,
    about: "For ash with dieback, and larch, spruce, sweet chestnut or oak with named pests and diseases.",
    note: "Only in some regions of England.", noteUrl: `${PUBS}tree-health-pilot-scheme/tree-health-pilot-scheme-2024-who-can-apply-and-what-land-is-eligible`, noteIf: /open to people in certain regions of England/,
  },

  // ---- Scotland ----
  {
    id: "sc-ffis", nation: "Scotland", kind: KIT, name: "Future Farming Investment Scheme 2026",
    url: `${RPS}ffis/future-farming-investment-scheme/apply/`,
    opens: /application window (?:will )?open(?:s|ed)? on (\d+ \w+ \d{4})/, closes: /clos\w+ at (\d\d:\d\d on \d+ \w+ \d{4})/,
    valueUrl: `${RPS}ffis/future-farming-investment-scheme/grant-rates/`,
    value: /maximum grant available is (£[\d,]+) per Business Reference Number/, say: (v) => `up to ${v} per business`,
    about: "For farm and croft investments that cut emissions and help nature. A competition, not first come, first served.",
    note: "The online system is down from 23 December to 6 January, so you cannot apply then.",
    noteIf: /unavailable from 23 December 2026 to 6 January 2027/, noteUntil: "2027-01-06",
  },
  {
    id: "sc-beef", nation: "Scotland", kind: "Livestock payments", name: "Scottish Suckler Beef Support Scheme: 2026 claims",
    url: `${RPS}scottish-suckler-beef-support-scheme/scottish-suckler-beef-support-scheme-full-guidance/`,
    opens: /can be submitted from (\d+ \w+ \d{4}) and the closing date/, closes: /closing date for submitting 2026 claims is (\d+ \w+ \d{4})/,
    about: "An annual payment on eligible calves from suckler herds.",
  },
  {
    id: "sc-forestry", nation: "Scotland", kind: WOOD, name: "Forestry Grant Scheme",
    url: "https://www.forestry.gov.scot/how-we-make-decisions", link: `${RPS}forestry-grant-scheme/`,
    open: /You can submit applications for Forestry Grant Scheme funding throughout the year/, when: ALL_YEAR,
    about: "For creating new woodland, including agroforestry, and managing what you have.",
  },
  {
    id: "sc-aecs", nation: "Scotland", kind: LAND, name: "Agri-Environment Climate Scheme, 2027 round",
    url: `${RPS}agri-environment-climate-scheme/`,
    year: /Application dates for (2027) AECS round/, opens: /Agri-Environment applications: (\d+ \w+) to/, closes: /Agri-Environment applications: \d+ \w+ to (\d+ \w+)/,
    about: "For land management that helps wildlife, water and the climate.",
    note: "Organics applications close later, on 29 July.", noteIf: /Organics applications: 25 January to 29 July/,
  },

  // ---- Northern Ireland ----
  {
    id: "ni-small-woodland", nation: "Northern Ireland", kind: WOOD, name: "Small Woodland Grant Scheme",
    url: `${NI}articles/daera-forestry-grants`,
    closes: /Small Woodland Grant Scheme is now open for applications\.\s+Closing date\s*:\s*([^\n]*?20\d\d)/,
    valueUrl: `${NI}news/minister-muir-announces-reopening-small-woodland-grant-scheme`,
    value: /receive (£[\d,]+ per hectare) towards/, say: (v) => `${v} for planting, plus yearly payments if eligible`,
    about: "For new native woodland of 0.2 hectares or more.",
  },
  {
    id: "ni-woodland-investment", nation: "Northern Ireland", kind: WOOD, name: "Woodland Investment Grant",
    url: `${NI}articles/daera-forestry-grants`,
    open: /The Woodland Investment Grant Scheme is now open for applications/, when: NO_DATE,
    about: "Towards restocking and improving existing woodland.",
  },
];

// ---- Wales ----

/** Where the Welsh Government sets its dates: one table of every scheme. */
export const WALES_DATES = `${WAL}rural-schemes-application-dates`;

const REMAINS = /application form will be available from (\d+ \w+ \d{4}) and will remain open until (\w+ \d{4})/;
const OUTSIDE_SFS = "There is separate guidance if you have not claimed the Sustainable Farming Scheme.";

/**
 * What we add to a row of that table, by its name there. `confirm` must be on
 * the scheme's own page and agree with the table. A row with full dates that is
 * not here is still listed, linked to the table.
 */
export const WALES = {
  "Woodland Creation Planning Scheme": {
    kind: WOOD, url: `${WAL}woodland-creation-planning-scheme-5-january-2026-31-december-2026`,
    valueUrl: `${WAL}woodland-creation-planning-scheme-january-2026-rules-booklet-html`, value: /offers grants of (between £[\d,]+ and £[\d,]+)/,
    about: "Towards a registered planner's plan for new woodland, which can then go forward for a planting grant.",
  },
  "Horticulture Start up": {
    kind: "Starting out", name: "Small Grants: Horticulture Start Up", url: `${WAL}small-grants-horticulture-start-window-5-general-guidance-html`,
    value: /grant available for each applicant is (£[\d,]+)/,
    about: "For people setting up a new commercial horticulture business.",
  },
  "Capital Production and Efficiency": {
    kind: KIT, url: `${WAL}sfs-optional-capital-production-and-efficiency-general-guidance-html`, confirm: REMAINS,
    value: /per financial year: (£[\d,]+)/, say: (v) => `up to 40% of costs, at most ${v} a year`,
    about: "For equipment that improves efficiency, animal health, resource use or safety.", note: OUTSIDE_SFS,
  },
  "Infrastructure and equipment": {
    kind: KIT, url: `${WAL}sfs-optional-infrastructure-and-equipment-general-guidance-html`, confirm: REMAINS,
    value: /maximum grant award is (£[\d,]+) per application/, say: (v) => `up to ${v} per application`,
    about: "For larger farmyard work such as slurry and silage storage.", note: OUTSIDE_SFS,
  },
  "Small infrastructure": {
    kind: KIT, url: `${WAL}sfs-optional-small-infrastructure-general-guidance`,
    // The amounts and the end date are in the PDF this page links, read by hand on 21 December
    // 2026. A new edition gets a new address, and then they stop showing.
    value: /(2026-12\/sfs-optional-small-infrastructure-general-guidance_0\.pdf)/, inHtml: true, say: () => "between £3,000 and £15,000", when: "Open until March 2028",
    about: "For roofing over existing livestock feeding areas and similar, to cut pollution from slurry and manure.", note: OUTSIDE_SFS,
  },
  "Habitat review – request for enhanced habitat management (SFS only)": {
    kind: LAND, name: "Habitat Review", url: `${WAL}sfs-optional-habitat-review-general-guidance-html`,
    about: "An officer visits and draws up a five-year habitat plan. It pays nothing itself but is the first step to habitat funding.",
    note: "Only for farms that have claimed the Sustainable Farming Scheme.", noteIf: /for SFS Universal Layer Claimants only/i,
  },
  "Designated sites – application for grant (SFS only)": { kind: LAND, name: "Designated sites grant (Sustainable Farming Scheme farms only)" },
  "Sustainable production (SFS only)": { kind: KIT, name: "Sustainable production (Sustainable Farming Scheme farms only)" },
  "Capital Environment": { kind: LAND },
  "Woodland management – capital only": { kind: WOOD, name: "Woodland management: capital only" },
  "Woodland management – Forest management plan": { kind: WOOD, name: "Woodland management: forest management plan" },
};

/**
 * The official lists, watched for schemes that are not here yet. Never published
 * from: see the note at the top of lib/farm-grants.js. `read` names the reader.
 */
export const WATCHED = [
  { nation: "England", url: `${GOV}guidance/funding-for-farmers`, read: "hub" },
  { nation: "England", url: `${GOV}government/collections/capital-items-guidance-for-applicants-and-agreement-holders`, read: "collection" },
  { nation: "England", url: `${GOV}government/collections/farming-investment-fund-fif`, read: "collection" },
  { nation: "Scotland", url: "https://www.ruralpayments.org/news-events/news.html", read: "links", href: /href="\/news-events\/(?!news)[^"]+"/ },
  { nation: "Northern Ireland", url: `${NI}articles/farming-grants`, read: "links", href: /href="(?:https:\/\/www\.daera-ni\.gov\.uk)?\/[^"?]*(?:scheme|grant)[^"?]*"/i },
  { nation: "Northern Ireland", url: `${NI}news`, read: "links", href: /href="https:\/\/www\.daera-ni\.gov\.uk\/news\/[^"]+"/ },
];
