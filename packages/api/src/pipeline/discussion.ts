import { decodeEntities } from "../agent/feed-parser.ts";
import { MAX_TEXT_CHARS } from "./extract.ts";
import { safeFetchText } from "./ssrf.ts";

const SEARCH_URL = "https://hn.algolia.com/api/v1/search";
const THREAD_URL = "https://hn.algolia.com/api/v1/items/";
const RANKING_URL = "https://hacker-news.firebaseio.com/v0/item/";
const PUBLIC_URL = "https://news.ycombinator.com/item?id=";

// A handful of comments says little about the page itself.
export const MIN_DISCUSSION_COMMENTS = 20;
// Keeps one long argument from pushing the other threads out of the text.
const MAX_THREAD_CHARS = 2_500;

export interface Discussion {
  url: string;
  title: string;
  text: string;
}

interface Story {
  objectID?: string;
  title?: string;
  url?: string;
  num_comments?: number;
}

interface Comment {
  id: number;
  text?: string | null;
  children?: Comment[];
}

function comparableUrl(url: string): string {
  return url.replace(/^https?:\/\/(www\.)?/i, "").replace(/#.*$/, "").replace(/\/$/, "");
}

function commentText(html: string): string {
  return html.split(/<p>/i).map(decodeEntities).filter(Boolean).join("\n");
}

function threadText(comment: Comment): string {
  const lines: string[] = [];
  const add = ({ text, children }: Comment, label: string) => {
    if (text) lines.push(`${label}: ${commentText(text)}`);
    for (const reply of children ?? []) add(reply, "Reply");
  };
  add(comment, "Comment");
  return lines.join("\n").slice(0, MAX_THREAD_CHARS);
}

// The thread endpoint does not keep the order in which the site ranks comments.
async function rankComments(
  storyId: string,
  comments: Comment[],
  fetchText: (url: string) => Promise<string>,
): Promise<Comment[]> {
  try {
    const { kids = [] } = JSON.parse(await fetchText(`${RANKING_URL}${storyId}.json`)) as {
      kids?: number[];
    };
    const rank = new Map(kids.map((id, i) => [id, i]));
    const position = (c: Comment) => rank.get(c.id) ?? kids.length;
    return comments.toSorted((a, b) => position(a) - position(b));
  } catch {
    return comments;
  }
}

// The Hacker News discussion of a page, as text without the commenters' names.
// Null when there is none, when it is too small, or when it cannot be read.
export async function findDiscussion(
  pageUrl: string,
  fetchText: (url: string) => Promise<string> = safeFetchText,
): Promise<Discussion | null> {
  try {
    const query = new URLSearchParams({
      tags: "story",
      restrictSearchableAttributes: "url",
      query: pageUrl,
    });
    const { hits } = JSON.parse(await fetchText(`${SEARCH_URL}?${query}`)) as { hits: Story[] };
    const story = hits
      .filter((hit) => hit.url && comparableUrl(hit.url) === comparableUrl(pageUrl))
      .sort((a, b) => (b.num_comments ?? 0) - (a.num_comments ?? 0))[0];
    if (!story || (story.num_comments ?? 0) < MIN_DISCUSSION_COMMENTS) return null;
    const id = story.objectID ?? "";
    if (!/^\d+$/.test(id)) return null;

    const thread = JSON.parse(await fetchText(`${THREAD_URL}${id}`)) as Comment;
    const comments = await rankComments(id, thread.children ?? [], fetchText);
    const text = comments.map(threadText).filter(Boolean).join("\n\n").slice(0, MAX_TEXT_CHARS);
    if (!text) return null;
    return { url: `${PUBLIC_URL}${id}`, title: story.title ?? pageUrl, text };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    console.warn(JSON.stringify({ event: "discussion_lookup_failed", url: pageUrl, error }));
    return null;
  }
}
