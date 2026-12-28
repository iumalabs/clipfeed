import { expect, test } from "@playwright/test";
import { installFixedClock } from "../fixtures/clock.ts";

test("the Hacker News button shows only thehackernews.com articles and toggles off", async ({ page }) => {
  await installFixedClock(page);
  await page.goto("/");
  const button = page.locator(".feed-tab");

  const filtered = page.waitForRequest((request) => {
    const params = new URL(request.url()).searchParams;
    return params.get("source") === "thehackernews.com" && !params.has("tag");
  });
  await button.click();
  await filtered;
  await expect(button).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".filter-chip")).toContainText("thehackernews.com");

  await button.click();
  await expect(button).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".filter-chip")).toHaveCount(0);
});
