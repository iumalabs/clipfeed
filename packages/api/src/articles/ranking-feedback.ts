import {
  ARTICLE_RANKING_NOTES_MAX_LENGTH,
  type ArticleRankingFeedback,
} from "../../../shared/src/types.ts";

interface FeedbackRow {
  relevant: number;
  topic: string | null;
  notes: string | null;
}

export function parseArticleRankingFeedback(
  input: unknown,
  topics: readonly string[],
): ArticleRankingFeedback | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const { relevant, topic = null, notes = null } = input as Partial<ArticleRankingFeedback>;
  if (
    typeof relevant !== "boolean" ||
    (topic !== null && (typeof topic !== "string" || !topics.includes(topic))) ||
    (notes !== null &&
      (typeof notes !== "string" || notes.length > ARTICLE_RANKING_NOTES_MAX_LENGTH))
  ) return null;
  return { relevant, topic, notes: notes?.trim() || null };
}

export async function getArticleRankingFeedback(
  db: D1Database,
  articleId: string,
  ownerSub: string,
): Promise<ArticleRankingFeedback | null> {
  const row = await db.prepare(
    `SELECT COALESCE(feedback.relevant, 1) AS relevant, feedback.topic, feedback.notes
     FROM articles
     LEFT JOIN article_ranking_feedback AS feedback
       ON feedback.article_id = articles.id AND feedback.owner_sub = ?
     WHERE articles.id = ?`,
  ).bind(ownerSub, articleId).first<FeedbackRow>();
  return row && { ...row, relevant: row.relevant === 1 };
}

export async function saveArticleRankingFeedback(
  db: D1Database,
  articleId: string,
  ownerSub: string,
  feedback: ArticleRankingFeedback,
): Promise<boolean> {
  const row = await db.prepare(
    `INSERT INTO article_ranking_feedback (article_id, owner_sub, relevant, topic, notes, updated_at)
     SELECT id, ?, ?, ?, ?, ? FROM articles WHERE id = ?
     ON CONFLICT (article_id, owner_sub) DO UPDATE SET
       relevant = excluded.relevant, topic = excluded.topic, notes = excluded.notes,
       updated_at = excluded.updated_at
     RETURNING article_id`,
  ).bind(
    ownerSub,
    Number(feedback.relevant),
    feedback.topic,
    feedback.notes,
    new Date().toISOString(),
    articleId,
  ).first<{ article_id: string }>();
  return row !== null;
}
