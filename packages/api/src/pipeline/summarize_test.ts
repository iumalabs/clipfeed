import "../env.d.ts";
import { assert, assertEquals, assertRejects } from "@std/assert";
import {
  buildEnglishSystemPrompt,
  buildSystemPrompt,
  DEFAULT_MIN_EXTRACTED_CHARS,
  DEFAULT_RELAXED_SPEC,
  DEFAULT_STRICT_SPEC,
  DEFAULT_SUMMARY_BODY_TARGET_CHARS,
  deriveArticleSpec,
  deriveSummarySpec,
  FEW_SHOT_EXAMPLE_SUMMARY,
  MAX_TRUNCATION_RETRY_TOKENS,
  parseEnglishJsonWithDiagnostics,
  parseMinExtractedChars,
  parseSummaryBodyTargetChars,
  parseSummaryJson,
  parseSummaryJsonWithDiagnostics,
  parseWorkersAiResult,
  parseWorkersAiResultWithDiagnostics,
  renderSummaryMarkdown,
  repairDuplicateBullets,
  type SummarySpec,
  validateEnglishFields,
  validateSummary,
  withTimeout,
} from "./summarize.ts";
import type { SummaryJson } from "@clipfeed/shared/types";

// Meets validateSummary's content bar at the DEFAULT spec (>=150 char tldr,
// 4-7 bullets each 40-220 chars, 2 body paragraphs each 250-640 chars, none
// duplicating the tldr, 1-6 tags) so it round-trips through both the
// shape-only parsers and the full summarizeArticle* validate-and-retry path
// used throughout this file. Task 35 Part A: RU-only — a fresh summary no
// longer carries _en fields at all (see SummaryJson's doc comment; those
// fields are now optional, populated only via the separate, lazy
// generateEnglishFields path).
const VALID_SUMMARY: SummaryJson = {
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
  tags: ["технологии", "google"],
  lang_original: "en",
};

Deno.test("parseSummaryJson: valid plain JSON", () => {
  const result = parseSummaryJson(JSON.stringify(VALID_SUMMARY));
  assertEquals(result, VALID_SUMMARY);
});

Deno.test("parseSummaryJson: fenced JSON is unwrapped", () => {
  const fenced = "```json\n" + JSON.stringify(VALID_SUMMARY) + "\n```";
  const result = parseSummaryJson(fenced);
  assertEquals(result, VALID_SUMMARY);
});

Deno.test("parseSummaryJson: plain fence without language tag", () => {
  const fenced = "```\n" + JSON.stringify(VALID_SUMMARY) + "\n```";
  const result = parseSummaryJson(fenced);
  assertEquals(result, VALID_SUMMARY);
});

Deno.test("parseSummaryJson: broken JSON returns null", () => {
  assertEquals(parseSummaryJson("not json at all"), null);
});

Deno.test("parseSummaryJson: missing required field returns null", () => {
  const { tags: _tags, ...withoutTags } = VALID_SUMMARY;
  assertEquals(parseSummaryJson(JSON.stringify(withoutTags)), null);
});

Deno.test("parseSummaryJson: wrong field type returns null", () => {
  const broken = { ...VALID_SUMMARY, bullets_ru: "not an array" };
  assertEquals(parseSummaryJson(JSON.stringify(broken)), null);
});

Deno.test("parseSummaryJson: a legacy row with _en fields still parses fine (extra fields are simply ignored)", () => {
  // Task 35 Part A: a stored summary_json from before this task, or one
  // already merged with generateEnglishFields output, has _en fields — this
  // parser is only ever used on FRESH LLM output (which never includes
  // them), but it must not choke if they happen to be present.
  const withEn = { ...VALID_SUMMARY, title_en: "Title", tldr_en: "Tldr" };
  const result = parseSummaryJson(JSON.stringify(withEn));
  assertEquals(result, VALID_SUMMARY);
});

// --- Part B §2/§3: actionable schema diagnostics ---

Deno.test("parseSummaryJsonWithDiagnostics: valid input has no missing/wrong-type fields", () => {
  const { value, diagnostics } = parseSummaryJsonWithDiagnostics(JSON.stringify(VALID_SUMMARY));
  assertEquals(value, VALID_SUMMARY);
  assertEquals(diagnostics.missingFields, []);
  assertEquals(diagnostics.wrongTypeFields, []);
  assertEquals(diagnostics.endsWithBrace, true);
});

Deno.test("parseSummaryJsonWithDiagnostics: names each missing field", () => {
  const { tags: _tags, lang_original: _lang, ...partial } = VALID_SUMMARY;
  const { value, diagnostics } = parseSummaryJsonWithDiagnostics(JSON.stringify(partial));
  assertEquals(value, null);
  assertEquals(diagnostics.missingFields.includes("tags"), true);
  assertEquals(diagnostics.missingFields.includes("lang_original"), true);
  assertEquals(diagnostics.wrongTypeFields, []);
});

Deno.test("parseSummaryJsonWithDiagnostics: names each wrong-type field, distinguishing string vs array fields", () => {
  const broken = { ...VALID_SUMMARY, bullets_ru: "not an array", title_ru: 42 };
  const { value, diagnostics } = parseSummaryJsonWithDiagnostics(JSON.stringify(broken));
  assertEquals(value, null);
  assertEquals(diagnostics.wrongTypeFields.includes("bullets_ru"), true);
  assertEquals(diagnostics.wrongTypeFields.includes("title_ru"), true);
});

Deno.test("parseSummaryJsonWithDiagnostics: totally unparseable text reports every RU field missing, and endsWithBrace reflects the raw text", () => {
  const { value, diagnostics } = parseSummaryJsonWithDiagnostics('{"title_ru": "cut off mid');
  assertEquals(value, null);
  assertEquals(diagnostics.missingFields.length > 0, true);
  assertEquals(diagnostics.endsWithBrace, false);
  assertEquals(diagnostics.rawLength, '{"title_ru": "cut off mid'.length);
});

Deno.test("parseSummaryJsonWithDiagnostics: a non-object JSON value (e.g. a bare array) reports every field missing, not a crash", () => {
  const { value, diagnostics } = parseSummaryJsonWithDiagnostics("[1,2,3]");
  assertEquals(value, null);
  assertEquals(diagnostics.missingFields.length > 0, true);
});

Deno.test("renderSummaryMarkdown: formats tldr and bullets", () => {
  const md = renderSummaryMarkdown("Short summary.", ["First", "Second"]);
  assertEquals(md, "**TL;DR** Short summary.\n\n- First\n- Second");
});

Deno.test("deriveSummarySpec: the largest possible maxTokens (at the largest allowed target, 4000) times the 1.5x truncation-retry multiplier still fits under MAX_TRUNCATION_RETRY_TOKENS (8000) — the cap exists as a defensive ceiling, not one this repo's own numbers are expected to hit", () => {
  const largestMaxTokens = deriveSummarySpec(4000, "strict").maxTokens;
  assertEquals(Math.round(largestMaxTokens * 1.5) <= MAX_TRUNCATION_RETRY_TOKENS, true);
});

Deno.test("parseWorkersAiResult: plain string response", () => {
  assertEquals(parseWorkersAiResult(JSON.stringify(VALID_SUMMARY)), VALID_SUMMARY);
});

Deno.test("parseWorkersAiResult: { response: string } wrapper", () => {
  assertEquals(
    parseWorkersAiResult({ response: JSON.stringify(VALID_SUMMARY) }),
    VALID_SUMMARY,
  );
});

Deno.test("parseWorkersAiResult: { response: object } wrapper (json_schema honored)", () => {
  assertEquals(parseWorkersAiResult({ response: VALID_SUMMARY }), VALID_SUMMARY);
});

Deno.test("parseWorkersAiResult: bare object with no response wrapper", () => {
  assertEquals(parseWorkersAiResult(VALID_SUMMARY), VALID_SUMMARY);
});

Deno.test("parseWorkersAiResult: broken string returns null", () => {
  assertEquals(parseWorkersAiResult("not json"), null);
});

Deno.test("parseWorkersAiResult: object missing a required field returns null", () => {
  const { tags: _tags, ...withoutTags } = VALID_SUMMARY;
  assertEquals(parseWorkersAiResult({ response: withoutTags }), null);
});

Deno.test("parseWorkersAiResult: non-object, non-string results are null", () => {
  assertEquals(parseWorkersAiResult(null), null);
  assertEquals(parseWorkersAiResult(undefined), null);
  assertEquals(parseWorkersAiResult(42), null);
});

Deno.test("parseWorkersAiResultWithDiagnostics: an object response missing fields names them (rawLength/endsWithBrace computed from the re-serialized object)", () => {
  const { tags: _tags, ...withoutTags } = VALID_SUMMARY;
  const { value, diagnostics } = parseWorkersAiResultWithDiagnostics({ response: withoutTags });
  assertEquals(value, null);
  assertEquals(diagnostics.missingFields.includes("tags"), true);
  assertEquals(diagnostics.endsWithBrace, true);
});

function neverResolves<T>(): Promise<T> {
  return new Promise<T>(() => {});
}

Deno.test("withTimeout: resolves with the inner promise's value when it settles first", async () => {
  const result = await withTimeout(Promise.resolve("done"), 50, "should not fire");
  assertEquals(result, "done");
});

Deno.test("withTimeout: rejects with the inner promise's error when it rejects first", async () => {
  await assertRejects(
    () => withTimeout(Promise.reject(new Error("inner failure")), 50, "should not fire"),
    Error,
    "inner failure",
  );
});

Deno.test("withTimeout: rejects with the given message once ms elapses without the inner promise settling", async () => {
  await assertRejects(
    () => withTimeout(neverResolves(), 10, "timed out after 10ms"),
    Error,
    "timed out after 10ms",
  );
});

Deno.test("withTimeout: a fast inner promise wins even when the race is close", async () => {
  const fast = new Promise<string>((resolve) => setTimeout(() => resolve("fast"), 5));
  const result = await withTimeout(fast, 200, "should not fire");
  assertEquals(result, "fast");
});

// --- Timeout wiring at each call site — simulate what a real timeout
// produces (an AbortError for fetch, the withTimeout message for the AI
// binding) without waiting out the real 45s. ---

function makeValidSummary(overrides: Partial<SummaryJson> = {}): SummaryJson {
  return { ...VALID_SUMMARY, ...overrides };
}

Deno.test("validateSummary: a well-formed summary passes with no violations", () => {
  const result = validateSummary(makeValidSummary());
  assertEquals(result.ok, true);
});

Deno.test("validateSummary: null (shape failure), no diagnostics -> the generic fallback message (direct-unit-test-only path)", () => {
  const result = validateSummary(null);
  assertEquals(result.ok, false);
  if (!result.ok) {
    assertEquals(result.violations, ["response did not match the required JSON schema"]);
  }
});

Deno.test("validateSummary: null (shape failure) WITH diagnostics reports the specific fields and logs 'summarize_schema_mismatch'", () => {
  const original = console.warn;
  const logs: unknown[][] = [];
  console.warn = (...args: unknown[]) => logs.push(args);
  try {
    const result = validateSummary(null, DEFAULT_STRICT_SPEC, {
      missingFields: ["tags"],
      wrongTypeFields: ["bullets_ru"],
      rawLength: 42,
      endsWithBrace: true,
      stopReason: "end_turn",
    });
    assertEquals(result.ok, false);
    if (!result.ok) {
      assertEquals(result.violations, ["schema: missing tags; bullets_ru is not an array"]);
    }
    const parsed = logs.map((args) => JSON.parse(String(args[0])));
    const mismatchLog = parsed.find((l) => l.event === "summarize_schema_mismatch");
    assertEquals(mismatchLog?.missingFields, ["tags"]);
    assertEquals(mismatchLog?.wrongTypeFields, ["bullets_ru"]);
    assertEquals(mismatchLog?.stopReason, "end_turn");
  } finally {
    console.warn = original;
  }
});

Deno.test("validateSummary: empty title is a violation", () => {
  const result = validateSummary(makeValidSummary({ title_ru: "" }));
  assertEquals(result.ok, false);
  if (!result.ok) assertEquals(result.violations.some((v) => v.includes("title_ru")), true);
});

Deno.test("validateSummary: title over 120 chars is a violation", () => {
  const result = validateSummary(makeValidSummary({ title_ru: "x".repeat(121) }));
  assertEquals(result.ok, false);
  if (!result.ok) {
    assertEquals(
      result.violations.some((v) => v.includes("title_ru") && v.includes("120")),
      true,
    );
  }
});

Deno.test("validateSummary: title at exactly 120 chars is fine (boundary)", () => {
  const result = validateSummary(makeValidSummary({ title_ru: "x".repeat(120) }));
  assertEquals(result.ok, true);
});

Deno.test("validateSummary: tldr under the default STRICT minimum (150 chars) is a violation", () => {
  const result = validateSummary(makeValidSummary({ tldr_ru: "Слишком коротко." }));
  assertEquals(result.ok, false);
  if (!result.ok) {
    assertEquals(
      result.violations.some((v) => v.includes("tldr_ru") && v.includes("150")),
      true,
    );
  }
});

Deno.test("validateSummary: tldr at exactly 150 chars is fine, 149 is a violation (boundary)", () => {
  const at150 = validateSummary(makeValidSummary({ tldr_ru: "x".repeat(150) }));
  assertEquals(at150.ok, true);
  const at149 = validateSummary(makeValidSummary({ tldr_ru: "x".repeat(149) }));
  assertEquals(at149.ok, false);
});

Deno.test("validateSummary: fewer than 4 bullets is a violation", () => {
  const result = validateSummary(
    makeValidSummary({
      bullets_ru: [
        "Один пункт длиннее сорока символов для проверки.",
        "Второй пункт тоже достаточно длинный для правил.",
      ],
    }),
  );
  assertEquals(result.ok, false);
  if (!result.ok) {
    assertEquals(result.violations.some((v) => v.includes("bullets_ru") && v.includes("4")), true);
  }
});

Deno.test("validateSummary: more than 7 bullets is a violation", () => {
  const bullets = Array.from(
    { length: 8 },
    (_, i) => `Пункт номер ${i} с вполне достаточной длиной текста для проверки.`,
  );
  const result = validateSummary(makeValidSummary({ bullets_ru: bullets }));
  assertEquals(result.ok, false);
  if (!result.ok) {
    assertEquals(result.violations.some((v) => v.includes("bullets_ru") && v.includes("7")), true);
  }
});

Deno.test("validateSummary: exactly 4 and exactly 7 bullets are both fine (boundaries)", () => {
  const four = validateSummary(
    makeValidSummary({
      bullets_ru: [
        "Первый конкретный факт представлен для читателя тут.",
        "Второй конкретный факт представлен для читателя тут.",
        "Третий конкретный факт представлен для читателя тут.",
        "Четвёртый конкретный факт представлен для читателя.",
      ],
    }),
  );
  assertEquals(four.ok, true, JSON.stringify(!four.ok ? four.violations : []));

  const seven = validateSummary(
    makeValidSummary({
      bullets_ru: Array.from(
        { length: 7 },
        (_, i) => `Конкретный факт номер ${i} в списке для быстрого просмотра читателем.`,
      ),
    }),
  );
  assertEquals(seven.ok, true, JSON.stringify(!seven.ok ? seven.violations : []));
});

Deno.test("validateSummary: a bullet under 40 chars is a violation", () => {
  const result = validateSummary(
    makeValidSummary({
      bullets_ru: [
        "Слишком коротко.",
        "Второй конкретный факт представлен для читателя тут.",
        "Третий конкретный факт представлен для читателя тут.",
        "Четвёртый конкретный факт представлен для читателя.",
      ],
    }),
  );
  assertEquals(result.ok, false);
  if (!result.ok) {
    assertEquals(
      result.violations.some((v) => v.includes("bullets_ru[0]") && v.includes("40")),
      true,
    );
  }
});

Deno.test("validateSummary: a bullet moderately over the 220-char soft max (221-330) PASSES, not a violation", () => {
  // Task 19 Part A: moderate overshoot no longer fails validation — only
  // undershoot is a real quality problem. 221 clears the soft max (220) but
  // stays within the hard max (330).
  const result = validateSummary(
    makeValidSummary({
      bullets_ru: [
        "x".repeat(221),
        "Второй конкретный факт представлен для читателя тут.",
        "Третий конкретный факт представлен для читателя тут.",
        "Четвёртый конкретный факт представлен для читателя.",
      ],
    }),
  );
  assertEquals(result.ok, true, JSON.stringify(!result.ok ? result.violations : []));
});

Deno.test("validateSummary: a bullet over the 330-char hard max (220 * 1.5) is a violation", () => {
  const result = validateSummary(
    makeValidSummary({
      bullets_ru: [
        "x".repeat(331),
        "Второй конкретный факт представлен для читателя тут.",
        "Третий конкретный факт представлен для читателя тут.",
        "Четвёртый конкретный факт представлен для читателя.",
      ],
    }),
  );
  assertEquals(result.ok, false);
  if (!result.ok) {
    assertEquals(
      result.violations.some((v) => v.includes("bullets_ru[0]") && v.includes("330")),
      true,
    );
  }
});

Deno.test("validateSummary: a bullet duplicating the tldr (>=80% word overlap) is a violation, unless repair can drop it", () => {
  const tldr =
    "The company is raising its subscription price from five dollars to eight dollars a month starting soon, according to a statement released to reporters on Tuesday afternoon this week.";
  const duplicateBullet =
    "The company is raising its subscription price from five dollars to eight.";
  // Exactly at STRICT's minimum (4) with one duplicate — dropping it would
  // underflow, so repair gives up and the violation is reported as before.
  const result = validateSummary(
    makeValidSummary({
      tldr_ru: tldr,
      bullets_ru: [
        duplicateBullet,
        "Второй конкретный факт представлен для читателя тут.",
        "Третий конкретный факт представлен для читателя тут.",
        "Четвёртый конкретный факт представлен для читателя.",
      ],
    }),
  );
  assertEquals(result.ok, false);
  if (!result.ok) {
    assertEquals(
      result.violations.some((v) => v.includes("bullets_ru[0]") && v.includes("duplicates")),
      true,
    );
  }
});

Deno.test("validateSummary: a bullet sharing only a few words with the tldr is NOT flagged as a duplicate", () => {
  const result = validateSummary(makeValidSummary());
  assertEquals(result.ok, true, JSON.stringify(!result.ok ? result.violations : []));
});

// --- Task 34 Part A: deterministic bullet repair (repairDuplicateBullets) ---
// See summarize.ts's doc comment on repairDuplicateBullets for the full
// history/rationale: prompt-level enforcement of this nit isn't achievable,
// so it's fixed deterministically instead of failing an otherwise-correct
// summary.

Deno.test("repairDuplicateBullets: no duplicates -> unchanged, not repaired", () => {
  const bullets = [
    "First distinct fact about the story with its own vocabulary.",
    "Second distinct fact about the story with its own vocabulary.",
  ];
  const result = repairDuplicateBullets(bullets, "An unrelated tldr sentence entirely.", 2);
  assertEquals(result, { bullets, droppedIndexes: [], repaired: false });
});

Deno.test("repairDuplicateBullets: drops a duplicate and keeps first-occurrence order when the remaining count meets the minimum", () => {
  const tldr =
    "The company is raising its subscription price from five dollars to eight dollars a month starting soon.";
  const duplicate = "The company is raising its subscription price from five dollars to eight.";
  const bullets = [
    "First distinct fact about servers and infrastructure spending growth.",
    duplicate,
    "Third distinct fact about small business customer concerns raised.",
    "Fourth distinct fact about competitor pricing moves this year.",
    "Fifth distinct fact about annual plan renewal timing details.",
  ];
  const result = repairDuplicateBullets(bullets, tldr, 4);
  assertEquals(result.repaired, true);
  assertEquals(result.droppedIndexes, [1]);
  assertEquals(result.bullets, [bullets[0], bullets[2], bullets[3], bullets[4]]);
});

Deno.test("repairDuplicateBullets: drops MULTIPLE duplicates, preserving the order of survivors", () => {
  const tldr =
    "The company is raising its subscription price from five dollars to eight dollars a month starting soon.";
  const duplicate = "The company is raising its subscription price from five dollars to eight.";
  const bullets = [
    duplicate,
    "First distinct fact about servers and infrastructure spending growth.",
    duplicate,
    "Second distinct fact about small business customer concerns raised.",
  ];
  const result = repairDuplicateBullets(bullets, tldr, 2);
  assertEquals(result.repaired, true);
  assertEquals(result.droppedIndexes, [0, 2]);
  assertEquals(result.bullets, [bullets[1], bullets[3]]);
});

Deno.test("repairDuplicateBullets: gives up and returns the ORIGINAL bullets when dropping would go under the minimum", () => {
  const tldr =
    "The company is raising its subscription price from five dollars to eight dollars a month starting soon.";
  const duplicate = "The company is raising its subscription price from five dollars to eight.";
  const bullets = [
    "First distinct fact about servers and infrastructure spending growth.",
    duplicate,
    "Third distinct fact about small business customer concerns raised.",
  ];
  // Dropping the one duplicate would leave 2, below the minimum of 3.
  const result = repairDuplicateBullets(bullets, tldr, 3);
  assertEquals(result, { bullets, droppedIndexes: [], repaired: false });
});

Deno.test("validateSummary: a repairable duplicate is dropped silently, summary PASSES with the trimmed bullet list", () => {
  const original = console.log;
  const logs: unknown[][] = [];
  console.log = (...args: unknown[]) => logs.push(args);
  try {
    const tldr = VALID_SUMMARY.tldr_ru;
    const duplicate = tldr.slice(0, 90); // well over the 80% overlap threshold
    const fiveBullets = [...VALID_SUMMARY.bullets_ru, duplicate]; // 4 genuinely distinct bullets + 1 dup
    const result = validateSummary(makeValidSummary({ bullets_ru: fiveBullets }));
    assertEquals(result.ok, true, JSON.stringify(!result.ok ? result.violations : []));
    if (result.ok) {
      assertEquals(result.value.bullets_ru, VALID_SUMMARY.bullets_ru);
      assertEquals(result.value.bullets_ru.length, 4);
    }

    const parsed = logs.map((args) => JSON.parse(String(args[0])));
    const repairLog = parsed.find((l) => l.event === "summary_repaired");
    assertEquals(repairLog?.field, "bullets_ru");
    assertEquals(repairLog?.droppedIndexes, [4]);
    assertEquals(repairLog?.remaining, 4);
  } finally {
    console.log = original;
  }
});

Deno.test("validateSummary: an UNREPAIRABLE duplicate (dropping would underflow the minimum) still reports the violation, unchanged from before this task", () => {
  // Exactly at the minimum (4) with one duplicate — dropping it would leave
  // 3, below STRICT's minBullets of 4 — repair must give up.
  const tldr = VALID_SUMMARY.tldr_ru;
  const duplicate = tldr.slice(0, 90);
  const result = validateSummary(
    makeValidSummary({
      bullets_ru: [
        VALID_SUMMARY.bullets_ru[0],
        VALID_SUMMARY.bullets_ru[1],
        VALID_SUMMARY.bullets_ru[2],
        duplicate,
      ],
    }),
  );
  assertEquals(result.ok, false);
  if (!result.ok) {
    assertEquals(
      result.violations.some((v) => v.includes("bullets_ru[3]") && v.includes("duplicates")),
      true,
    );
  }
});

// --- validateSummary: body paragraph rules ---

Deno.test("validateSummary: fewer than 2 body paragraphs is a violation", () => {
  const result = validateSummary(makeValidSummary({ body_ru: [VALID_SUMMARY.body_ru[0]] }));
  assertEquals(result.ok, false);
  if (!result.ok) {
    assertEquals(result.violations.some((v) => v.includes("body_ru") && v.includes("2")), true);
  }
});

Deno.test("validateSummary: more than 2 body paragraphs is a violation (default STRICT max at the 800 target)", () => {
  const paragraph = "x".repeat(400);
  const result = validateSummary(
    makeValidSummary({ body_ru: [paragraph, paragraph, paragraph] }),
  );
  assertEquals(result.ok, false);
  if (!result.ok) {
    assertEquals(result.violations.some((v) => v.includes("body_ru") && v.includes("2")), true);
  }
});

Deno.test("validateSummary: exactly 2 body paragraphs is fine, 3 is a violation (boundary; STRICT's tier at the 800 target is fixed at 2)", () => {
  const paragraph = (n: number) =>
    `Paragraph number ${n} with enough distinct words of its own to clear the minimum ` +
    `paragraph length threshold and avoid tripping the tldr-overlap duplicate check by ` +
    `bringing in genuinely new vocabulary that the short tldr sentence never mentions at all, ` +
    `padded out with a bit more filler text here so the whole thing comfortably clears the ` +
    `default minimum paragraph length with real headroom to spare for this boundary test case.`;

  const two = validateSummary(makeValidSummary({ body_ru: [paragraph(1), paragraph(2)] }));
  assertEquals(two.ok, true, JSON.stringify(!two.ok ? two.violations : []));

  const three = validateSummary(
    makeValidSummary({ body_ru: [paragraph(1), paragraph(2), paragraph(3)] }),
  );
  assertEquals(three.ok, false, JSON.stringify(three.ok ? "unexpectedly passed" : []));
});

Deno.test("validateSummary: a body paragraph under the default STRICT minimum (250 chars) is a violation", () => {
  const short = VALID_SUMMARY.body_ru[0].slice(0, 100);
  const result = validateSummary(
    makeValidSummary({ body_ru: [short, VALID_SUMMARY.body_ru[1]] }),
  );
  assertEquals(result.ok, false);
  if (!result.ok) {
    assertEquals(
      result.violations.some((v) => v.includes("body_ru[0]") && v.includes("250")),
      true,
    );
  }
});

Deno.test("validateSummary: a body paragraph moderately over the default STRICT soft max (640 at the 800 target) PASSES, not a violation", () => {
  // Task 19 Part A: the live incident this fixes — 854 chars failed outright
  // against the pre-Task-19 hard ceiling. At the new 800 default the soft
  // max is 640, but moderate overshoot up to the hard max (640 * 1.5 = 960)
  // still doesn't fail — 854 remains a real, still-relevant regression case.
  const moderatelyLong = "x".repeat(854);
  const result = validateSummary(
    makeValidSummary({ body_ru: [moderatelyLong, VALID_SUMMARY.body_ru[1]] }),
  );
  assertEquals(result.ok, true, JSON.stringify(!result.ok ? result.violations : []));
});

Deno.test("validateSummary: a body paragraph over the default STRICT hard maximum (960 = 640 * 1.5 at the 800 target) is a violation", () => {
  const tooLong = "x".repeat(961);
  const result = validateSummary(
    makeValidSummary({ body_ru: [tooLong, VALID_SUMMARY.body_ru[1]] }),
  );
  assertEquals(result.ok, false);
  if (!result.ok) {
    assertEquals(
      result.violations.some((v) =>
        v.includes("body_ru[0]") && v.includes("extremely long") && v.includes("960")
      ),
      true,
    );
  }
});

Deno.test("validateSummary: a body paragraph duplicating the tldr (>=80% word overlap) is a violation", () => {
  const tldr =
    "The company is raising its subscription price from five dollars to eight dollars a month starting soon, according to a statement released to reporters on Tuesday afternoon this week.";
  // Same words as the tldr, padded past 300 chars with filler that repeats
  // short (<=2 char) tokens the overlap heuristic ignores, so the overlap
  // ratio over the counted words stays >=80%.
  const duplicateParagraph = `${tldr} ${tldr}`.slice(0, 380);
  const result = validateSummary(
    makeValidSummary({
      tldr_ru: tldr,
      body_ru: [duplicateParagraph, VALID_SUMMARY.body_ru[1]],
    }),
  );
  assertEquals(result.ok, false);
  if (!result.ok) {
    assertEquals(
      result.violations.some((v) => v.includes("body_ru[0]") && v.includes("duplicates")),
      true,
    );
  }
});

Deno.test("validateSummary: zero tags is a violation", () => {
  const result = validateSummary(makeValidSummary({ tags: [] }));
  assertEquals(result.ok, false);
  if (!result.ok) assertEquals(result.violations.some((v) => v.includes("tags")), true);
});

Deno.test("validateSummary: more than 6 tags is a violation", () => {
  const result = validateSummary(makeValidSummary({ tags: ["a", "b", "c", "d", "e", "f", "g"] }));
  assertEquals(result.ok, false);
  if (!result.ok) assertEquals(result.violations.some((v) => v.includes("tags")), true);
});

Deno.test("validateSummary: malformed tags are dropped without rejecting the draft", () => {
  const result = validateSummary(
    makeValidSummary({ tags: ["marvel", "comics м", "lang_original м"] }),
  );
  assertEquals(result.ok && result.value.tags, ["marvel"]);
});

Deno.test("validateSummary: a draft with only malformed tags is rejected", () => {
  const result = validateSummary(makeValidSummary({ tags: ["comics м", "lang_original"] }));
  assertEquals(result.ok, false);
  if (!result.ok) assertEquals(result.violations.some((v) => v.includes("tags")), true);
});

Deno.test("validateSummary: 1 and 6 tags are both fine (boundaries)", () => {
  assertEquals(validateSummary(makeValidSummary({ tags: ["one"] })).ok, true);
  assertEquals(
    validateSummary(makeValidSummary({ tags: ["a", "b", "c", "d", "e", "f"] })).ok,
    true,
  );
});

Deno.test("validateSummary: RELAXED spec lowers the tldr bar relative to STRICT (same default target)", () => {
  // 130 chars: fails STRICT's default 150-char floor but clears RELAXED's 113.
  const midLengthTldr = "x".repeat(130);
  const summary = makeValidSummary({ tldr_ru: midLengthTldr });
  assertEquals(validateSummary(summary, DEFAULT_STRICT_SPEC).ok, false);
  assertEquals(validateSummary(summary, DEFAULT_RELAXED_SPEC).ok, true);
});

Deno.test("validateSummary: defaults to the default-target STRICT spec when omitted", () => {
  const midLengthTldr = "x".repeat(130);
  const summary = makeValidSummary({ tldr_ru: midLengthTldr });
  assertEquals(validateSummary(summary).ok, validateSummary(summary, DEFAULT_STRICT_SPEC).ok);
});

// --- RELAXED spec boundaries (workers-ai), at the default 800-char target ---

Deno.test("validateSummary (RELAXED): tldr at exactly 113 chars is fine, 112 is a violation (boundary)", () => {
  const at113 = validateSummary(
    makeValidSummary({ tldr_ru: "x".repeat(113) }),
    DEFAULT_RELAXED_SPEC,
  );
  assertEquals(at113.ok, true);

  const at112 = validateSummary(
    makeValidSummary({ tldr_ru: "x".repeat(112) }),
    DEFAULT_RELAXED_SPEC,
  );
  assertEquals(at112.ok, false);
});

Deno.test("validateSummary (RELAXED): 3 bullets is fine, 2 is a violation (boundary)", () => {
  const threeBullets = validateSummary(
    makeValidSummary({ bullets_ru: VALID_SUMMARY.bullets_ru.slice(0, 3) }),
    DEFAULT_RELAXED_SPEC,
  );
  assertEquals(threeBullets.ok, true);

  const twoBullets = validateSummary(
    makeValidSummary({ bullets_ru: VALID_SUMMARY.bullets_ru.slice(0, 2) }),
    DEFAULT_RELAXED_SPEC,
  );
  assertEquals(twoBullets.ok, false);
});

Deno.test("validateSummary (RELAXED): a 30-char bullet is fine, 29 chars is a violation (boundary)", () => {
  const thirty = validateSummary(
    makeValidSummary({ bullets_ru: ["x".repeat(30), ...VALID_SUMMARY.bullets_ru.slice(1)] }),
    DEFAULT_RELAXED_SPEC,
  );
  assertEquals(thirty.ok, true);

  const twentyNine = validateSummary(
    makeValidSummary({ bullets_ru: ["x".repeat(29), ...VALID_SUMMARY.bullets_ru.slice(1)] }),
    DEFAULT_RELAXED_SPEC,
  );
  assertEquals(twentyNine.ok, false);
});

Deno.test("validateSummary (RELAXED): 3 body paragraphs is fine, 4 is a violation (boundary; RELAXED gets one more paragraph of headroom than STRICT at this target)", () => {
  const paragraph = (n: number) =>
    `Paragraph number ${n} with enough distinct filler content padded out well past the default ` +
    "target minimum paragraph length so this boundary test isn't accidentally failing on length instead of count.";
  const three = validateSummary(
    makeValidSummary({ body_ru: [paragraph(1), paragraph(2), paragraph(3)] }),
    DEFAULT_RELAXED_SPEC,
  );
  assertEquals(three.ok, true, JSON.stringify(!three.ok ? three.violations : []));

  const four = validateSummary(
    makeValidSummary({ body_ru: [paragraph(1), paragraph(2), paragraph(3), paragraph(4)] }),
    DEFAULT_RELAXED_SPEC,
  );
  assertEquals(four.ok, false);
});

Deno.test("validateSummary: RELAXED is genuinely more permissive than STRICT at every target — lower floor, wider paragraph range", () => {
  for (const target of [400, 800, 1200, 2000, 4000] as const) {
    const strict = deriveSummarySpec(target, "strict");
    const relaxed = deriveSummarySpec(target, "relaxed");
    assertEquals(relaxed.minParagraphChars < strict.minParagraphChars, true, `target=${target}`);
    assertEquals(relaxed.minBodyParagraphs, strict.minBodyParagraphs, `target=${target}`);
    assertEquals(relaxed.maxBodyParagraphs, strict.maxBodyParagraphs + 1, `target=${target}`);
  }
});

Deno.test("validateSummary: a paragraph sample that the OLD RELAXED profile passed (240-290 chars x3) passes the NEW RELAXED profile at the default target", () => {
  const paragraphs = [241, 265, 287].map((len, i) =>
    `Paragraph ${i} content padded to an exact test length. `.padEnd(len, "x")
  );
  const result = validateSummary(makeValidSummary({ body_ru: paragraphs }), DEFAULT_RELAXED_SPEC);
  assertEquals(result.ok, true, JSON.stringify(!result.ok ? result.violations : []));
});

Deno.test("validateSummary: multiple simultaneous violations are all reported, not just the first", () => {
  const result = validateSummary(
    makeValidSummary({ title_ru: "", tags: [], bullets_ru: ["short"] }),
  );
  assertEquals(result.ok, false);
  if (!result.ok) {
    assertEquals(result.violations.length >= 3, true);
  }
});

Deno.test("validateSummary: the prompt's own few-shot example passes STRICT at the default target (guards against prompt/validator drift)", () => {
  const result = validateSummary(FEW_SHOT_EXAMPLE_SUMMARY, DEFAULT_STRICT_SPEC);
  assertEquals(result.ok, true, JSON.stringify(!result.ok ? result.violations : []));
});

Deno.test("validateSummary: the prompt's own few-shot example ALSO passes RELAXED at the default target (same example serves both tiers)", () => {
  const result = validateSummary(FEW_SHOT_EXAMPLE_SUMMARY, DEFAULT_RELAXED_SPEC);
  assertEquals(result.ok, true, JSON.stringify(!result.ok ? result.violations : []));
});

// --- Prompt parameterization: no drift between the prompt text and the spec it was built from ---

Deno.test("buildSystemPrompt: RU-only — no _en fields mentioned anywhere in the schema/instructions (Task 35 Part A)", () => {
  const prompt = buildSystemPrompt(DEFAULT_STRICT_SPEC);
  assertEquals(prompt.includes("title_en"), false);
  assertEquals(prompt.includes("tldr_en"), false);
  assertEquals(prompt.includes("body_en"), false);
  assertEquals(prompt.includes("bullets_en"), false);
  assertEquals(
    prompt.includes(
      '{"title_ru": string, "tldr_ru": string, "body_ru": string[], "bullets_ru": string[], "tags": string[], "lang_original": string}',
    ),
    true,
  );
});

Deno.test("buildSystemPrompt: the deals-tag instruction also covers buying-guide/roundup content, not just discounts", () => {
  const prompt = buildSystemPrompt(DEFAULT_STRICT_SPEC);
  assertEquals(prompt.includes('include "deals" among the tags'), true);
  assertEquals(prompt.includes("shopping buying-guide"), true);
  assertEquals(prompt.includes("several products compared side by side with prices"), true);
});

Deno.test("buildSystemPrompt: STRICT prompt at the default target states the spec's own numbers", () => {
  const prompt = buildSystemPrompt(DEFAULT_STRICT_SPEC);
  assertEquals(prompt.includes("at least 150 characters"), true);
  assertEquals(prompt.includes("2-2 self-contained"), true);
  assertEquals(prompt.includes("between 250 and 640"), true);
  assertEquals(prompt.includes("aim for 300-500"), true);
  assertEquals(prompt.includes("~800 characters across all paragraphs"), true);
  assertEquals(prompt.includes("4-7 items"), true);
  assertEquals(prompt.includes("40-220 characters each"), true);
});

Deno.test("buildSystemPrompt: bullets section states the NEW-specifics contrast rule with a BAD/GOOD micro-example", () => {
  const prompt = buildSystemPrompt(DEFAULT_STRICT_SPEC);
  assertEquals(prompt.includes("Bullets MUST add NEW specifics not already in the TL;DR"), true);
  assertEquals(prompt.includes("NEVER restate the TL;DR in different"), true);
  assertEquals(prompt.includes("BAD bullet:"), true);
  assertEquals(prompt.includes("GOOD bullet:"), true);
});

Deno.test("buildSystemPrompt: RELAXED prompt at the default target states RELAXED's own tldr/bullet numbers, not STRICT's", () => {
  const prompt = buildSystemPrompt(DEFAULT_RELAXED_SPEC);
  assertEquals(prompt.includes("at least 113 characters"), true);
  assertEquals(prompt.includes("3-7 items"), true);
  assertEquals(prompt.includes("30-220 characters each"), true);
  assertEquals(prompt.includes("at least 150 characters"), false);
  assertEquals(prompt.includes("4-7 items"), false);
});

Deno.test("buildSystemPrompt: a custom spec's numbers all flow into the rendered text (no hardcoded fallback)", () => {
  const custom: SummarySpec = {
    profileKind: "strict",
    targetTotalChars: 4321,
    minBodyParagraphs: 5,
    maxBodyParagraphs: 6,
    paragraphTargetLow: 111,
    paragraphTargetHigh: 222,
    minParagraphChars: 333,
    softMaxParagraphChars: 444,
    hardMaxParagraphChars: 666,
    minTldrChars: 555,
    minBullets: 6,
    maxBullets: 8,
    minBulletChars: 77,
    softMaxBulletChars: 888,
    hardMaxBulletChars: 1332,
    maxTokens: 5555,
  };
  const prompt = buildSystemPrompt(custom);
  assertEquals(prompt.includes("at least 555 characters"), true);
  assertEquals(prompt.includes("5-6 self-contained"), true);
  assertEquals(prompt.includes("between 333 and 444"), true);
  assertEquals(prompt.includes("aim for 111-222"), true);
  assertEquals(prompt.includes("~4321 characters across all paragraphs"), true);
  assertEquals(prompt.includes("6-8 items"), true);
  assertEquals(prompt.includes("77-888 characters each"), true);
});

Deno.test("buildEnglishSystemPrompt: RU-only fields never appear, and states this is an INDEPENDENT edition, not a translation", () => {
  const prompt = buildEnglishSystemPrompt(DEFAULT_STRICT_SPEC);
  assertEquals(prompt.includes("title_ru"), false);
  assertEquals(prompt.includes("tldr_ru"), false);
  assertEquals(
    prompt.includes(
      '{"title_en": string, "tldr_en": string, "body_en": string[], "bullets_en": string[]}',
    ),
    true,
  );
  assertEquals(prompt.toLowerCase().includes("do not translate"), true);
});

Deno.test("buildEnglishSystemPrompt: states the spec's own numbers, same source of truth as the RU prompt", () => {
  const prompt = buildEnglishSystemPrompt(DEFAULT_STRICT_SPEC);
  assertEquals(prompt.includes("at least 150 characters"), true);
  assertEquals(prompt.includes("4-7 items"), true);
  assertEquals(prompt.includes("40-220 characters each"), true);
});

// --- Profile selection is fixed per summarize function, not a caller option ---

// --- deriveSummarySpec: single source of truth for both the prompt's sizing
// block and validateSummary()'s hard bounds ---

const TEST_TARGETS = [400, 800, 1200, 2000, 4000] as const;

Deno.test("deriveSummarySpec: paragraph/tldr/max_tokens numbers are monotonically non-decreasing as the target grows (both profiles)", () => {
  for (const profileKind of ["strict", "relaxed"] as const) {
    let prevMaxParagraph = 0;
    let prevTldr = 0;
    let prevMaxTokens = 0;
    for (const target of TEST_TARGETS) {
      const spec = deriveSummarySpec(target, profileKind);
      assertEquals(
        spec.softMaxParagraphChars >= prevMaxParagraph,
        true,
        `${profileKind}@${target}`,
      );
      assertEquals(spec.minTldrChars >= prevTldr, true, `${profileKind}@${target}`);
      assertEquals(spec.maxTokens >= prevMaxTokens, true, `${profileKind}@${target}`);
      prevMaxParagraph = spec.softMaxParagraphChars;
      prevTldr = spec.minTldrChars;
      prevMaxTokens = spec.maxTokens;
    }
  }
});

Deno.test("deriveSummarySpec: minParagraphChars <= softMaxParagraphChars and the target band sits at/under the hard ceiling, for every target x profile", () => {
  for (const profileKind of ["strict", "relaxed"] as const) {
    for (const target of TEST_TARGETS) {
      const spec = deriveSummarySpec(target, profileKind);
      assertEquals(
        spec.minParagraphChars <= spec.softMaxParagraphChars,
        true,
        `${profileKind}@${target}`,
      );
      assertEquals(
        spec.paragraphTargetHigh <= spec.softMaxParagraphChars,
        true,
        `${profileKind}@${target}`,
      );
      assertEquals(
        spec.paragraphTargetLow <= spec.paragraphTargetHigh,
        true,
        `${profileKind}@${target}`,
      );
    }
  }
});

Deno.test("deriveSummarySpec: STRICT's 250-char paragraph floor binds only at the smallest allowed target (400) — an accepted edge case, see docs/architecture.md", () => {
  const spec400 = deriveSummarySpec(400, "strict");
  assertEquals(spec400.minParagraphChars, 250);
  assertEquals(spec400.paragraphTargetLow, 150);
  assertEquals(spec400.minParagraphChars > spec400.paragraphTargetLow, true);

  for (const target of [800, 1200, 2000, 4000] as const) {
    const spec = deriveSummarySpec(target, "strict");
    assertEquals(spec.minParagraphChars <= spec.paragraphTargetLow, true, `strict@${target}`);
  }
});

Deno.test("deriveSummarySpec: tldr floor clamp (150) and cap (350) both apply on the STRICT side", () => {
  assertEquals(deriveSummarySpec(400, "strict").minTldrChars, 150);
  assertEquals(deriveSummarySpec(4000, "strict").minTldrChars, 350);
});

Deno.test("deriveSummarySpec: RELAXED's tldr minimum is always 75% of STRICT's, at every target", () => {
  for (const target of TEST_TARGETS) {
    const strict = deriveSummarySpec(target, "strict");
    const relaxed = deriveSummarySpec(target, "relaxed");
    assertEquals(relaxed.minTldrChars, Math.round(strict.minTldrChars * 0.75), `target=${target}`);
  }
});

// --- Task 35 Part A §2: the recomputed RU-only max_tokens formula ---

Deno.test("deriveSummarySpec: max_tokens is clamped to [1500, 5000] regardless of target (RU-only formula, Task 35)", () => {
  assertEquals(deriveSummarySpec(400, "strict").maxTokens >= 1500, true);
  assertEquals(deriveSummarySpec(400, "strict").maxTokens <= 5000, true);
  assertEquals(deriveSummarySpec(4000, "strict").maxTokens <= 5000, true);
});

Deno.test("deriveSummarySpec: max_tokens is profile-independent (same RU-only formula for strict and relaxed, as before this task)", () => {
  for (const target of TEST_TARGETS) {
    assertEquals(
      deriveSummarySpec(target, "strict").maxTokens,
      deriveSummarySpec(target, "relaxed").maxTokens,
      `target=${target}`,
    );
  }
});

Deno.test("deriveSummarySpec: the exact RU-only max_tokens values at the 4 documented targets (400/800/1200/2000, see docs/architecture.md / summarize.ts's computeMaxTokens doc comment)", () => {
  assertEquals(deriveSummarySpec(400, "strict").maxTokens, 1954);
  assertEquals(deriveSummarySpec(800, "strict").maxTokens, 2266);
  assertEquals(deriveSummarySpec(1200, "strict").maxTokens, 2579);
  assertEquals(deriveSummarySpec(2000, "strict").maxTokens, 3204);
});

Deno.test("deriveSummarySpec: the exact spec table for the required test targets, both profiles (documents the derivation)", () => {
  const expected: Record<number, { strict: Partial<SummarySpec>; relaxed: Partial<SummarySpec> }> =
    {
      400: {
        strict: {
          minParagraphChars: 250,
          softMaxParagraphChars: 320,
          hardMaxParagraphChars: 480,
          minTldrChars: 150,
          minBodyParagraphs: 2,
          maxBodyParagraphs: 2,
        },
        relaxed: {
          minParagraphChars: 120,
          softMaxParagraphChars: 157,
          hardMaxParagraphChars: 236,
          minTldrChars: 113,
          minBodyParagraphs: 2,
          maxBodyParagraphs: 3,
        },
      },
      800: {
        strict: {
          minParagraphChars: 250,
          softMaxParagraphChars: 640,
          hardMaxParagraphChars: 960,
          minTldrChars: 150,
          minBodyParagraphs: 2,
          maxBodyParagraphs: 2,
        },
        relaxed: {
          minParagraphChars: 120,
          softMaxParagraphChars: 314,
          hardMaxParagraphChars: 471,
          minTldrChars: 113,
          minBodyParagraphs: 2,
          maxBodyParagraphs: 3,
        },
      },
      1200: {
        strict: {
          minParagraphChars: 288,
          softMaxParagraphChars: 768,
          hardMaxParagraphChars: 1152,
          minTldrChars: 180,
          minBodyParagraphs: 2,
          maxBodyParagraphs: 3,
        },
        relaxed: {
          minParagraphChars: 126,
          softMaxParagraphChars: 392,
          hardMaxParagraphChars: 588,
          minTldrChars: 135,
          minBodyParagraphs: 2,
          maxBodyParagraphs: 4,
        },
      },
      2000: {
        strict: {
          minParagraphChars: 480,
          softMaxParagraphChars: 1280,
          hardMaxParagraphChars: 1920,
          minTldrChars: 300,
          minBodyParagraphs: 2,
          maxBodyParagraphs: 3,
        },
        relaxed: {
          minParagraphChars: 210,
          softMaxParagraphChars: 653,
          hardMaxParagraphChars: 980,
          minTldrChars: 225,
          minBodyParagraphs: 2,
          maxBodyParagraphs: 4,
        },
      },
      4000: {
        strict: {
          minParagraphChars: 686,
          softMaxParagraphChars: 1829,
          hardMaxParagraphChars: 2744,
          minTldrChars: 350,
          minBodyParagraphs: 3,
          maxBodyParagraphs: 4,
        },
        relaxed: {
          minParagraphChars: 315,
          softMaxParagraphChars: 980,
          hardMaxParagraphChars: 1470,
          minTldrChars: 263,
          minBodyParagraphs: 3,
          maxBodyParagraphs: 5,
        },
      },
    };

  for (const target of TEST_TARGETS) {
    const strict = deriveSummarySpec(target, "strict");
    const relaxed = deriveSummarySpec(target, "relaxed");
    for (const [key, value] of Object.entries(expected[target].strict)) {
      assertEquals(
        (strict as unknown as Record<string, unknown>)[key],
        value,
        `strict@${target}.${key}`,
      );
    }
    for (const [key, value] of Object.entries(expected[target].relaxed)) {
      assertEquals(
        (relaxed as unknown as Record<string, unknown>)[key],
        value,
        `relaxed@${target}.${key}`,
      );
    }
  }
});

// --- Task 19 Part A: asymmetric validation — moderate overshoot passes,
// only undershoot and EXTREME overshoot (past hardMax) fail ---

Deno.test("deriveSummarySpec: hardMax is always exactly 1.5x softMax, for both paragraphs and bullets, both profiles, every target", () => {
  for (const target of TEST_TARGETS) {
    for (const profileKind of ["strict", "relaxed"] as const) {
      const spec = deriveSummarySpec(target, profileKind);
      assertEquals(
        spec.hardMaxParagraphChars,
        Math.round(spec.softMaxParagraphChars * 1.5),
        `${profileKind}@${target}.hardMaxParagraphChars`,
      );
      assertEquals(
        spec.hardMaxBulletChars,
        Math.round(spec.softMaxBulletChars * 1.5),
        `${profileKind}@${target}.hardMaxBulletChars`,
      );
    }
  }
});

// Boundary table: min-1, min, softMax, softMax+1, hardMax, hardMax+1 — for
// both body paragraphs and bullets, both profiles, at the default target.
// Only min-1 (undershoot) and hardMax+1 (extreme overshoot) are violations;
// everything else, including softMax+1 through hardMax, passes.
Deno.test("validateSummary: body-paragraph length boundary table (min-1/min/softMax/softMax+1/hardMax/hardMax+1), both profiles", () => {
  for (const spec of [DEFAULT_STRICT_SPEC, DEFAULT_RELAXED_SPEC]) {
    // A second paragraph exactly at this spec's own min — already verified
    // as a passing boundary on its own, and an all-"x" string can never
    // trip the tldr-duplication heuristic (single token, no real words).
    const other = "x".repeat(spec.minParagraphChars);
    const boundaries: [number, boolean][] = [
      [spec.minParagraphChars - 1, false],
      [spec.minParagraphChars, true],
      [spec.softMaxParagraphChars, true],
      [spec.softMaxParagraphChars + 1, true],
      [spec.hardMaxParagraphChars, true],
      [spec.hardMaxParagraphChars + 1, false],
    ];
    for (const [len, expectOk] of boundaries) {
      const result = validateSummary(
        makeValidSummary({ body_ru: ["x".repeat(len), other] }),
        spec,
      );
      assertEquals(
        result.ok,
        expectOk,
        `${spec.profileKind}@len=${len}: ${
          !result.ok ? JSON.stringify(result.violations) : "unexpectedly failed to pass"
        }`,
      );
    }
  }
});

Deno.test("validateSummary: bullet length boundary table (min-1/min/softMax/softMax+1/hardMax/hardMax+1), both profiles", () => {
  for (const spec of [DEFAULT_STRICT_SPEC, DEFAULT_RELAXED_SPEC]) {
    const filler = [
      "Second concrete fact goes here now for the reader today.",
      "Third concrete fact goes here now for the reader today.",
      "Fourth concrete fact goes here now for the reader today.",
    ];
    const boundaries: [number, boolean][] = [
      [spec.minBulletChars - 1, false],
      [spec.minBulletChars, true],
      [spec.softMaxBulletChars, true],
      [spec.softMaxBulletChars + 1, true],
      [spec.hardMaxBulletChars, true],
      [spec.hardMaxBulletChars + 1, false],
    ];
    for (const [len, expectOk] of boundaries) {
      const result = validateSummary(
        makeValidSummary({ bullets_ru: ["x".repeat(len), ...filler] }),
        spec,
      );
      assertEquals(
        result.ok,
        expectOk,
        `${spec.profileKind}@len=${len}: ${
          !result.ok ? JSON.stringify(result.violations) : "unexpectedly failed to pass"
        }`,
      );
    }
  }
});

Deno.test("validateSummary: a soft body-paragraph overshoot logs 'validation_soft_overshoot' with field/got/softMax, and does not add a violation", () => {
  const original = console.log;
  const logs: unknown[][] = [];
  console.log = (...args: unknown[]) => {
    logs.push(args);
  };
  try {
    const len = DEFAULT_STRICT_SPEC.softMaxParagraphChars + 10;
    const result = validateSummary(
      makeValidSummary({ body_ru: ["x".repeat(len), VALID_SUMMARY.body_ru[1]] }),
    );
    assertEquals(result.ok, true, JSON.stringify(!result.ok ? result.violations : []));
    const parsed = logs.map((args) => JSON.parse(String(args[0])));
    const softOvershootLog = parsed.find((l) => l.event === "validation_soft_overshoot");
    assertEquals(softOvershootLog?.field, "body_ru[0]");
    assertEquals(softOvershootLog?.got, len);
    assertEquals(softOvershootLog?.softMax, DEFAULT_STRICT_SPEC.softMaxParagraphChars);
  } finally {
    console.log = original;
  }
});

Deno.test("validateSummary: a soft bullet overshoot logs 'validation_soft_overshoot', does not add a violation", () => {
  const original = console.log;
  const logs: unknown[][] = [];
  console.log = (...args: unknown[]) => {
    logs.push(args);
  };
  try {
    const len = DEFAULT_STRICT_SPEC.softMaxBulletChars + 9;
    const result = validateSummary(
      makeValidSummary({
        bullets_ru: [
          "x".repeat(len),
          "Second concrete fact goes here now for the reader.",
          "Third concrete fact goes here now for the reader.",
          "Fourth concrete fact goes here now for the reader.",
        ],
      }),
    );
    assertEquals(result.ok, true, JSON.stringify(!result.ok ? result.violations : []));
    const parsed = logs.map((args) => JSON.parse(String(args[0])));
    const softOvershootLog = parsed.find((l) => l.event === "validation_soft_overshoot");
    assertEquals(softOvershootLog?.field, "bullets_ru[0]");
    assertEquals(softOvershootLog?.got, len);
    assertEquals(softOvershootLog?.softMax, DEFAULT_STRICT_SPEC.softMaxBulletChars);
  } finally {
    console.log = original;
  }
});

Deno.test("validateSummary: the exact live-recorded failures (body 854, bullets 229 at the default target) now PASS", () => {
  // The live incident motivating Task 19 Part A, named exactly: a 3rd
  // ceiling chase where a body paragraph hit 854 (old hard max 768) and a
  // bullet hit 229 (old hard max 220), both failing validation over
  // moderate, harmless overshoot.
  const result = validateSummary(
    makeValidSummary({
      body_ru: ["x".repeat(854), VALID_SUMMARY.body_ru[1]],
      bullets_ru: [
        "x".repeat(229),
        "Second concrete fact goes here now for the reader.",
        "Third concrete fact goes here now for the reader.",
        "Fourth concrete fact goes here now for the reader.",
      ],
    }),
  );
  assertEquals(result.ok, true, JSON.stringify(!result.ok ? result.violations : []));
});

Deno.test("deriveSummarySpec: STRICT widens its ceiling more than its floor; RELAXED widens its floor more than its ceiling (the asymmetry is intentional and opposite per profile)", () => {
  for (const target of TEST_TARGETS) {
    const strict = deriveSummarySpec(target, "strict");
    const relaxed = deriveSummarySpec(target, "relaxed");
    const strictLowWidening = 1 - strict.minParagraphChars / strict.paragraphTargetLow;
    const strictHighWidening = strict.softMaxParagraphChars / strict.paragraphTargetHigh - 1;
    if (strict.minParagraphChars <= strict.paragraphTargetLow) {
      assertEquals(strictHighWidening > strictLowWidening, true, `strict@${target}`);
    }
    const relaxedLowWidening = 1 - relaxed.minParagraphChars / relaxed.paragraphTargetLow;
    const relaxedHighWidening = relaxed.softMaxParagraphChars / relaxed.paragraphTargetHigh - 1;
    if (relaxed.minParagraphChars <= relaxed.paragraphTargetLow) {
      assertEquals(relaxedLowWidening > relaxedHighWidening, true, `relaxed@${target}`);
    }
  }
});

Deno.test("deriveSummarySpec: RELAXED's absolute paragraph ceiling can be LOWER than STRICT's at the same target — each profile's bounds fit its own model, not a blanket 'RELAXED is always wider' rule", () => {
  for (const target of TEST_TARGETS) {
    const strict = deriveSummarySpec(target, "strict");
    const relaxed = deriveSummarySpec(target, "relaxed");
    assertEquals(
      relaxed.softMaxParagraphChars < strict.softMaxParagraphChars,
      true,
      `target=${target}`,
    );
  }
});

Deno.test("deriveSummarySpec: STRICT's ceiling at target 1200 (768) covers the live-observed Claude overshoot (709-716 chars) with margin", () => {
  const spec = deriveSummarySpec(1200, "strict");
  assertEquals(spec.softMaxParagraphChars, 768);
  assertEquals(spec.softMaxParagraphChars > 716, true);
});

// --- parseSummaryBodyTargetChars: defensive [vars] parsing ---

function withCapturedWarnings<T>(fn: () => T): { result: T; warnings: unknown[][] } {
  const original = console.warn;
  const warnings: unknown[][] = [];
  console.warn = (...args: unknown[]) => {
    warnings.push(args);
  };
  try {
    return { result: fn(), warnings };
  } finally {
    console.warn = original;
  }
}

Deno.test("parseSummaryBodyTargetChars: undefined/empty falls back to the default, no warning", () => {
  const { result: undef, warnings: w1 } = withCapturedWarnings(() =>
    parseSummaryBodyTargetChars(undefined)
  );
  assertEquals(undef, DEFAULT_SUMMARY_BODY_TARGET_CHARS);
  assertEquals(w1.length, 0);

  const { result: empty, warnings: w2 } = withCapturedWarnings(() =>
    parseSummaryBodyTargetChars("  ")
  );
  assertEquals(empty, DEFAULT_SUMMARY_BODY_TARGET_CHARS);
  assertEquals(w2.length, 0);
});

Deno.test("parseSummaryBodyTargetChars: a valid in-range value is used as-is, no warning", () => {
  const { result, warnings } = withCapturedWarnings(() => parseSummaryBodyTargetChars("800"));
  assertEquals(result, 800);
  assertEquals(warnings.length, 0);
});

Deno.test("parseSummaryBodyTargetChars: non-numeric, below-min, and above-max all fall back WITH a warning", () => {
  for (const bad of ["not a number", "399", "4001", "-100"]) {
    const { result, warnings } = withCapturedWarnings(() => parseSummaryBodyTargetChars(bad));
    assertEquals(result, DEFAULT_SUMMARY_BODY_TARGET_CHARS, bad);
    assertEquals(warnings.length, 1, bad);
  }
});

Deno.test("parseSummaryBodyTargetChars: the boundary values 400 and 4000 are both accepted", () => {
  assertEquals(parseSummaryBodyTargetChars("400"), 400);
  assertEquals(parseSummaryBodyTargetChars("4000"), 4000);
});

// --- parseMinExtractedChars: defensive [vars] parsing (Task 58) ---

Deno.test("parseMinExtractedChars: undefined/empty falls back to the default, no warning", () => {
  const { result: undef, warnings: w1 } = withCapturedWarnings(() =>
    parseMinExtractedChars(undefined)
  );
  assertEquals(undef, DEFAULT_MIN_EXTRACTED_CHARS);
  assertEquals(w1.length, 0);

  const { result: empty, warnings: w2 } = withCapturedWarnings(() => parseMinExtractedChars("  "));
  assertEquals(empty, DEFAULT_MIN_EXTRACTED_CHARS);
  assertEquals(w2.length, 0);
});

Deno.test("parseMinExtractedChars: a valid in-range value is used as-is, no warning", () => {
  const { result, warnings } = withCapturedWarnings(() => parseMinExtractedChars("500"));
  assertEquals(result, 500);
  assertEquals(warnings.length, 0);
});

Deno.test("parseMinExtractedChars: non-numeric, below-min, and above-max all fall back WITH a warning", () => {
  for (const bad of ["not a number", "99", "2001", "-100"]) {
    const { result, warnings } = withCapturedWarnings(() => parseMinExtractedChars(bad));
    assertEquals(result, DEFAULT_MIN_EXTRACTED_CHARS, bad);
    assertEquals(warnings.length, 1, bad);
  }
});

Deno.test("parseMinExtractedChars: the boundary values 100 and 2000 are both accepted", () => {
  assertEquals(parseMinExtractedChars("100"), 100);
  assertEquals(parseMinExtractedChars("2000"), 2000);
});

// --- Task 35 Part A §3: lazy English generation (generateEnglishFields,
// validateEnglishFields) — a much smaller, separate schema (4 fields, no
// tags/lang_original) generated directly from full_text, never a
// translation of the RU summary. ---

const VALID_ENGLISH_FIELDS = {
  title_en: "Company Raises Subscription Price 60% Starting September 1",
  tldr_en:
    "The company is raising its subscription price from $5 to $8 a month starting September 1, citing rising server and bandwidth costs. The change affects roughly 2 million subscribers, though annual-plan subscribers get a grace period until renewal.",
  body_en: [
    "The company announced the change on Tuesday, confirming the new rate takes effect September 1. The increase amounts to nearly 60% over the current price. Roughly 2 million subscribers are affected, though customers already on an annual plan won't see the new rate right away, since their existing terms carry over until renewal.",
    "Executives point to climbing server infrastructure and network costs as the primary driver behind the decision. Leadership has said it held off on the increase for over a year out of concern for small-business customers, but ultimately concluded further delay wasn't sustainable given the pace of rising expenses.",
  ],
  bullets_en: [
    "Existing annual-plan subscribers keep their price until their plan comes up for renewal.",
    "The company delayed the increase for over a year out of concern for small businesses.",
    "Leadership only moved forward once infrastructure costs kept climbing regardless.",
    "No competitor has announced a comparable price change so far.",
  ],
};

Deno.test("parseEnglishJsonWithDiagnostics: valid input parses cleanly", () => {
  const { value, diagnostics } = parseEnglishJsonWithDiagnostics(
    JSON.stringify(VALID_ENGLISH_FIELDS),
  );
  assertEquals(value, VALID_ENGLISH_FIELDS);
  assertEquals(diagnostics.missingFields, []);
  assertEquals(diagnostics.wrongTypeFields, []);
});

Deno.test("parseEnglishJsonWithDiagnostics: names each missing/wrong-type EN field", () => {
  const broken = { title_en: 42, tldr_en: "ok", body_en: "not an array" };
  const { value, diagnostics } = parseEnglishJsonWithDiagnostics(JSON.stringify(broken));
  assertEquals(value, null);
  assertEquals(diagnostics.wrongTypeFields.includes("title_en"), true);
  assertEquals(diagnostics.wrongTypeFields.includes("body_en"), true);
  assertEquals(diagnostics.missingFields.includes("bullets_en"), true);
});

Deno.test("validateEnglishFields: a well-formed set of EN fields passes with no violations", () => {
  const result = validateEnglishFields(VALID_ENGLISH_FIELDS);
  assertEquals(result.ok, true);
});

Deno.test("validateEnglishFields: null (shape failure) with diagnostics reports the specific fields", () => {
  const result = validateEnglishFields(null, DEFAULT_STRICT_SPEC, {
    missingFields: ["bullets_en"],
    wrongTypeFields: ["title_en"],
    rawLength: 10,
    endsWithBrace: false,
  });
  assertEquals(result.ok, false);
  if (!result.ok) {
    assertEquals(result.violations, ["schema: missing bullets_en; title_en is not a string"]);
  }
});

Deno.test("validateEnglishFields: content-quality bar applies the same as the RU path (tldr too short is a violation)", () => {
  const result = validateEnglishFields({ ...VALID_ENGLISH_FIELDS, tldr_en: "Short." });
  assertEquals(result.ok, false);
  if (!result.ok) {
    assertEquals(result.violations.some((v) => v.includes("tldr_en")), true);
  }
});

Deno.test("validateEnglishFields: a duplicate bullet is repaired the same way the RU path repairs bullets_ru", () => {
  const original = console.log;
  const logs: unknown[][] = [];
  console.log = (...args: unknown[]) => logs.push(args);
  try {
    const duplicate = VALID_ENGLISH_FIELDS.tldr_en.slice(0, 90);
    const result = validateEnglishFields({
      ...VALID_ENGLISH_FIELDS,
      bullets_en: [...VALID_ENGLISH_FIELDS.bullets_en, duplicate],
    });
    assertEquals(result.ok, true, JSON.stringify(!result.ok ? result.violations : []));
    if (result.ok) assertEquals(result.value.bullets_en.length, 4);
    const parsed = logs.map((args) => JSON.parse(String(args[0])));
    assertEquals(
      parsed.some((l) => l.event === "summary_repaired" && l.field === "bullets_en"),
      true,
    );
  } finally {
    console.log = original;
  }
});

Deno.test("deriveArticleSpec: the body target grows with the article, within limits", () => {
  const target = (textChars: number, setting = 800) =>
    deriveArticleSpec(setting, textChars).targetTotalChars;
  assertEquals(target(500), 800);
  assertEquals(target(3_200), 800);
  assertEquals(target(8_000), 2_000);
  assertEquals(target(30_000), 2_400);
  assertEquals(target(30_000, 3_000), 4_000); // never above the setting's own maximum
});

Deno.test("deriveArticleSpec: a longer body does not raise the tldr minimum", () => {
  const long = deriveArticleSpec(800, 30_000);
  assertEquals(long.minTldrChars, deriveSummarySpec(800, "strict").minTldrChars);
  assertEquals([long.minBodyParagraphs, long.maxBodyParagraphs], [3, 4]);
});

Deno.test("both prompts ask for the message and every main point of the source", () => {
  for (const build of [buildSystemPrompt, buildEnglishSystemPrompt]) {
    const prompt = build(DEFAULT_STRICT_SPEC);
    assert(prompt.includes("COVERAGE: the digest must carry the source's message"));
    assert(prompt.includes("drop a\nsecondary figure or example, never a main point"));
  }
});
