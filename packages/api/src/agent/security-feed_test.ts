import "../env.d.ts";
import { assertEquals } from "@std/assert";
import type { Candidate, SourceConfig } from "./agent-types.ts";
import {
  buildSecurityClassificationPayload,
  parseSecurityClassification,
  runSecurityFeedJob,
  SECURITY_FINDING_THRESHOLD,
} from "./security-feed.ts";
import { FakeD1 } from "../testing/fake_d1.ts";
import { FakeQueue } from "../testing/fake_queue.ts";

const NOW = new Date("2026-01-02T10:00:00Z");
const SOURCE: SourceConfig = {
  id: "thehackernews",
  type: "rss",
  url: "https://feeds.example.com/security",
};

function candidate(id: string, title: string): Candidate {
  return {
    id,
    sourceId: "thehackernews",
    discoverySource: "feeds.example.com",
    title,
    url: `https://news.example.com/${id}`,
    snippet: "",
    publishedAt: null,
  };
}

function answer(choice: string, probability: number) {
  return { type: "choice", choice, probabilities: { [choice]: probability }, confidence: 1 };
}

const FEED = `<rss><channel>
  <item><title>Weekly recap of everything</title><link>https://news.example.com/recap</link>
    <pubDate>Fri, 02 Jan 2026 09:00:00 GMT</pubDate></item>
  <item><title>Critical dashboard flaw exploited</title><link>https://news.example.com/flaw</link>
    <pubDate>Fri, 02 Jan 2026 08:00:00 GMT</pubDate></item>
  <item><title>Registry credentials stolen</title><link>https://news.example.com/breach</link>
    <pubDate>Fri, 02 Jan 2026 07:00:00 GMT</pubDate></item>
</channel></rss>`;

function makeEnv(db: FakeD1, run: (model: string, input: unknown) => Promise<unknown>): Env {
  return {
    DB: db as unknown as D1Database,
    CACHE: {
      get: () => Promise.resolve(null),
      put: () => Promise.resolve(),
      list: () => Promise.resolve({ keys: [], list_complete: true }),
    } as unknown as KVNamespace,
    AI: { run },
    JOBS: new FakeQueue(),
    ROBOTS_RESPECT: "false",
  } as unknown as Env;
}

async function withFeed(status: number, fn: () => Promise<void>): Promise<void> {
  const original = globalThis.fetch;
  globalThis.fetch =
    (() => Promise.resolve(new Response(status === 200 ? FEED : "", { status }))) as typeof fetch;
  try {
    await fn();
  } finally {
    globalThis.fetch = original;
  }
}

// Answers by title, so the test doesn't depend on candidate order.
function classifyByTitle(_model: string, input: unknown): Promise<unknown> {
  const { articles } = JSON.parse((input as { state: string }).state) as {
    articles: { id: string; title: string }[];
  };
  return Promise.resolve({
    answers: Object.fromEntries(
      articles.map(({ id, title }) => [
        id,
        title.includes("recap")
          ? answer("digest", 0.9)
          : answer(title.includes("flaw") ? "vulnerability" : "attack", 0.9),
      ]),
    ),
  });
}

Deno.test("parseSecurityClassification: sums the finding categories and rejects everything else", () => {
  const { keys } = buildSecurityClassificationPayload(
    ["flaw", "mixed", "weak", "promo", "invented", "missing"].map((id) => candidate(id, id)),
  );
  const accepted = parseSecurityClassification({
    answers: {
      article_1: answer("vulnerability", 0.9),
      article_2: {
        choice: "digest",
        probabilities: { digest: 0.4, vulnerability: 0.3, attack: 0.3 },
      },
      article_3: answer("attack", SECURITY_FINDING_THRESHOLD - 0.01),
      article_4: answer("promo_or_advice", 0.9),
      article_5: { choice: "made_up", probabilities: { vulnerability: 0.9 } },
    },
  }, keys);
  assertEquals(accepted, ["flaw", "mixed"]);
});

Deno.test("parseSecurityClassification: malformed responses accept nothing", () => {
  const { keys } = buildSecurityClassificationPayload([candidate("a", "a")]);
  for (const raw of [null, "text", {}, { answers: [] }, { answers: { article_1: null } }]) {
    assertEquals(parseSecurityClassification(raw, keys), []);
  }
});

Deno.test("runSecurityFeedJob: saves only findings, oldest first, tagged for the security stream", async () => {
  await withFeed(200, async () => {
    const db = new FakeD1();
    const env = makeEnv(db, classifyByTitle);
    await runSecurityFeedJob(env, NOW, [SOURCE]);
    assertEquals(db.rows.map((r) => r.url), [
      "https://news.example.com/breach",
      "https://news.example.com/flaw",
    ]);
    assertEquals(db.rows.map((r) => JSON.parse(String(r.tags))), [
      ["thehackernews", "security-alert"],
      ["thehackernews", "security-alert"],
    ]);

    // The next poll sees the same feed and must not save it again.
    await runSecurityFeedJob(env, NOW, [SOURCE]);
    assertEquals(db.rows.length, 2);
  });
});

Deno.test("runSecurityFeedJob: a classifier or feed failure saves nothing and does not throw", async () => {
  await withFeed(200, async () => {
    const db = new FakeD1();
    await runSecurityFeedJob(
      makeEnv(db, () => Promise.reject(new Error("unavailable"))),
      NOW,
      [SOURCE],
    );
    assertEquals(db.rows.length, 0);
  });
  await withFeed(500, async () => {
    const db = new FakeD1();
    await runSecurityFeedJob(makeEnv(db, classifyByTitle), NOW, [SOURCE]);
    assertEquals(db.rows.length, 0);
  });
});

Deno.test("runSecurityFeedJob: does nothing when the source is not configured", async () => {
  const db = new FakeD1();
  await runSecurityFeedJob(makeEnv(db, classifyByTitle), NOW, []);
  assertEquals(db.rows.length, 0);
});
