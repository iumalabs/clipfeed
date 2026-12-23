export interface PickCandidate {
  id: string;
  added_via: string;
  added_at: string;
  status: string;
  tags: readonly string[];
}

// Saved without ranking against the owner's interests, so their position says
// nothing about relevance: the Hacker News feed and the security stream.
const UNRANKED_TAGS = ["hn", "security-alert"];

// The "pick of the day" highlight. The agent saves ranked picks best first
// (see ranking.ts's inRankOrder), so the earliest one of the UTC day is the
// top pick of the day's first run, and later runs don't move the highlight.
// When the ranker was unavailable, the agent falls back to newest first and
// the highlight is the newest story of that run.
export function findPickOfTheDay<T extends PickCandidate>(
  articles: readonly T[],
  now: Date = new Date(),
): T | null {
  const today = now.toISOString().slice(0, 10);
  let pick: T | null = null;
  for (const article of articles) {
    if (article.added_via !== "agent" || article.status !== "ready") continue;
    if (article.tags.some((tag) => UNRANKED_TAGS.includes(tag))) continue;
    const addedAt = new Date(article.added_at);
    if (addedAt.toISOString().slice(0, 10) !== today) continue;
    if (!pick || addedAt < new Date(pick.added_at)) pick = article;
  }
  return pick;
}
