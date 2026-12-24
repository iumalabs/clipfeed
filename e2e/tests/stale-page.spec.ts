import { expect, type Page, type Request, test } from "@playwright/test";
import { installFixedClock } from "../fixtures/clock.ts";

// Issue #208: a page requested for one feed must never be added to the feed
// that replaces it. Responses are held back so each race happens every time.
const PAGINATION_TAG = "e2e-pagination";
const FACETS_TAG = "e2e-facets";
const FACETS_TOTAL_COUNT = 7;

function gate(): { opened: Promise<void>; open: () => void } {
  let open = () => {};
  const opened = new Promise<void>((resolve) => open = resolve);
  return { opened, open };
}

async function selectTag(page: Page, tag: string): Promise<void> {
  await page.locator(".sidebar .pill", { hasText: new RegExp(`^${tag} \\(`) })
    .click();
  await expect(page.locator(".filter-chip")).toContainText(tag);
}

// Waits for the held answers, then lets the page render what it did with them.
async function settle(page: Page, requests: Request[]): Promise<void> {
  for (const request of requests) await (await request.response())?.finished();
  await page.waitForTimeout(300);
}

test("a 'show more' answer that arrives after a filter change is dropped", async ({ page }) => {
  await installFixedClock(page);
  await page.goto("/");
  await selectTag(page, PAGINATION_TAG);
  await expect(page.locator("#feed-section-yesterday .feed-section-count"))
    .toHaveText("30");
  await page.locator("#feed-section-earlier .feed-section-header").click();
  await expect(page.locator(".show-more-button")).toBeEnabled();

  const showMore = gate();
  await page.route(/\/api\/articles\?.*cursor=/, async (route) => {
    await showMore.opened;
    await route.continue();
  });
  const requested = page.waitForRequest(/\/api\/articles\?.*cursor=/);
  await page.locator(".show-more-button").click();
  const stale = await requested;

  await selectTag(page, FACETS_TAG);
  await expect(page.locator("article")).toHaveCount(FACETS_TOTAL_COUNT);

  showMore.open();
  await settle(page, [stale]);
  await expect(page.locator("article")).toHaveCount(FACETS_TOTAL_COUNT);
});

test("opening Earlier while a new filter loads does not duplicate articles", async ({ page }) => {
  await installFixedClock(page);
  const filtered = gate();
  const late = gate();
  const lateRequests: Request[] = [];
  await page.route(/\/api\/articles\?/, async (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.has("cursor")) {
      // Page two of the unfiltered feed stays pending, so "Earlier" is still
      // empty and the first page's cursor is current when the filter changes.
      if (params.has("tag")) lateRequests.push(route.request());
      await late.opened;
    } else if (params.has("tag")) {
      await filtered.opened;
    }
    await route.continue();
  });

  await page.goto("/");
  await expect(page.locator("#feed-section-today article").first())
    .toBeVisible();
  await selectTag(page, FACETS_TAG);
  await page.locator("#feed-section-earlier .feed-section-header").click();

  filtered.open();
  await expect(page.locator("article")).toHaveCount(FACETS_TOTAL_COUNT);

  late.open();
  await settle(page, lateRequests);
  await expect(page.locator("article")).toHaveCount(FACETS_TOTAL_COUNT);
});
