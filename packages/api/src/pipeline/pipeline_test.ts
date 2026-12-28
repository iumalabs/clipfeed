import "../env.d.ts";
import { fakeGatewayAi, fakeGatewayWithJudge, fakeSummaryReply } from "../testing/fake_gateway.ts";
import { assert, assertEquals } from "@std/assert";
import { resolvePriorViolations, runArticlePipeline, runResummarization } from "./pipeline.ts";
import { FakeD1 } from "../testing/fake_d1.ts";
import { readSummaryBudgetUsage } from "./cost-guard.ts";
import { CLEF_FLASH_JUDGE_MODEL } from "./faithfulness.ts";
import { insertPendingArticle } from "../articles/db.ts";
import type { AddedVia } from "@clipfeed/shared/types";

// Meets validateSummary's content bar (>=120 char tldrs, 3-6 bullets each
// 20-220 chars and not duplicating the tldr, 1-6 tags) — see summarize.ts.
// Task 35 Part A: RU-only — a fresh generation never carries _en fields.
const VALID_SUMMARY = {
  title_ru: "Компания подняла цену подписки на 60% с 1 сентября",
  tldr_ru:
    "Компания повышает стоимость подписки с $5 до $8 в месяц начиная с 1 сентября, ссылаясь на рост расходов на серверы и трафик. Изменение затронет около 2 миллионов подписчиков сервиса, а годовые подписчики получат отсрочку до продления плана.",
  body_ru: [
    "Компания объявила об изменении во вторник, уточнив, что новый тариф вступит в силу с 1 сентября. Рост стоимости составляет почти 60% по сравнению с текущей ценой. Затронутыми окажутся примерно 2 миллиона подписчиков сервиса, при этом клиенты, уже оформившие годовой план, не почувствуют изменения сразу.",
    "В компании ссылаются на растущие расходы на серверную инфраструктуру и сетевой трафик как на основную причину решения. Руководство отмечало, что откладывало повышение более года, опасаясь навредить клиентам из малого бизнеса, но в итоге пришло к выводу, что дальнейшая отсрочка невозможна из-за продолжающегося роста издержек.",
  ],
  bullets_ru: [
    "Те, кто уже на годовом плане, сохранят старую цену до момента продления плана.",
    "Компания откладывала повышение цены более года из опасений навредить малому бизнесу.",
    "Решение было принято только после того, как расходы на инфраструктуру продолжили расти.",
    "Ни один из конкурентов пока не объявлял о похожем шаге.",
  ],
  tags: ["tag"],
  lang_original: "en",
};

function anthropicSuccessResponse(): Response {
  return new Response(
    JSON.stringify({ content: [{ type: "text", text: JSON.stringify(VALID_SUMMARY) }] }),
    { status: 200 },
  );
}

// --- runArticlePipeline: terminal-state guarantee + input capping ---

// Long enough that extraction clears the pipeline's default MIN_EXTRACTED_CHARS
// (300, see summarize.ts's parseMinExtractedChars) guard — a short 1-2
// sentence fixture used to be enough before that guard existed.
const ARTICLE_HTML = `<html><head><title>Example</title></head><body><article><h1>Example</h1>` +
  `<p>Hello world, this is the first paragraph of example content, with enough extra words to ` +
  `comfortably clear the minimum extraction length used by the pipeline's insufficient-text ` +
  `guard in tests.</p>` +
  `<p>Here is a second paragraph with more detail to summarize, padded a little further so the ` +
  `combined extracted text safely stays well above that threshold even after Readability trims ` +
  `whitespace.</p></article></body></html>`;

class FakeKV {
  store = new Map<string, string>();
  get(key: string): Promise<string | null> {
    return Promise.resolve(this.store.get(key) ?? null);
  }
  put(key: string, value: string): Promise<void> {
    this.store.set(key, value);
    return Promise.resolve();
  }
}

// A controllable D1 double: lets a test fail a specific write (identified by
// a substring of its SQL) while leaving every other write — crucially the
// catch block's own markArticleFailed() call — working normally.
class ControllableD1 {
  rows = new Map<string, Record<string, unknown>>();
  private budgetDb = new FakeD1();
  // Last SQL text seen for the markArticleReady write — lets a test assert
  // whether the faithfulness_* columns were included at all (see
  // markArticleReady's PipelineSuccessUpdate.faithfulness being omitted
  // entirely when the check is disabled).
  lastReadySql: string | undefined;
  constructor(private failOn: (sql: string) => boolean = () => false) {}

  prepare(sql: string): D1PreparedStatement {
    const normalized = sql.replace(/\s+/g, " ").trim();
    if (normalized.includes("daily_summary_budget")) return this.budgetDb.prepare(sql);
    const makeStatement = (values: unknown[]): D1PreparedStatement => ({
      bind: (...newValues: unknown[]) => makeStatement(newValues),
      run: <T = unknown>() => {
        if (this.failOn(normalized)) {
          return Promise.reject(new Error("db write failed"));
        }
        const id = values[values.length - 1] as string;
        const row = this.rows.get(id) ?? {};
        if (normalized.includes("SET status = 'failed'")) {
          row.status = "failed";
          row.error = values[0];
        } else if (normalized === "UPDATE articles SET faithfulness_enforced_at = ? WHERE id = ?") {
          row.faithfulness_enforced_at = values[0];
        } else if (normalized.includes("SET full_text = ?")) {
          this.lastReadySql = normalized;
          // Generic `col = ?` extraction (same approach as testing/fake_d1.ts)
          // so the optional trailing faithfulness_* columns are captured
          // whether or not they're present in this particular write.
          const setClause = normalized.slice(
            "UPDATE articles SET ".length,
            normalized.indexOf(" WHERE"),
          );
          let vi = 0;
          for (const assignment of setClause.split(",")) {
            const m = assignment.trim().match(/^(\w+)\s*=\s*\?$/);
            if (m) row[m[1]] = values[vi++];
          }
          row.status = "ready";
        }
        this.rows.set(id, row);
        return Promise.resolve({ results: [] as T[], success: true, meta: {} });
      },
      all: <T = unknown>() => Promise.resolve({ results: [] as T[], success: true, meta: {} }),
      first: <T = unknown>() => Promise.resolve(null as T | null),
    });
    return makeStatement([]);
  }
}

function makePipelineEnv(overrides: Partial<Env> & { DB: D1Database }): Env {
  return {
    CACHE: new FakeKV() as unknown as KVNamespace,
    ASSETS: {} as Fetcher,
    AI: fakeGatewayAi,
    SUMMARY_MODEL: "anthropic/test-anthropic-model",

    DAILY_SUMMARY_LIMIT: 50,
    PENDING_TIMEOUT_MIN: 10,
    QUEUE_WAIT_TIMEOUT_MIN: 30,
    INTEREST_TOPICS: "testing",
    AGENT_HOUR_UTC: "5",
    AGENT_DAILY_PICKS: "10",
    SUMMARY_BODY_TARGET_CHARS: "1200",
    DIGEST_HOUR_UTC: "6",
    PUBLIC_BASE_URL: "",

    ...overrides,
  };
}

Deno.test("runArticlePipeline: fetch stage throws -> row ends 'failed' with 'internal: fetch: ...'", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (() => Promise.reject(new Error("network down"))) as typeof fetch;
  try {
    const db = new ControllableD1();
    const env = makePipelineEnv({ DB: db as unknown as D1Database });
    await runArticlePipeline(env, {
      id: "p-fetch",
      url: "https://example.com/article",
      requestTags: [],
      addedVia: "manual",
      alreadyEnforced: false,
      source: null,
      addedAt: "2026-01-01T00:00:00.000Z",
    });
    const row = db.rows.get("p-fetch");
    assertEquals(row?.status, "failed");
    assert((row?.error as string).startsWith("internal: fetch: "));
    assert((row?.error as string).includes("network down"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("runArticlePipeline: budget storage failure leaves a terminal summarize error", async () => {
  const db = new ControllableD1();
  const env = makePipelineEnv({ DB: db as unknown as D1Database });
  env.CACHE = {
    get(): Promise<string | null> {
      return Promise.reject(new Error("kv unavailable"));
    },
    put(): Promise<void> {
      return Promise.resolve();
    },
  } as unknown as KVNamespace;

  await runArticlePipeline(env, {
    id: "p-budget",
    url: "https://example.com/article",
    html: ARTICLE_HTML,
    requestTags: [],
    addedVia: "manual",
    alreadyEnforced: false,
    source: null,
    addedAt: "2026-01-01T00:00:00.000Z",
  });

  const row = db.rows.get("p-budget");
  assertEquals(row?.status, "failed");
  assert((row?.error as string).startsWith("internal: summarize: "));
  assert((row?.error as string).includes("kv unavailable"));
});

Deno.test("runArticlePipeline: summarize stage throws -> row ends 'failed' with 'internal: summarize: ...'", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch =
    (() => Promise.resolve(new Response("server error", { status: 500 }))) as typeof fetch;
  try {
    const db = new ControllableD1();
    const env = makePipelineEnv({ DB: db as unknown as D1Database });
    await runArticlePipeline(env, {
      id: "p-summarize",
      url: "https://example.com/article",
      html: ARTICLE_HTML,
      requestTags: [],
      addedVia: "manual",
      alreadyEnforced: false,
      source: null,
      addedAt: "2026-01-01T00:00:00.000Z",
    });
    const row = db.rows.get("p-summarize");
    assertEquals(row?.status, "failed");
    assert((row?.error as string).startsWith("internal: summarize: "));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("runArticlePipeline: persist stage throws -> row ends 'failed' with 'internal: persist: ...'", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (() => Promise.resolve(anthropicSuccessResponse())) as typeof fetch;
  try {
    const db = new ControllableD1((sql) => sql.includes("SET full_text = ?"));
    const env = makePipelineEnv({ DB: db as unknown as D1Database });
    await runArticlePipeline(env, {
      id: "p-persist",
      url: "https://example.com/article",
      html: ARTICLE_HTML,
      requestTags: [],
      addedVia: "manual",
      alreadyEnforced: false,
      source: null,
      addedAt: "2026-01-01T00:00:00.000Z",
    });
    const row = db.rows.get("p-persist");
    assertEquals(row?.status, "failed");
    assert((row?.error as string).startsWith("internal: persist: "));
    assert((row?.error as string).includes("db write failed"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("runArticlePipeline: 'internal:' error is capped at 200 chars total", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (() => Promise.reject(new Error("x".repeat(500)))) as typeof fetch;
  try {
    const db = new ControllableD1();
    const env = makePipelineEnv({ DB: db as unknown as D1Database });
    await runArticlePipeline(env, {
      id: "p-cap",
      url: "https://example.com/article",
      requestTags: [],
      addedVia: "manual",
      alreadyEnforced: false,
      source: null,
      addedAt: "2026-01-01T00:00:00.000Z",
    });
    const row = db.rows.get("p-cap");
    assert((row?.error as string).length <= 200);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("runArticlePipeline: daily-limit early return is NOT wrapped with 'internal:' (deliberate, not an exception)", async () => {
  const db = new ControllableD1();
  const env = makePipelineEnv({ DB: db as unknown as D1Database, DAILY_SUMMARY_LIMIT: 0 });
  await runArticlePipeline(env, {
    id: "p-limit",
    url: "https://example.com/article",
    html: ARTICLE_HTML,
    requestTags: [],
    addedVia: "manual",
    alreadyEnforced: false,
    source: null,
    addedAt: "2026-01-01T00:00:00.000Z",
  });
  const row = db.rows.get("p-limit");
  assertEquals(row?.error, "daily-limit");
});

// A live incident: three consecutive retries of one article each completed
// in ~1.0-1.3s with stages fetch->extract->done and NO summarize stage at
// all — the daily-limit early return, indistinguishable from any other
// fast-failing run without this log line.
Deno.test("runArticlePipeline: an exhausted daily budget logs a pipeline_stage line naming the exact used/limit numbers", async () => {
  const db = new ControllableD1();
  const env = makePipelineEnv({ DB: db as unknown as D1Database, DAILY_SUMMARY_LIMIT: 3 });
  await env.CACHE.put(`llm_calls:${new Date().toISOString().slice(0, 10)}`, "3");

  const originalLog = console.log;
  const lines: string[] = [];
  console.log = (msg: string) => {
    lines.push(msg);
  };
  try {
    await runArticlePipeline(env, {
      id: "p-limit-logged",
      url: "https://example.com/article",
      html: ARTICLE_HTML,
      requestTags: [],
      addedVia: "manual",
      alreadyEnforced: false,
      source: null,
      addedAt: "2026-01-01T00:00:00.000Z",
    });
  } finally {
    console.log = originalLog;
  }

  const budgetLine = lines.map((l) => JSON.parse(l)).find((l) => l.stage === "budget");
  assertEquals(budgetLine?.event, "pipeline_stage");
  assertEquals(budgetLine?.outcome, "exhausted");
  assertEquals(budgetLine?.used, 3);
  assertEquals(budgetLine?.limit, 3);
});

// --- runArticlePipeline: insufficient-text guard (thin/link-post pages) ---

Deno.test("runArticlePipeline: extraction under 300 chars -> 'failed' with a clear reason, never calls the LLM", async () => {
  // Mimics a Twitter/X mirror (xcancel.com/nitter-style) page: nav chrome
  // plus a one-line footer, no real article body — the realistic shape of
  // the incident this guard exists for.
  const thinHtml = `<html><head><title>Some Post</title></head><body><nav>xcancel</nav>` +
    `<div id="app"></div>` +
    `<footer>xcancel is an alternative front-end for X.</footer></body></html>`;

  let llmCalled = false;
  const db = new ControllableD1();
  const env = makePipelineEnv({
    DB: db as unknown as D1Database,
    AI: {
      run(): Promise<unknown> {
        llmCalled = true;
        throw new Error("LLM should not be called for near-empty extraction");
      },
    },
  });

  await runArticlePipeline(env, {
    id: "p-thin",
    url: "https://xcancel.com/someuser/status/123",
    html: thinHtml,
    requestTags: [],
    addedVia: "manual",
    alreadyEnforced: false,
    source: null,
    addedAt: "2026-01-01T00:00:00.000Z",
  });

  const row = db.rows.get("p-thin");
  assertEquals(row?.status, "failed");
  assert((row?.error as string).startsWith("extraction: insufficient text ("));
  assert((row?.error as string).endsWith(" chars)"));
  assertEquals((row?.error as string).length > 0, true);
  assertEquals(llmCalled, false);
});

// Regression: a fresh insufficient-text failure feeds Task 33's auto-block
// signal, not just the healing job's backfill pass for pre-existing rows
// (see healing_test.ts for that half) — see autoblock.ts's
// recordAutoBlockSignal, called right alongside markArticleFailed in this
// exact guard (superseding the old thin-host-learning.ts counter this test
// used to check).
Deno.test("runArticlePipeline: extraction under 300 chars also records an auto-block signal", async () => {
  const thinHtml = `<html><head><title>Some Post</title></head><body><nav>xcancel</nav>` +
    `<div id="app"></div>` +
    `<footer>xcancel is an alternative front-end for X.</footer></body></html>`;

  const db = new ControllableD1();
  const cache = new FakeKV();
  const env = makePipelineEnv({
    DB: db as unknown as D1Database,
    CACHE: cache as unknown as KVNamespace,
  });

  await runArticlePipeline(env, {
    id: "p-thin-2",
    url: "https://mirror.example/someuser/status/123",
    html: thinHtml,
    requestTags: [],
    addedVia: "manual",
    alreadyEnforced: false,
    source: null,
    addedAt: "2026-01-01T00:00:00.000Z",
  });

  assertEquals(await cache.get("autostat:mirror.example"), "1");
});

// --- runArticlePipeline: Task 64's non-article guard (About/legal/ad-info
// pages that clear MIN_EXTRACTED_CHARS but aren't news) ---

// Well over MIN_EXTRACTED_CHARS (300), unlike the thin-page fixture above —
// this is exactly the incident the guard exists for: an About page whose
// own prose reads long enough to pass the length guard, but produces a
// hollow summary if it ever reaches the LLM.
const ABOUT_PAGE_HTML =
  `<html><head><title>About Us</title></head><body><article><h1>About Example Media</h1>` +
  `<p>Example Media is an independent media outlet founded in 1999, covering technology, ` +
  `business, and science for a global audience across print and digital editions worldwide.</p>` +
  `<p>Read our privacy policy to learn how we handle your data, and see our terms of service ` +
  `for the rules governing use of this site and its associated products and services.</p>` +
  `<p>Contact us for editorial inquiries, or reach out about advertising with us if you are ` +
  `interested in reaching our audience through sponsored placements and other opportunities.</p>` +
  `<p>All rights reserved.</p></article></body></html>`;

Deno.test("runArticlePipeline: an About/legal page that clears MIN_EXTRACTED_CHARS still fails fast, never calls the LLM", async () => {
  let llmCalled = false;
  const db = new ControllableD1();
  const env = makePipelineEnv({
    DB: db as unknown as D1Database,
    AI: {
      run(): Promise<unknown> {
        llmCalled = true;
        throw new Error("LLM should not be called for a non-article page");
      },
    },
  });

  await runArticlePipeline(env, {
    id: "p-about",
    url: "https://example.com/about",
    html: ABOUT_PAGE_HTML,
    requestTags: [],
    addedVia: "manual",
    alreadyEnforced: false,
    source: null,
    addedAt: "2026-01-01T00:00:00.000Z",
  });

  const row = db.rows.get("p-about");
  assertEquals(row?.status, "failed");
  assert((row?.error as string).startsWith("extraction: not a news article ("));
  assertEquals(llmCalled, false);
});

Deno.test("runArticlePipeline: the non-article guard also records an auto-block signal", async () => {
  const db = new ControllableD1();
  const cache = new FakeKV();
  const env = makePipelineEnv({
    DB: db as unknown as D1Database,
    CACHE: cache as unknown as KVNamespace,
  });

  await runArticlePipeline(env, {
    id: "p-about-2",
    url: "https://boilerplate.example/about",
    html: ABOUT_PAGE_HTML,
    requestTags: [],
    addedVia: "manual",
    alreadyEnforced: false,
    source: null,
    addedAt: "2026-01-01T00:00:00.000Z",
  });

  assertEquals(await cache.get("autostat:boilerplate.example"), "1");
});

Deno.test("runArticlePipeline: a real article that merely mentions a couple of these concepts in passing is NOT blocked, LLM is called", async () => {
  const db = new ControllableD1();
  const env = makePipelineEnv({ DB: db as unknown as D1Database });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (() => Promise.resolve(anthropicSuccessResponse())) as typeof fetch;
  try {
    await runArticlePipeline(env, {
      id: "p-real",
      url: "https://example.com/regulator-fines-company",
      html: ARTICLE_HTML,
      requestTags: [],
      addedVia: "manual",
      alreadyEnforced: false,
      source: null,
      addedAt: "2026-01-01T00:00:00.000Z",
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assertEquals(db.rows.get("p-real")?.status, "ready");
});

// --- runArticlePipeline / runResummarization: post-summary buying-guide
// gate (layer 3 — see buying-guide-signals.ts's doc comment for the full
// three-layer picture). Same validateSummary content bar as VALID_SUMMARY
// (reuses its body_ru/bullets_ru verbatim — only title_ru/tldr_ru/tags
// change, since the buying-guide signals live there), but a title/TL;DR
// shaped like a multi-product roundup with several prices and "лучший
// выбор" ranking language. ---

const BUYING_GUIDE_SUMMARY = {
  title_ru: "Лучшие робот-газонокосилки 2026 года",
  tldr_ru:
    "Мы протестировали пять робот-газонокосилок и выбираем лучший выбор для автоматического ухода за газоном: Husqvarna 420 IQ за $3299, Mammotion Luba 3 за $2799, Segway Navimow X430 за $2499, Dreame A3 Pro за $3099 и Roborock RockNeo за $1299.",
  body_ru: VALID_SUMMARY.body_ru,
  bullets_ru: VALID_SUMMARY.bullets_ru,
  tags: ["hardware"],
  lang_original: "en",
};

function buyingGuideSummaryResponse(): Response {
  return new Response(
    JSON.stringify({ content: [{ type: "text", text: JSON.stringify(BUYING_GUIDE_SUMMARY) }] }),
    { status: 200 },
  );
}

Deno.test("runArticlePipeline: a summary that reads as a buying-guide roundup is marked failed, never published (layer 3)", async () => {
  const db = new ControllableD1();
  const cache = new FakeKV();
  const env = makePipelineEnv({
    DB: db as unknown as D1Database,
    CACHE: cache as unknown as KVNamespace,
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (() => Promise.resolve(buyingGuideSummaryResponse())) as typeof fetch;
  try {
    await runArticlePipeline(env, {
      id: "p-buying-guide",
      url: "https://example.com/best-robot-mowers",
      html: ARTICLE_HTML,
      requestTags: [],
      addedVia: "agent",
      alreadyEnforced: false,
      source: null,
      addedAt: "2026-01-01T00:00:00.000Z",
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  const row = db.rows.get("p-buying-guide");
  assertEquals(row?.status, "failed");
  assert((row?.error as string).startsWith("summarize: not a news article ("));
  // Same not_news classification/auto-block scoring as the pre-LLM guard
  // (see "the non-article guard also records an auto-block signal" above).
  assertEquals(await cache.get("autostat:example.com"), "1");
});

Deno.test("runResummarization: a summary that reads as a buying-guide roundup is marked failed (layer 3)", async () => {
  const db = new ControllableD1();
  const env = makePipelineEnv({ DB: db as unknown as D1Database });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (() => Promise.resolve(buyingGuideSummaryResponse())) as typeof fetch;
  try {
    await runResummarization(env, {
      id: "p-resummarize-buying-guide",
      title: "Best robot lawn mowers of 2026",
      author: null,
      fullText:
        "Full extracted article text, long enough to clear the minimum length guard used elsewhere in these tests.",
      requestTags: [],
      addedVia: "manual",
      alreadyEnforced: false,
      isDiscussion: false,
      source: null,
      addedAt: "2026-01-01T00:00:00.000Z",
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  const row = db.rows.get("p-resummarize-buying-guide");
  assertEquals(row?.status, "failed");
  assert((row?.error as string).startsWith("summarize: not a news article ("));
});

// Task 58: MIN_EXTRACTED_CHARS is a configurable [vars] override (parsed by
// summarize.ts's parseMinExtractedChars), not a hardcoded constant — this
// article's extracted text is comfortably above the 300 default but below
// a raised, operator-set floor, and the SAME html must pass when the
// override is absent (default) and fail when it's set higher.
const BORDERLINE_HTML =
  `<html><head><title>Short Update</title></head><body><article><h1>Short Update</h1>` +
  `<p>This short news item has just enough words to clear the pipeline's default insufficient-text ` +
  `floor of three hundred characters, but a stricter operator-configured floor would still reject ` +
  `it outright as too thin to summarize well for this particular fork's content mix. A second ` +
  `sentence adds a little more detail so the total comfortably clears four hundred characters even ` +
  `after Readability trims whitespace and any surrounding markup noise.</p>` +
  `</article></body></html>`;

Deno.test("runArticlePipeline: MIN_EXTRACTED_CHARS unset -> default 300 floor -> borderline article proceeds", async () => {
  const db = new ControllableD1();
  const env = makePipelineEnv({
    DB: db as unknown as D1Database,

    AI: {
      run(model): Promise<unknown> {
        return Promise.resolve(fakeSummaryReply(model, JSON.stringify(VALID_SUMMARY)));
      },
    },
  });

  await runArticlePipeline(env, {
    id: "p-borderline-default",
    url: "https://example.com/short-update",
    html: BORDERLINE_HTML,
    requestTags: [],
    addedVia: "manual",
    alreadyEnforced: false,
    source: null,
    addedAt: "2026-01-01T00:00:00.000Z",
  });

  const row = db.rows.get("p-borderline-default");
  assertEquals(row?.status, "ready");
});

Deno.test("runArticlePipeline: MIN_EXTRACTED_CHARS raised above the article's length -> fails with insufficient text", async () => {
  const db = new ControllableD1();
  let llmCalled = false;
  const env = makePipelineEnv({
    DB: db as unknown as D1Database,
    MIN_EXTRACTED_CHARS: "500",
    AI: {
      run(): Promise<unknown> {
        llmCalled = true;
        throw new Error("LLM should not be called once the raised floor rejects this article");
      },
    },
  });

  await runArticlePipeline(env, {
    id: "p-borderline-raised",
    url: "https://example.com/short-update-2",
    html: BORDERLINE_HTML,
    requestTags: [],
    addedVia: "manual",
    alreadyEnforced: false,
    source: null,
    addedAt: "2026-01-01T00:00:00.000Z",
  });

  const row = db.rows.get("p-borderline-raised");
  assertEquals(row?.status, "failed");
  assert((row?.error as string).startsWith("extraction: insufficient text ("));
  assertEquals(llmCalled, false);
});

// Task 62: extraction's JSON-LD-sourced published date reaches the stored
// row via PipelineSuccessUpdate.publishedAt.
Deno.test("runArticlePipeline: extracted published date is persisted to the row", async () => {
  const html = `<html><head><title>Example</title>
    <script type="application/ld+json">{"@type":"Article","datePublished":"2026-07-10T08:00:00.000Z"}</script>
    </head><body><article><h1>Example</h1><p>${
    "Real article content for the pipeline test. ".repeat(20)
  }</p></article></body></html>`;
  const db = new ControllableD1();
  const env = makePipelineEnv({
    DB: db as unknown as D1Database,

    AI: {
      run(model): Promise<unknown> {
        return Promise.resolve(fakeSummaryReply(model, JSON.stringify(VALID_SUMMARY)));
      },
    },
  });

  await runArticlePipeline(env, {
    id: "p-published-at",
    url: "https://example.com/dated-article",
    html,
    requestTags: [],
    addedVia: "manual",
    alreadyEnforced: false,
    source: null,
    addedAt: "2026-07-11T00:00:00.000Z",
  });

  const row = db.rows.get("p-published-at");
  assertEquals(row?.status, "ready");
  assertEquals(row?.published_at, "2026-07-10T08:00:00.000Z");
});

// Task 62: when extraction finds nothing, publishedAt is omitted from
// PipelineSuccessUpdate — the column must stay untouched (never overwritten
// with null), preserving whatever the agent path may have already written
// at insert time from the RSS candidate.
Deno.test("runArticlePipeline: no published date found -> the column is left untouched, not nulled", async () => {
  const db = new ControllableD1();
  db.rows.set("p-no-published-at", {
    id: "p-no-published-at",
    published_at: "2026-01-01T00:00:00.000Z",
  });
  const env = makePipelineEnv({
    DB: db as unknown as D1Database,

    AI: {
      run(model): Promise<unknown> {
        return Promise.resolve(fakeSummaryReply(model, JSON.stringify(VALID_SUMMARY)));
      },
    },
  });

  await runArticlePipeline(env, {
    id: "p-no-published-at",
    url: "https://example.com/no-date",
    html: ARTICLE_HTML,
    requestTags: [],
    addedVia: "agent",
    alreadyEnforced: false,
    source: null,
    addedAt: "2026-07-11T00:00:00.000Z",
  });

  const row = db.rows.get("p-no-published-at");
  assertEquals(row?.status, "ready");
  assertEquals(row?.published_at, "2026-01-01T00:00:00.000Z");
});

// Task 33 §7.1: a 403/402 (paywall) fetch failure is the OTHER signal
// source, recorded from the top-level catch (never reached by the
// insufficient-text guard above, since that returns before any error is
// thrown) — previously not recorded anywhere at all (see this task's
// report for the incomplete-coverage finding that motivated this test).
Deno.test("runArticlePipeline: a 403 upstream response also records an auto-block signal, via the top-level catch", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch =
    (() => Promise.resolve(new Response("forbidden", { status: 403 }))) as typeof fetch;
  try {
    const db = new ControllableD1();
    const cache = new FakeKV();
    const env = makePipelineEnv({
      DB: db as unknown as D1Database,
      CACHE: cache as unknown as KVNamespace,
    });
    await runArticlePipeline(env, {
      id: "p-paywall",
      url: "https://paywalled.example/article",
      requestTags: [],
      addedVia: "manual",
      alreadyEnforced: false,
      source: null,
      addedAt: "2026-01-01T00:00:00.000Z",
    });
    const row = db.rows.get("p-paywall");
    assertEquals(row?.status, "failed");
    assertEquals(await cache.get("autostat:paywalled.example"), "1");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// A 5xx (transient) fetch failure must NOT contribute to the auto-block
// score — see autoblock.ts's autoblockSignalWeight doc comment for why.
Deno.test("runArticlePipeline: a 500 upstream response records NO auto-block signal (transient, not evidence)", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch =
    (() => Promise.resolve(new Response("server error", { status: 500 }))) as typeof fetch;
  try {
    const db = new ControllableD1();
    const cache = new FakeKV();
    const env = makePipelineEnv({
      DB: db as unknown as D1Database,
      CACHE: cache as unknown as KVNamespace,
    });
    await runArticlePipeline(env, {
      id: "p-5xx",
      url: "https://flaky.example/article",
      requestTags: [],
      addedVia: "manual",
      alreadyEnforced: false,
      source: null,
      addedAt: "2026-01-01T00:00:00.000Z",
    });
    assertEquals(await cache.get("autostat:flaky.example"), null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("runArticlePipeline: extraction exactly at 300 chars passes the guard (boundary)", async () => {
  const body = "A".repeat(300);
  const html =
    `<html><head><title>Exactly300</title></head><body><article><p>${body}</p></article></body></html>`;

  const db = new ControllableD1();
  const env = makePipelineEnv({
    DB: db as unknown as D1Database,

    AI: {
      run(model): Promise<unknown> {
        return Promise.resolve(fakeSummaryReply(model, JSON.stringify(VALID_SUMMARY)));
      },
    },
  });

  await runArticlePipeline(env, {
    id: "p-300",
    url: "https://example.com/x",
    html,
    requestTags: [],
    addedVia: "manual",
    alreadyEnforced: false,
    source: null,
    addedAt: "2026-01-01T00:00:00.000Z",
  });
  assertEquals(db.rows.get("p-300")?.status, "ready");
});

Deno.test("runArticlePipeline: Gateway retains the extract.ts 30k input cap", async () => {
  const longText = "B".repeat(20_000);
  const html =
    `<html><head><title>Long</title></head><body><article><p>${longText}</p></article></body></html>`;

  let capturedBody = "";
  const originalFetch = globalThis.fetch;
  globalThis.fetch = ((_input: string | URL | Request, init?: RequestInit) => {
    capturedBody = String(init?.body ?? "");
    return Promise.resolve(anthropicSuccessResponse());
  }) as typeof fetch;

  try {
    const db = new ControllableD1();
    const env = makePipelineEnv({
      DB: db as unknown as D1Database,
    });
    await runArticlePipeline(env, {
      id: "p-direct-nocap",
      url: "https://example.com/x",
      html,
      requestTags: [],
      addedVia: "manual",
      alreadyEnforced: false,
      source: null,
      addedAt: "2026-01-01T00:00:00.000Z",
    });
    assert(capturedBody.includes("B".repeat(20_000)));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// --- Faithfulness check (Task 23) ---

function judgeResponse(verdict: "supported" | "unsupported" | "contradicted"): unknown {
  return {
    response: JSON.stringify({ claims: [{ i: 1, verdict, evidence: "x" }], notes: "" }),
  };
}

Deno.test("runArticlePipeline: FAITHFULNESS_CHECK=false -> no judge call, no faithfulness columns written, pipeline unchanged", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (() => Promise.resolve(anthropicSuccessResponse())) as typeof fetch;
  let aiCalled = false;
  try {
    const db = new ControllableD1();
    const env = makePipelineEnv({
      DB: db as unknown as D1Database,
      FAITHFULNESS_CHECK: "false",
      AI: fakeGatewayWithJudge(() => {
        aiCalled = true;
        return Promise.reject(new Error("should not be called"));
      }),
    });
    await runArticlePipeline(env, {
      id: "p-faith-off",
      url: "https://example.com/x",
      html: ARTICLE_HTML,
      requestTags: [],
      addedVia: "manual",
      alreadyEnforced: false,
      source: null,
      addedAt: "2026-01-01T00:00:00.000Z",
    });
    assertEquals(aiCalled, false);
    assertEquals(db.rows.get("p-faith-off")?.status, "ready");
    assert(!db.lastReadySql?.includes("faithfulness_verdict"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("runArticlePipeline: FAITHFULNESS_CHECK enabled (default), judge says pass -> 'ready' with verdict stored", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (() => Promise.resolve(anthropicSuccessResponse())) as typeof fetch;
  try {
    const db = new ControllableD1();
    const env = makePipelineEnv({
      DB: db as unknown as D1Database,
      AI: fakeGatewayWithJudge(() => Promise.resolve(judgeResponse("supported"))),
    });
    await runArticlePipeline(env, {
      id: "p-faith-pass",
      url: "https://example.com/x",
      html: ARTICLE_HTML,
      requestTags: [],
      addedVia: "manual",
      alreadyEnforced: false,
      source: null,
      addedAt: "2026-01-01T00:00:00.000Z",
    });
    const row = db.rows.get("p-faith-pass")!;
    assertEquals(row.status, "ready");
    assertEquals(row.faithfulness_verdict, "pass");
    assert((row.faithfulness_checked_at as string).length > 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("runArticlePipeline: judge says 'fail', FAITHFULNESS_ENFORCE=false (default/soft) -> still 'ready', verdict 'fail' stored", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (() => Promise.resolve(anthropicSuccessResponse())) as typeof fetch;
  try {
    const db = new ControllableD1();
    const env = makePipelineEnv({
      DB: db as unknown as D1Database,
      AI: fakeGatewayWithJudge(() => Promise.resolve(judgeResponse("contradicted"))),
    });
    await runArticlePipeline(env, {
      id: "p-faith-fail-soft",
      url: "https://example.com/x",
      html: ARTICLE_HTML,
      requestTags: [],
      addedVia: "manual",
      alreadyEnforced: false,
      source: null,
      addedAt: "2026-01-01T00:00:00.000Z",
    });
    const row = db.rows.get("p-faith-fail-soft")!;
    assertEquals(row.status, "ready");
    assertEquals(row.faithfulness_verdict, "fail");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("runArticlePipeline: a Clef contradiction triggers regeneration and a passing recheck", async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (() => {
    fetchCalls += 1;
    return Promise.resolve(anthropicSuccessResponse());
  }) as typeof fetch;
  let aiCalls = 0;
  try {
    const db = new ControllableD1();
    const env = makePipelineEnv({
      DB: db as unknown as D1Database,
      FAITHFULNESS_ENFORCE: "true",
      FAITHFULNESS_JUDGE_MODEL: CLEF_FLASH_JUDGE_MODEL,
      AI: {
        run(model, input, options) {
          if (model !== CLEF_FLASH_JUDGE_MODEL) return fakeGatewayAi.run(model, input, options);
          assertEquals(options, undefined);
          aiCalls += 1;
          const keys = Object.keys((input as { questions: Record<string, unknown> }).questions);
          return Promise.resolve({
            answers: Object.fromEntries(keys.map((key) => [
              key,
              { choice: aiCalls === 1 && key === "c1" ? "contradicted" : "supported" },
            ])),
          });
        },
      },
    });
    await runArticlePipeline(env, {
      id: "p-faith-enforce-pass",
      url: "https://example.com/x",
      html: ARTICLE_HTML,
      requestTags: [],
      addedVia: "manual",
      alreadyEnforced: false,
      source: null,
      addedAt: "2026-01-01T00:00:00.000Z",
    });
    const row = db.rows.get("p-faith-enforce-pass")!;
    assertEquals(row.status, "ready");
    assertEquals(row.faithfulness_verdict, "pass");
    assertEquals(fetchCalls, 2); // initial summarize + enforce-mode retry summarize
    assertEquals(aiCalls, 2); // initial judge + retry judge
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("runArticlePipeline: FAITHFULNESS_ENFORCE=true, retry still fails, owner-added (manual) -> stays 'ready' and visible (Task 42 Part C)", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (() => Promise.resolve(anthropicSuccessResponse())) as typeof fetch;
  try {
    const db = new ControllableD1();
    const env = makePipelineEnv({
      DB: db as unknown as D1Database,
      FAITHFULNESS_ENFORCE: "true",
      AI: fakeGatewayWithJudge(() => Promise.resolve(judgeResponse("contradicted"))),
    });
    await runArticlePipeline(env, {
      id: "p-faith-enforce-owner-visible",
      url: "https://example.com/x",
      html: ARTICLE_HTML,
      requestTags: [],
      addedVia: "manual",
      alreadyEnforced: false,
      source: null,
      addedAt: "2026-01-01T00:00:00.000Z",
    });
    const row = db.rows.get("p-faith-enforce-owner-visible")!;
    assertEquals(row.status, "ready");
    assertEquals(row.faithfulness_verdict, "fail");
    assert(typeof row.faithfulness_enforced_at === "string");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("runArticlePipeline: Haiku fallback and Luna regeneration both fail the judge, so the agent article is archived", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (() => Promise.resolve(anthropicSuccessResponse())) as typeof fetch;
  try {
    const db = new ControllableD1();
    const summaryCalls: unknown[] = [];
    const gateway = fakeGatewayWithJudge(() => Promise.resolve(judgeResponse("contradicted")));
    const env = makePipelineEnv({
      DB: db as unknown as D1Database,
      FAITHFULNESS_ENFORCE: "true",
      AI: {
        run(model, input, options) {
          const route = options?.gateway.metadata?.route;
          if (route !== "faithfulness") summaryCalls.push([model, route]);
          if (model === "anthropic/claude-haiku-5.5") {
            return Promise.resolve({
              stop_reason: "end_turn",
              content: [{ type: "text", text: JSON.stringify(VALID_SUMMARY) }],
            });
          }
          if (route === "summary") return Promise.reject(new Error("Luna unavailable"));
          return gateway.run(model, input, options);
        },
      },
    });
    await runArticlePipeline(env, {
      id: "p-faith-enforce-agent-archive",
      url: "https://example.com/x",
      html: ARTICLE_HTML,
      requestTags: [],
      addedVia: "agent",
      alreadyEnforced: false,
      source: null,
      addedAt: "2026-01-01T00:00:00.000Z",
    });
    const row = db.rows.get("p-faith-enforce-agent-archive")!;
    assertEquals(row.status, "failed");
    assertEquals(row.error, "faithfulness: summary not supported by source");
    assert(typeof row.faithfulness_enforced_at === "string");
    assertEquals(summaryCalls, [
      ["openai/gpt-6-luna", "summary"],
      ["anthropic/claude-haiku-5.5", "summary"],
      ["openai/gpt-6-luna", "summary-remediation"],
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

for (
  const [alreadyEnforced, expected] of [
    [true, "anthropic/claude-haiku-5.5"], // the fallback's summary is kept
    [false, "openai/gpt-6-luna"], // Luna rewrites it after the judge's "fail"
  ] as const
) {
  Deno.test(`runArticlePipeline: stores the model that wrote the final summary (${expected})`, async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (() => Promise.resolve(anthropicSuccessResponse())) as typeof fetch;
    try {
      const db = new ControllableD1();
      let judged = 0;
      const gateway = fakeGatewayWithJudge(() =>
        Promise.resolve(judgeResponse(judged++ === 0 ? "contradicted" : "supported"))
      );
      const env = makePipelineEnv({
        DB: db as unknown as D1Database,
        FAITHFULNESS_ENFORCE: "true",
        AI: {
          run(model, input, options) {
            if (model === "anthropic/claude-haiku-5.5") {
              return Promise.resolve({
                stop_reason: "end_turn",
                content: [{ type: "text", text: JSON.stringify(VALID_SUMMARY) }],
              });
            }
            if (options?.gateway.metadata?.route === "summary") {
              return Promise.reject(new Error("Luna unavailable"));
            }
            return gateway.run(model, input, options);
          },
        },
      });
      await runArticlePipeline(env, {
        id: "p-model",
        url: "https://example.com/x",
        html: ARTICLE_HTML,
        requestTags: [],
        addedVia: "manual",
        alreadyEnforced,
        source: null,
        addedAt: "2026-01-01T00:00:00.000Z",
      });
      const row = db.rows.get("p-model")!;
      assertEquals(row.status, "ready");
      assertEquals(row.summary_model, expected);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
}

Deno.test("runArticlePipeline: alreadyEnforced=true -> a fresh 'fail' verdict is recorded only, never re-attempts repair/regeneration (single-attempt cap)", async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (() => {
    fetchCalls += 1;
    return Promise.resolve(anthropicSuccessResponse());
  }) as typeof fetch;
  let aiCalls = 0;
  try {
    const db = new ControllableD1();
    const env = makePipelineEnv({
      DB: db as unknown as D1Database,
      FAITHFULNESS_ENFORCE: "true",
      AI: fakeGatewayWithJudge(() => {
        aiCalls += 1;
        return Promise.resolve(judgeResponse("contradicted"));
      }),
    });
    await runArticlePipeline(env, {
      id: "p-faith-already-enforced",
      url: "https://example.com/x",
      html: ARTICLE_HTML,
      requestTags: [],
      addedVia: "agent",
      alreadyEnforced: true, // a previous run already spent the one attempt
      source: null,
      addedAt: "2026-01-01T00:00:00.000Z",
    });
    const row = db.rows.get("p-faith-already-enforced")!;
    // Stays 'ready' (not archived) even though this IS an agent article and
    // the verdict IS 'fail' — the cap is already spent, so the agent-archive
    // decision from Part C never re-runs.
    assertEquals(row.status, "ready");
    assertEquals(row.faithfulness_verdict, "fail");
    assertEquals(fetchCalls, 1); // only the initial summarize, no regeneration
    assertEquals(aiCalls, 1); // only the initial judge call, no re-judge
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("runArticlePipeline: FAITHFULNESS_ENFORCE=false (explicit) -> old signal-only behavior preserved regardless of added_via", async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (() => {
    fetchCalls += 1;
    return Promise.resolve(anthropicSuccessResponse());
  }) as typeof fetch;
  try {
    const db = new ControllableD1();
    const env = makePipelineEnv({
      DB: db as unknown as D1Database,
      FAITHFULNESS_ENFORCE: "false",
      AI: fakeGatewayWithJudge(() => Promise.resolve(judgeResponse("contradicted"))),
    });
    await runArticlePipeline(env, {
      id: "p-faith-enforce-off",
      url: "https://example.com/x",
      html: ARTICLE_HTML,
      requestTags: [],
      addedVia: "agent",
      alreadyEnforced: false,
      source: null,
      addedAt: "2026-01-01T00:00:00.000Z",
    });
    const row = db.rows.get("p-faith-enforce-off")!;
    assertEquals(row.status, "ready");
    assertEquals(row.faithfulness_verdict, "fail");
    assertEquals(row.faithfulness_enforced_at, undefined);
    assertEquals(fetchCalls, 1); // no regeneration attempt at all
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("runArticlePipeline: the judge call does NOT increment the summary cost-guard counter, but DOES increment the faithfulness KV counter", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (() => Promise.resolve(anthropicSuccessResponse())) as typeof fetch;
  try {
    const db = new ControllableD1();
    const env = makePipelineEnv({
      DB: db as unknown as D1Database,
      AI: fakeGatewayWithJudge(() => Promise.resolve(judgeResponse("supported"))),
    });
    await runArticlePipeline(env, {
      id: "p-faith-counters",
      url: "https://example.com/x",
      html: ARTICLE_HTML,
      requestTags: [],
      addedVia: "manual",
      alreadyEnforced: false,
      source: null,
      addedAt: "2026-01-01T00:00:00.000Z",
    });
    const today = new Date().toISOString().slice(0, 10);
    assertEquals((await readSummaryBudgetUsage(env)).used, 1); // only the summarize call
    assertEquals(await env.CACHE.get(`faithfulness_calls:${today}`), "1");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// --- priorViolations: informed retry for a 'content'-classified failure (Task 26.5) ---

Deno.test("resolvePriorViolations: only fires for fail_class 'content' with a non-empty error", () => {
  assertEquals(
    resolvePriorViolations("content", "bullets_ru[0] duplicates the tldr"),
    "bullets_ru[0] duplicates the tldr",
  );
  assertEquals(resolvePriorViolations("content", "  spaced  "), "spaced");
});

Deno.test("resolvePriorViolations: undefined for every other class, and for a missing/empty error", () => {
  assertEquals(resolvePriorViolations("transient", "timed out"), undefined);
  assertEquals(resolvePriorViolations("unknown", "no known pattern matched"), undefined);
  assertEquals(resolvePriorViolations("permanent", "not found"), undefined);
  assertEquals(resolvePriorViolations(null, "irrelevant"), undefined);
  assertEquals(resolvePriorViolations("content", null), undefined);
  assertEquals(resolvePriorViolations("content", ""), undefined);
  assertEquals(resolvePriorViolations("content", "   "), undefined);
});

Deno.test("runArticlePipeline: input.priorViolations reaches the summarize call's first attempt", async () => {
  const originalFetch = globalThis.fetch;
  let capturedFirstBody: { messages: { content: string }[] } | undefined;
  globalThis.fetch = ((_input: string | URL | Request, init?: RequestInit) => {
    capturedFirstBody ??= JSON.parse(String(init?.body));
    return Promise.resolve(anthropicSuccessResponse());
  }) as typeof fetch;
  try {
    const db = new ControllableD1();
    const env = makePipelineEnv({ DB: db as unknown as D1Database, FAITHFULNESS_CHECK: "false" });
    await runArticlePipeline(env, {
      id: "p-informed-retry",
      url: "https://example.com/x",
      html: ARTICLE_HTML,
      requestTags: [],
      addedVia: "manual",
      alreadyEnforced: false,
      source: null,
      addedAt: "2026-01-01T00:00:00.000Z",
      priorViolations: "bullets_ru[0] duplicates the tldr instead of adding new detail",
    });
    assertEquals(db.rows.get("p-informed-retry")?.status, "ready");
    const firstMessage = capturedFirstBody?.messages[0]?.content ?? "";
    assertEquals(firstMessage.includes("A previous attempt failed validation with:"), true);
    assertEquals(
      firstMessage.includes("bullets_ru[0] duplicates the tldr instead of adding new detail"),
      true,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("runArticlePipeline: no priorViolations on the input -> no corrective note in the prompt", async () => {
  const originalFetch = globalThis.fetch;
  let capturedFirstBody: { messages: { content: string }[] } | undefined;
  globalThis.fetch = ((_input: string | URL | Request, init?: RequestInit) => {
    capturedFirstBody ??= JSON.parse(String(init?.body));
    return Promise.resolve(anthropicSuccessResponse());
  }) as typeof fetch;
  try {
    const db = new ControllableD1();
    const env = makePipelineEnv({ DB: db as unknown as D1Database, FAITHFULNESS_CHECK: "false" });
    await runArticlePipeline(env, {
      id: "p-no-informed-retry",
      url: "https://example.com/x",
      html: ARTICLE_HTML,
      requestTags: [],
      addedVia: "manual",
      alreadyEnforced: false,
      source: null,
      addedAt: "2026-01-01T00:00:00.000Z",
    });
    const firstMessage = capturedFirstBody?.messages[0]?.content ?? "";
    assertEquals(firstMessage.includes("A previous attempt failed validation"), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("runResummarization: an agent article sends prior violations to Luna on the first attempt", async () => {
  const originalFetch = globalThis.fetch;
  let capturedFirstBody: { model: string; messages: { content: string }[] } | undefined;
  globalThis.fetch = ((_input: string | URL | Request, init?: RequestInit) => {
    capturedFirstBody ??= JSON.parse(String(init?.body));
    return Promise.resolve(anthropicSuccessResponse());
  }) as typeof fetch;
  try {
    const db = new ControllableD1();
    const env = makePipelineEnv({ DB: db as unknown as D1Database, FAITHFULNESS_CHECK: "false" });
    await runResummarization(env, {
      id: "p-resummarize-informed",
      title: "Example",
      author: null,
      fullText:
        "Hello world, this is enough article text to clear the minimum length guard used elsewhere in these tests.",
      requestTags: [],
      addedVia: "agent",
      alreadyEnforced: false,
      isDiscussion: false,
      source: null,
      addedAt: "2026-01-01T00:00:00.000Z",
      priorViolations: "tldr_ru must be at least 150 characters (got 40)",
    });
    assertEquals(db.rows.get("p-resummarize-informed")?.status, "ready");
    assertEquals(capturedFirstBody?.model, "openai/gpt-6-luna");
    const firstMessage = capturedFirstBody?.messages[0]?.content ?? "";
    assertEquals(firstMessage.includes("A previous attempt failed validation with:"), true);
    assertEquals(
      firstMessage.includes("tldr_ru must be at least 150 characters (got 40)"),
      true,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// --- Task 66: runImmediatePublishStage (manual adds post to Telegram right away) ---

// FakeD1 (not ControllableD1) is required here: publishArticleNow's
// getPublishCandidateById does a real SELECT (via .first()), which
// ControllableD1 always answers with null — fine for the terminal-state
// tests above (which only assert on markArticleReady/markArticleFailed
// writes), but it would make every one of these tests see "no candidate"
// regardless of what actually happened.
function insertPendingForPublishTest(
  db: FakeD1,
  id: string,
  addedVia: AddedVia,
): Promise<void> {
  return insertPendingArticle(db, {
    id,
    url: `https://example.com/${id}`,
    title: "Example",
    source: "example.com",
    tags: ["seed"],
    added_via: addedVia,
    added_at: "2026-01-02T00:00:00.000Z",
  });
}

const TELEGRAM_CONFIG_ENV: Partial<Env> = {
  TELEGRAM_BOT_TOKEN: "t",
  TELEGRAM_WEBHOOK_SECRET: "s",
  TELEGRAM_OWNER_CHAT_ID: "999",
};

function stubAnthropicAndTelegramFetch(): {
  restore: () => void;
  telegramCalls: { method: string; body: Record<string, unknown> }[];
} {
  const originalFetch = globalThis.fetch;
  const telegramCalls: { method: string; body: Record<string, unknown> }[] = [];
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const url = input.toString();
    const tgMatch = url.match(/^https:\/\/api\.telegram\.org\/bot[^/]+\/(\w+)$/);
    if (tgMatch) {
      const body = init?.body ? JSON.parse(init.body as string) : {};
      telegramCalls.push({ method: tgMatch[1], body });
      return Promise.resolve(Response.json({ ok: true, result: { message_id: 1 } }));
    }
    return Promise.resolve(anthropicSuccessResponse());
  }) as typeof fetch;
  return {
    restore: () => {
      globalThis.fetch = originalFetch;
    },
    telegramCalls,
  };
}

Deno.test("runArticlePipeline: a manually-added article posts to Telegram immediately once ready, when configured/enabled", async () => {
  const stub = stubAnthropicAndTelegramFetch();
  try {
    const db = new FakeD1();
    await insertPendingForPublishTest(db, "manual-1", "manual");
    const env = makePipelineEnv({ DB: db as unknown as D1Database, ...TELEGRAM_CONFIG_ENV });

    await runArticlePipeline(env, {
      id: "manual-1",
      url: "https://example.com/manual-1",
      html: ARTICLE_HTML,
      requestTags: [],
      addedVia: "manual",
      alreadyEnforced: false,
      source: null,
      addedAt: "2026-01-02T00:00:00.000Z",
    });

    const row = db.rows.find((r) => r.id === "manual-1")!;
    assertEquals(row.status, "ready");
    assertEquals(typeof row.telegram_published_at, "string");
    assertEquals(stub.telegramCalls.length, 1);
  } finally {
    stub.restore();
  }
});

Deno.test("runArticlePipeline: an agent-added article is NOT posted immediately — the hourly drip queue handles it instead", async () => {
  const stub = stubAnthropicAndTelegramFetch();
  try {
    const db = new FakeD1();
    await insertPendingForPublishTest(db, "agent-1", "agent");
    const env = makePipelineEnv({ DB: db as unknown as D1Database, ...TELEGRAM_CONFIG_ENV });

    await runArticlePipeline(env, {
      id: "agent-1",
      url: "https://example.com/agent-1",
      html: ARTICLE_HTML,
      requestTags: [],
      addedVia: "agent",
      alreadyEnforced: false,
      source: null,
      addedAt: "2026-01-02T00:00:00.000Z",
    });

    const row = db.rows.find((r) => r.id === "agent-1")!;
    assertEquals(row.status, "ready");
    assertEquals(row.telegram_published_at, null);
    assertEquals(stub.telegramCalls.length, 0);
  } finally {
    stub.restore();
  }
});

Deno.test("runArticlePipeline: a manually-added article with Telegram unconfigured stays 'ready', no throw, no Telegram call", async () => {
  const stub = stubAnthropicAndTelegramFetch();
  try {
    const db = new FakeD1();
    await insertPendingForPublishTest(db, "manual-2", "manual");
    const env = makePipelineEnv({ DB: db as unknown as D1Database }); // no TELEGRAM_* vars

    await runArticlePipeline(env, {
      id: "manual-2",
      url: "https://example.com/manual-2",
      html: ARTICLE_HTML,
      requestTags: [],
      addedVia: "manual",
      alreadyEnforced: false,
      source: null,
      addedAt: "2026-01-02T00:00:00.000Z",
    });

    const row = db.rows.find((r) => r.id === "manual-2")!;
    assertEquals(row.status, "ready");
    assertEquals(row.telegram_published_at, null);
    assertEquals(stub.telegramCalls.length, 0);
  } finally {
    stub.restore();
  }
});

Deno.test("runArticlePipeline: PUBLISH_ENABLED='false' suppresses the immediate publish, article still ends 'ready'", async () => {
  const stub = stubAnthropicAndTelegramFetch();
  try {
    const db = new FakeD1();
    await insertPendingForPublishTest(db, "manual-3", "manual");
    const env = makePipelineEnv({
      DB: db as unknown as D1Database,
      ...TELEGRAM_CONFIG_ENV,
      PUBLISH_ENABLED: "false",
    });

    await runArticlePipeline(env, {
      id: "manual-3",
      url: "https://example.com/manual-3",
      html: ARTICLE_HTML,
      requestTags: [],
      addedVia: "manual",
      alreadyEnforced: false,
      source: null,
      addedAt: "2026-01-02T00:00:00.000Z",
    });

    const row = db.rows.find((r) => r.id === "manual-3")!;
    assertEquals(row.status, "ready");
    assertEquals(row.telegram_published_at, null);
    assertEquals(stub.telegramCalls.length, 0);
  } finally {
    stub.restore();
  }
});

Deno.test("runArticlePipeline: a Telegram send failure never flips an already-successful article to 'failed'", async () => {
  const originalFetch = globalThis.fetch;
  try {
    const db = new FakeD1();
    await insertPendingForPublishTest(db, "manual-4", "manual");
    globalThis.fetch = ((input: string | URL | Request) => {
      const url = input.toString();
      if (url.startsWith("https://api.telegram.org/")) {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: false }), { status: 500 }),
        );
      }
      return Promise.resolve(anthropicSuccessResponse());
    }) as typeof fetch;
    const env = makePipelineEnv({ DB: db as unknown as D1Database, ...TELEGRAM_CONFIG_ENV });

    await runArticlePipeline(env, {
      id: "manual-4",
      url: "https://example.com/manual-4",
      html: ARTICLE_HTML,
      requestTags: [],
      addedVia: "manual",
      alreadyEnforced: false,
      source: null,
      addedAt: "2026-01-02T00:00:00.000Z",
    }); // must not throw

    const row = db.rows.find((r) => r.id === "manual-4")!;
    assertEquals(row.status, "ready");
    assertEquals(row.telegram_published_at, null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("runResummarization: a manually-added article that just went ready for the first time is posted immediately", async () => {
  const stub = stubAnthropicAndTelegramFetch();
  try {
    const db = new FakeD1();
    await insertPendingForPublishTest(db, "resum-1", "manual");
    const env = makePipelineEnv({ DB: db as unknown as D1Database, ...TELEGRAM_CONFIG_ENV });

    await runResummarization(env, {
      id: "resum-1",
      title: "Example",
      author: null,
      fullText:
        "Hello world, this is enough article text to clear the minimum length guard used elsewhere in these tests.",
      requestTags: [],
      addedVia: "manual",
      alreadyEnforced: false,
      isDiscussion: false,
      source: null,
      addedAt: "2026-01-02T00:00:00.000Z",
    });

    const row = db.rows.find((r) => r.id === "resum-1")!;
    assertEquals(row.status, "ready");
    assertEquals(typeof row.telegram_published_at, "string");
    assertEquals(stub.telegramCalls.length, 1);
  } finally {
    stub.restore();
  }
});

Deno.test("runResummarization: re-summarizing an already-published article is idempotent — no duplicate Telegram post", async () => {
  const stub = stubAnthropicAndTelegramFetch();
  try {
    const db = new FakeD1();
    await insertPendingForPublishTest(db, "resum-2", "manual");
    const env = makePipelineEnv({ DB: db as unknown as D1Database, ...TELEGRAM_CONFIG_ENV });

    await runResummarization(env, {
      id: "resum-2",
      title: "Example",
      author: null,
      fullText:
        "Hello world, this is enough article text to clear the minimum length guard used elsewhere in these tests.",
      requestTags: [],
      addedVia: "manual",
      alreadyEnforced: false,
      isDiscussion: false,
      source: null,
      addedAt: "2026-01-02T00:00:00.000Z",
    });
    assertEquals(stub.telegramCalls.length, 1);

    // A second resummarize of the same, now-already-published article.
    await runResummarization(env, {
      id: "resum-2",
      title: "Example",
      author: null,
      fullText:
        "Hello world, this is enough article text to clear the minimum length guard used elsewhere in these tests, resummarized.",
      requestTags: [],
      addedVia: "manual",
      alreadyEnforced: false,
      isDiscussion: false,
      source: null,
      addedAt: "2026-01-02T00:00:00.000Z",
    });

    assertEquals(stub.telegramCalls.length, 1); // still just the one post
  } finally {
    stub.restore();
  }
});

Deno.test("runArticlePipeline: stores the text of all pages of a multi-page article", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request) => {
    const url = String(input);
    if (url === "https://example.com/review/") {
      return Promise.resolve(
        new Response(
          ARTICLE_HTML.replace("<head>", `<head><link rel="next" href="${url}2/">`),
        ),
      );
    }
    if (url === "https://example.com/review/2/") {
      return Promise.resolve(
        new Response(ARTICLE_HTML.replace("Hello world", "Benchmark results from page two")),
      );
    }
    return Promise.resolve(anthropicSuccessResponse());
  }) as typeof fetch;
  try {
    const db = new ControllableD1();
    await runArticlePipeline(makePipelineEnv({ DB: db as unknown as D1Database }), {
      id: "multi-page",
      url: "https://example.com/review/",
      requestTags: [],
      addedVia: "agent",
      source: "example.com",
      addedAt: "2026-12-25T00:00:00.000Z",
      alreadyEnforced: false,
    });

    const row = db.rows.get("multi-page");
    assertEquals(row?.status, "ready");
    const text = String(row?.full_text);
    assert(text.includes("Hello world"));
    assert(text.includes("Benchmark results from page two"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

async function runPdfPipeline(id: string, convertedText: string) {
  const originalFetch = globalThis.fetch;
  let modelCalls = 0;
  globalThis.fetch = ((input: string | URL | Request) => {
    if (input.toString().startsWith("https://gateway.example.test/")) {
      modelCalls += 1;
      return Promise.resolve(anthropicSuccessResponse());
    }
    return Promise.resolve(
      new Response("%PDF-1.7", { headers: { "content-type": "application/pdf" } }),
    );
  }) as typeof fetch;
  try {
    const db = new ControllableD1();
    const toMarkdown = () => Promise.resolve({ format: "markdown", data: convertedText });
    await runArticlePipeline(
      makePipelineEnv({
        DB: db as unknown as D1Database,
        AI: { ...fakeGatewayAi, toMarkdown } as unknown as Ai,
        FAITHFULNESS_CHECK: "false",
      }),
      {
        id,
        url: "https://example.com/report.pdf",
        requestTitle: "Report [pdf]",
        requestTags: [],
        addedVia: "agent",
        alreadyEnforced: false,
        source: "example.com",
        addedAt: "2026-01-01T00:00:00.000Z",
      },
    );
    return { row: db.rows.get(id), modelCalls };
  } finally {
    globalThis.fetch = originalFetch;
  }
}

Deno.test("runArticlePipeline: summarizes the text of a PDF", async () => {
  const text = "The board found that the runway was wet. ".repeat(12).trim();
  const { row } = await runPdfPipeline("pdf", `# document.pdf\n## Contents\n### Page 1\n${text}`);
  assertEquals(row?.status, "ready");
  assertEquals(row?.full_text, text);
});

Deno.test("runArticlePipeline: a scanned PDF fails without reaching the model", async () => {
  const pages = Array.from({ length: 40 }, (_, i) => `### Page ${i + 1}\n\n\n`).join("\n");
  const { row, modelCalls } = await runPdfPipeline("scan", `# document.pdf\n## Contents\n${pages}`);
  assertEquals(row?.status, "failed");
  assertEquals(row?.error, "extraction: insufficient text (0 chars)");
  assertEquals(modelCalls, 0);
});

// --- Hacker News discussion instead of an unreadable page ---

const DISCUSSED_URL = "https://refusing.example/post";

function stubDiscussion(page: () => Response, comments: number) {
  const requested: string[] = [];
  const prompts: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "gateway.example.test") {
      prompts.push(String(init?.body));
      return Promise.resolve(anthropicSuccessResponse());
    }
    requested.push(url.hostname);
    if (url.href === DISCUSSED_URL) return Promise.resolve(page());
    if (url.pathname === "/api/v1/search") {
      return Promise.resolve(Response.json({
        hits: [{ objectID: "7", title: "Story", url: DISCUSSED_URL, num_comments: comments }],
      }));
    }
    if (url.pathname === "/api/v1/items/7") {
      return Promise.resolve(Response.json({
        id: 7,
        children: [{ id: 8, text: "The post describes a new compiler.", children: [] }],
      }));
    }
    return Promise.resolve(Response.json({ kids: [8] }));
  }) as typeof fetch;
  return { requested, prompts, restore: () => (globalThis.fetch = originalFetch) };
}

async function runDiscussed(page: () => Response, addedVia: AddedVia, comments = 50) {
  const db = new ControllableD1();
  const cache = new FakeKV();
  const stub = stubDiscussion(page, comments);
  try {
    const env = makePipelineEnv({
      DB: db as unknown as D1Database,
      CACHE: cache as unknown as KVNamespace,
      FAITHFULNESS_CHECK: "false",
    });
    await runArticlePipeline(env, {
      id: "p-discussed",
      url: DISCUSSED_URL,
      requestTitle: "Story",
      requestTags: ["hn"],
      addedVia,
      alreadyEnforced: false,
      source: null,
      addedAt: "2026-01-01T00:00:00.000Z",
    });
  } finally {
    stub.restore();
  }
  return { row: db.rows.get("p-discussed"), cache, ...stub };
}

const refused = () => new Response("no", { status: 403 });

Deno.test("runArticlePipeline: a refused agent article is summarized from its discussion", async () => {
  const { row, prompts, cache } = await runDiscussed(refused, "agent");
  assertEquals(row?.status, "ready");
  assertEquals(row?.title, "Story");
  assertEquals(row?.discussion_url, "https://news.ycombinator.com/item?id=7");
  assertEquals(row?.full_text, "Comment: The post describes a new compiler.");
  assert(prompts[0].includes("a Hacker News discussion of a page that could not be read"));
  // The host is still worth picking from.
  assertEquals(await cache.get("autostat:refusing.example"), null);
});

Deno.test("runArticlePipeline: a page with almost no text is summarized from its discussion", async () => {
  const thin = () =>
    new Response("<html><head><title>Just a moment</title></head><body>Wait</body></html>", {
      headers: { "content-type": "text/html" },
    });
  const { row } = await runDiscussed(thin, "agent");
  assertEquals([row?.status, row?.title], ["ready", "Story"]);
});

Deno.test("runArticlePipeline: without a large enough discussion the original failure stays", async () => {
  const { row, prompts, cache } = await runDiscussed(refused, "agent", 5);
  assertEquals(row?.status, "failed");
  assertEquals(row?.error, "internal: fetch: upstream responded 403");
  assertEquals(prompts, []);
  assertEquals(await cache.get("autostat:refusing.example"), "1");
});

Deno.test("runArticlePipeline: an outage is left to a later retry of the page", async () => {
  const { row, requested } = await runDiscussed(() => new Response("", { status: 503 }), "agent");
  assertEquals(row?.error, "internal: fetch: upstream responded 503");
  assertEquals(requested, ["refusing.example"]);
});

Deno.test("runArticlePipeline: a link saved by the owner is never looked up elsewhere", async () => {
  const { row, requested } = await runDiscussed(refused, "manual");
  assertEquals(row?.status, "failed");
  assertEquals(requested, ["refusing.example"]);
});
