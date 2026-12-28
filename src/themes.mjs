import { kmeans, squaredDistance } from "./math.mjs";
import { isSafeToQuote, isVerbatimQuote } from "./reviews.mjs";

const THEME_SYSTEM = `You name ONE cluster of customer reviews for a product team. All the reviews provided belong to the same cluster. Even if they mention several complaints, give one name that best covers the cluster as a whole. Use only the reviews provided. Do not invent facts, numbers or features. Return exactly one JSON object (not an array) with these keys: theme_name (2 to 4 words, title case), description (one sentence on what these users complain about), dominant_issue (a short phrase).`;

const QUOTE_SYSTEM = `You choose one quote that best represents a theme. Pick one review and copy one sentence or clause from it exactly, character for character, including punctuation and spelling. Do not edit, translate or summarise. Return JSON: {"review_id": "...", "quote": "..."}.`;

const truncate = (text, length) => (text.length > length ? `${text.slice(0, length - 1)}…` : text);
const mean = (values) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0);
const cleanLabel = (value, fallback) => {
  const label = String(value ?? "").trim();
  return label && label.length <= 40 ? label : fallback;
};

// Some models answer with an array of labels for one cluster; use the first object rather than dropping it.
function normaliseThemeLabel(reply) {
  const candidate = Array.isArray(reply) ? reply.find((item) => item && typeof item === "object") ?? {} : reply ?? {};
  return {
    theme_name: candidate.theme_name,
    description: candidate.description,
    dominant_issue: candidate.dominant_issue,
  };
}

// Words that do not identify a complaint on their own.
const NAME_STOPWORDS = new Set([
  "a", "an", "and", "the", "of", "for", "in", "on", "to", "with", "app", "poor", "bad", "worst", "high", "low", "very",
  "users", "user", "issues", "issue", "problems", "problem", "service",
]);
const NAME_ALIASES = { fee: "charges", fees: "charges", charge: "charges", charges: "charges" };
function nameTokens(name) {
  const words = String(name ?? "").toLowerCase().match(/[a-z]+/g) ?? [];
  return new Set(words.map((word) => NAME_ALIASES[word] ?? word).filter((word) => !NAME_STOPWORDS.has(word)));
}

export function themeNameSimilarity(a, b) {
  const left = nameTokens(a);
  const right = nameTokens(b);
  if (left.size === 0 || right.size === 0) return 0;
  let shared = 0;
  for (const token of left) if (right.has(token)) shared += 1;
  return shared / (left.size + right.size - shared);
}

// k-means often splits one complaint (for example support) across clusters. Merge clusters whose labels share a key word.
export function mergeSimilarThemes(themes) {
  const merged = [];
  for (const theme of [...themes].sort((a, b) => b.size - a.size)) {
    const target = merged.find((existing) => themeNameSimilarity(existing.name, theme.name) >= 0.33);
    if (!target) {
      merged.push({ ...theme, memberIds: [...theme.memberIds] });
      continue;
    }
    const total = target.size + theme.size;
    target.avgRating = (target.avgRating * target.size + theme.avgRating * theme.size) / total;
    target.size = total;
    target.earlierCount += theme.earlierCount;
    target.recentCount += theme.recentCount;
    target.memberIds.push(...theme.memberIds);
  }
  return merged;
}

export async function buildThemes({ reviews, vectors, llm, windowMidpoint, k = 5, seed = 20261221, exemplars = 12 }) {
  const { labels, centroids } = kmeans(vectors, k, { seed });
  const clusters = centroids.map((centroid, id) => {
    const members = [];
    reviews.forEach((review, index) => {
      if (labels[index] === id) members.push({ review, distance: squaredDistance(vectors[index], centroid) });
    });
    members.sort((a, b) => a.distance - b.distance);
    return { id, members };
  });

  const themes = await Promise.all(
    clusters
      .filter((item) => item.members.length > 0)
      .map(async (cluster) => {
        const representatives = cluster.members.slice(0, exemplars).map(({ review }) => ({
          review_id: review.id,
          rating: review.rating,
          text: truncate(review.text, 280),
        }));
        const user = JSON.stringify({ reviews: representatives });
        let label = normaliseThemeLabel(await llm.json({ task: "theme_label", system: THEME_SYSTEM, user }));
        if (!cleanLabel(label.theme_name, "")) {
          const retryUser = `${user}\nReturn exactly one JSON object with theme_name, description and dominant_issue for the whole cluster.`;
          label = normaliseThemeLabel(await llm.json({ task: "theme_label", system: THEME_SYSTEM, user: retryUser }));
        }
        const earlierCount = cluster.members.filter(({ review }) => review.date < windowMidpoint).length;
        return {
          id: cluster.id,
          name: cleanLabel(label.theme_name, `Theme ${cluster.id + 1}`),
          description: String(label.description ?? "").trim(),
          dominantIssue: String(label.dominant_issue ?? "").trim(),
          size: cluster.members.length,
          avgRating: mean(cluster.members.map(({ review }) => review.rating)),
          earlierCount,
          recentCount: cluster.members.length - earlierCount,
          memberIds: cluster.members.map(({ review }) => review.id),
        };
      }),
  );

  const merged = mergeSimilarThemes(themes).sort((a, b) => b.size - a.size);
  return merged.map((theme, index) => ({
    rank: index + 1,
    ...theme,
    share: theme.size / reviews.length,
  }));
}

export async function pickQuotes({ themes, reviews, llm }) {
  const byId = new Map(reviews.map((review) => [review.id, review]));
  const picks = await Promise.all(
    themes.map(async (theme) => {
      const candidates = theme.memberIds
        .map((id) => byId.get(id))
        .filter((review) => review.text.length >= 60 && review.text.length <= 240 && isSafeToQuote(review.text))
        .slice(0, 40);
      if (candidates.length === 0) return null;

      const pick = await llm.json({
        task: "quote_pick",
        system: QUOTE_SYSTEM,
        user: JSON.stringify({
          theme: theme.name,
          reviews: candidates.map((review) => ({ review_id: review.id, text: review.text })),
        }),
      });
      const verified = candidates.find((review) => review.id === pick.review_id && isVerbatimQuote(pick.quote, review.text));
      const source = verified ?? candidates[0];
      return {
        rank: theme.rank,
        theme: theme.name,
        quote: verified ? String(pick.quote).replace(/\s+/g, " ").trim() : source.text,
        reviewId: source.id,
        source: source.source,
        rating: source.rating,
        date: source.date,
        verbatim: true,
      };
    }),
  );
  return picks.filter(Boolean);
}
