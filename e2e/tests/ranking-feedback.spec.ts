import { expect, test } from "@playwright/test";
import { signInAsOwner } from "../fixtures/owner.ts";

const articlePath = "/a/e2e-deeplink-target";
const feedbackTitle = "Оценка для ранжирования";
const irrelevantLabel = "Не подходит для моей ленты";

test("a visitor does not see ranking feedback on a public article", async ({ page }) => {
  await page.goto(articlePath);
  await expect(page.locator("article[aria-expanded=true]")).toBeVisible();
  await expect(page.getByText(feedbackTitle)).toHaveCount(0);
});

test("the owner can save, reopen and reset private ranking feedback", async ({ page }) => {
  await signInAsOwner(page);
  await page.goto(articlePath);
  await page.getByText(feedbackTitle).click();

  const irrelevant = page.getByLabel(irrelevantLabel);
  const topic = page.getByLabel("Тема", { exact: true });
  const note = page.getByLabel("Заметка");
  const save = page.getByRole("button", { name: "Сохранить оценку" });

  await expect(irrelevant).toBeVisible();
  await expect(irrelevant).not.toBeChecked();
  await irrelevant.check();
  await topic.selectOption("hardware");
  await note.fill("Практических технических подробностей мало");
  await save.click();
  await expect(page.getByRole("status")).toHaveText("Оценка сохранена");

  await page.reload();
  await page.getByText(feedbackTitle).click();
  await expect(irrelevant).toBeChecked();
  await expect(topic).toHaveValue("hardware");
  await expect(note).toHaveValue("Практических технических подробностей мало");

  await irrelevant.uncheck();
  await topic.selectOption("");
  await note.clear();
  await save.click();
  await expect(page.getByRole("status")).toHaveText("Оценка сохранена");
});
