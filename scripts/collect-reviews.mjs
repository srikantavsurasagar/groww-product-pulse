// Collects public Groww reviews from the App Store (iTunes RSS) and Google Play
// for the last N weeks (default 8). Writes data/reviews.csv and a collection report.
// Usage: npm run collect -- [--weeks=8] [--appPages=10] [--playNum=3000] [--playCriticalNum=1000]
import gplay from "google-play-scraper";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { toCsv } from "../src/csv.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const options = Object.fromEntries(
  process.argv.slice(2).map((arg) => {
    const [key, value = "true"] = arg.replace(/^--/, "").split("=");
    return [key, value];
  }),
);

const APP = {
  name: "Groww",
  appStoreId: "1404871703",
  appStoreCountry: "in",
  playId: "com.nextbillion.groww",
  playCountry: "in",
  playLang: "en",
};
const WEEKS = Number(options.weeks ?? 8);
const APP_STORE_MAX_PAGES = Number(options.appPages ?? 10);
const PLAY_NEWEST = Number(options.playNum ?? 3000);
const PLAY_CRITICAL = Number(options.playCriticalNum ?? 1000);
const ANALYSIS_MAX_RATING = 3;
const USER_AGENT = "groww-product-pulse/1.0 (student research prototype; public reviews only)";

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const toIstDate = (date) => new Date(date.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
const now = new Date();
const sinceDate = toIstDate(new Date(now.getTime() - WEEKS * 7 * 24 * 60 * 60 * 1000));
const sinceMs = Date.parse(`${sinceDate}T00:00:00+05:30`);

async function fetchAppStore() {
  const reviews = [];
  let pagesFetched = 0;
  let oldestSeen = null;
  for (let page = 1; page <= APP_STORE_MAX_PAGES; page++) {
    const url = `https://itunes.apple.com/${APP.appStoreCountry}/rss/customerreviews/page=${page}/id=${APP.appStoreId}/sortby=mostrecent/json`;
    const response = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
    if (!response.ok) throw new Error(`App Store RSS page ${page} returned HTTP ${response.status}`);
    const entries = (await response.json()).feed?.entry ?? [];
    pagesFetched++;
    if (entries.length === 0) break;

    let oldestOnPage = Infinity;
    for (const entry of entries) {
      const updated = new Date(entry.updated.label);
      oldestOnPage = Math.min(oldestOnPage, updated.getTime());
      oldestSeen = oldestSeen === null ? updated : new Date(Math.min(oldestSeen.getTime(), updated.getTime()));
      if (updated.getTime() < sinceMs) continue;
      reviews.push({
        source: "app_store",
        review_id: `appstore-${entry.id.label}`,
        date: toIstDate(updated),
        rating: Number(entry["im:rating"].label),
        title: entry.title?.label ?? "",
        text: entry.content?.label ?? "",
        app_version: entry["im:version"]?.label ?? "",
      });
    }
    if (oldestOnPage < sinceMs) break;
  }
  return { reviews, pagesFetched, oldestSeen: oldestSeen?.toISOString() ?? null };
}

async function fetchPlay(sentiment, num) {
  const request = { appId: APP.playId, lang: APP.playLang, country: APP.playCountry, sort: gplay.sort.NEWEST, num, throttle: 200 };
  if (sentiment) request.sentiment = sentiment;
  const { data } = await gplay.reviews(request);
  return data.map((review) => {
    const date = review.date instanceof Date ? review.date : new Date(review.date);
    return {
      source: "play_store",
      review_id: `play-${review.id}`,
      date: toIstDate(date),
      rating: Number(review.score),
      title: review.title ?? "",
      text: review.text ?? "",
      app_version: review.version ?? "",
      _ms: date.getTime(),
    };
  });
}

async function main() {
  const appStore = await fetchAppStore();
  const playNewest = await fetchPlay(undefined, PLAY_NEWEST);
  const playCritical = PLAY_CRITICAL > 0 ? await fetchPlay(gplay.sentiment.CRITICAL, PLAY_CRITICAL) : [];

  const playAll = [...playNewest, ...playCritical];
  const playInWindow = playAll.filter((review) => review._ms >= sinceMs);
  const inWindow = [...appStore.reviews, ...playInWindow];
  const seen = new Set();
  const unique = inWindow.filter((review) => {
    if (seen.has(review.review_id)) return false;
    seen.add(review.review_id);
    return true;
  });
  const analysed = unique
    .filter((review) => review.rating >= 1 && review.rating <= ANALYSIS_MAX_RATING && review.text.trim().length > 0)
    .map(({ _ms, ...review }) => review)
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));

  const columns = ["review_id", "source", "date", "rating", "title", "text", "app_version"];
  await mkdir(path.join(ROOT, "data"), { recursive: true });
  await writeFile(path.join(ROOT, "data", "reviews.csv"), toCsv(analysed, columns), "utf8");

  const playDates = playAll.map((review) => review.date).sort();
  const playHighRatedDates = playAll.filter((review) => review.rating > ANALYSIS_MAX_RATING).map((review) => review.date).sort();
  const report = {
    collectedAt: now.toISOString(),
    app: APP.name,
    window: { weeks: WEEKS, from: sinceDate, to: toIstDate(now) },
    analysisCorpus: {
      ratings: "1-3 stars",
      reason: "Google Play 1-3 star reviews are complete for the window (critical listing reaches back past the window). Play 4-5 star reviews only reach back to the start of the newest-3000 listing, so they would skew theme counts toward the most recent weeks and are excluded.",
      rows: analysed.length,
      bySource: analysed.reduce((counts, row) => ({ ...counts, [row.source]: (counts[row.source] ?? 0) + 1 }), {}),
      oldestDate: analysed.map((row) => row.date).sort()[0] ?? null,
      newestDate: analysed.map((row) => row.date).sort().at(-1) ?? null,
    },
    appStore: {
      endpoint: `https://itunes.apple.com/${APP.appStoreCountry}/rss/customerreviews/ (sorted most recent)`,
      pagesFetched: appStore.pagesFetched,
      oldestFetched: appStore.oldestSeen,
      rowsInWindowAllRatings: appStore.reviews.length,
    },
    playStore: {
      endpoint: "google-play-scraper reviews() (sort: newest; plus sentiment: critical)",
      newestRequested: PLAY_NEWEST,
      criticalRequested: PLAY_CRITICAL,
      fetched: playAll.length,
      rowsInWindowAllRatings: playInWindow.length,
      oldestFetchedDate: playDates[0] ?? null,
      newestFetchedDate: playDates[playDates.length - 1] ?? null,
      fourToFiveStarOldestDate: playHighRatedDates[0] ?? null,
    },
    limitations: [
      "Reviews are a public sample from two stores, not a full census of all Groww users.",
      "App Store RSS returns the most recent reviews only; the window is complete because the feed reached past the start date.",
      "Reviewer names and profile links are not stored.",
    ],
  };
  await writeFile(path.join(ROOT, "data", "collection-report.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
  console.log(JSON.stringify({ analysisRows: analysed.length, bySource: report.analysisCorpus.bySource, window: report.window, appStore: report.appStore, playStore: report.playStore }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
