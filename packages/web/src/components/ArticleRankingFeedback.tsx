import { useEffect, useId, useState } from "preact/hooks";
import {
  ARTICLE_RANKING_NOTES_MAX_LENGTH,
  type ArticleRankingFeedback as Feedback,
  type ArticleRankingFeedbackResponse,
} from "../../../shared/src/types.ts";
import { type Dictionary, type Lang, rankingFeedbackLabels } from "../i18n/i18n.ts";
import { getRankingFeedback, saveRankingFeedback } from "../lib/api/api.ts";

export function ArticleRankingFeedback(
  { articleId, dict, lang }: { articleId: string; dict: Dictionary; lang: Lang },
) {
  const labels = rankingFeedbackLabels[lang];
  const topicId = useId();
  const [opened, setOpened] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [loadError, setLoadError] = useState(false);
  const [result, setResult] = useState<ArticleRankingFeedbackResponse | null>(null);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");

  useEffect(() => {
    if (!opened) return;
    const controller = new AbortController();
    getRankingFeedback(articleId, controller.signal).then((response) => {
      if (!controller.signal.aborted) setResult(response);
    }, () => {
      if (!controller.signal.aborted) setLoadError(true);
    });
    return () => controller.abort();
  }, [articleId, opened, loadAttempt]);

  function edit(feedback: Feedback) {
    if (!result) return;
    setResult({ ...result, feedback });
    setSaveState("idle");
  }

  const feedback = result?.feedback;
  const saving = saveState === "saving";

  return (
    <details
      class="ranking-feedback"
      onToggle={(event) => {
        if (event.currentTarget.open) setOpened(true);
      }}
    >
      <summary>{labels.title}</summary>
      {opened && !result && (loadError
        ? (
          <p class="ranking-feedback-status" role="alert">
            {labels.loadError}{" "}
            <button
              type="button"
              class="ranking-feedback-button"
              onClick={() => {
                setLoadError(false);
                setLoadAttempt((n) => n + 1);
              }}
            >
              {dict.retryButton}
            </button>
          </p>
        )
        : <p class="ranking-feedback-status" role="status">{labels.loading}</p>)}
      {feedback && result && (
        <form
          class="ranking-feedback-form"
          onSubmit={async (event) => {
            event.preventDefault();
            if (saving) return;
            setSaveState("saving");
            try {
              setResult(await saveRankingFeedback(articleId, feedback));
              setSaveState("saved");
            } catch {
              setSaveState("error");
            }
          }}
        >
          <fieldset disabled={saving}>
            <label class="ranking-feedback-check">
              <input
                type="checkbox"
                checked={!feedback.relevant}
                onChange={(event) => edit({ ...feedback, relevant: !event.currentTarget.checked })}
              />
              {labels.notRelevant}
            </label>
            <div class="ranking-feedback-field">
              <label for={topicId}>{labels.topic}</label>
              <select
                id={topicId}
                value={feedback.topic ?? ""}
                onChange={(event) =>
                  edit({ ...feedback, topic: event.currentTarget.value || null })}
              >
                <option value="">{labels.noTopic}</option>
                {result.topics.map((topic) => (
                  <option key={topic} value={topic}>{labels.topics[topic] ?? topic}</option>
                ))}
              </select>
            </div>
            <label class="ranking-feedback-field">
              {labels.notes}
              <textarea
                rows={2}
                maxLength={ARTICLE_RANKING_NOTES_MAX_LENGTH}
                value={feedback.notes ?? ""}
                onInput={(event) => edit({ ...feedback, notes: event.currentTarget.value || null })}
              />
            </label>
            <button class="ranking-feedback-button" type="submit">
              {saving ? labels.saving : labels.save}
            </button>
          </fieldset>
          {saveState === "saved" && (
            <p class="ranking-feedback-status" role="status">{labels.saved}</p>
          )}
          {saveState === "error" && (
            <p class="ranking-feedback-status" role="alert">{labels.saveError}</p>
          )}
        </form>
      )}
    </details>
  );
}
