/**
 * Are two headlines about the same story?
 *
 * 7 December 2026: Smart SME's Monday briefing ran "TG Jones Store Closures
 * 2026" at one and "TG Jones store closures UK" at two, one directly above the
 * other. Both were genuinely among the week's most read, so the picker did as
 * it was told; it had no idea they were the same closure. We had published
 * three TG Jones pieces and two of them landed in the same block.
 *
 * Its own module because both emails need it and they cannot import each
 * other: briefing.js already reads from newsletter.js.
 *
 * Compared on the words rather than by asking a model. This runs over every
 * candidate of every send, on fifteen titles, twice a week, and the duplicates
 * that matter are plain in the words.
 *
 * Two tests, either of which is enough:
 *
 *   1. Most of the shorter headline's meaningful words appear in the other.
 *      Catches a rewrite of the same piece.
 *   2. Three meaningful words running, in the same order, in both. Catches a
 *      shared subject a word-bag misses: the TG Jones pair shares only three
 *      words of seven, an overlap of 0.43, so only the run gives it away.
 *
 * Three words, not two. Two merges "Brookdale Q3 occupancy" with "Brookdale
 * Welltower acquisition", and "TG Jones store closures" with "TG Jones names
 * new chief executive": different stories about one company, which is the
 * mistake in the other direction and the worse one, because it quietly drops
 * a story that deserved its place.
 *
 * It cannot catch everything from a headline. "TG Jones Store Closures 2026"
 * and "TG Jones: 150 stores close as chain goes up for sale" are the same
 * story and share only the name, and nothing read off titles alone separates
 * that from two real stories about one company.
 */

const STOPWORDS = new Set(
  (
    "a an and are as at be but by for from has have how in into is it its new of on or so that the their " +
    "there these this to uk up was what when which who why will with your " +
    "2024 2025 2026 2027 after before could may might more most must need needs now out over should still than then under"
  ).split(" ")
);

const wordsOf = (title) =>
  String(title || "")
    .replace(/<[^>]+>/g, " ")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOPWORDS.has(w))
    // Plurals only, so "store" and "stores" count as the same word.
    .map((w) => (w.length > 4 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w));

const OVERLAP = 0.6;
const RUN = 3;

export function isSameStory(a, b) {
  const x = wordsOf(a);
  const y = wordsOf(b);
  if (x.length < 2 || y.length < 2) return false;

  const setY = new Set(y);
  const shared = new Set(x.filter((w) => setY.has(w))).size;
  if (shared / Math.min(new Set(x).size, new Set(y).size) >= OVERLAP) return true;

  const joined = y.join(" ");
  for (let i = 0; i + RUN <= x.length; i++) {
    if (joined.includes(x.slice(i, i + RUN).join(" "))) return true;
  }
  return false;
}

/**
 * Keep the order, drop anything that repeats a story already kept.
 *
 * `against` seeds it with stories chosen elsewhere, such as the lead the
 * most-read block must not echo.
 */
export function withoutRepeats(items, title = (x) => x?.title, against = []) {
  const kept = [...against];
  const out = [];
  for (const item of items) {
    if (kept.some((k) => isSameStory(title(k), title(item)))) continue;
    kept.push(item);
    out.push(item);
  }
  return out;
}
