import type { Page } from "@playwright/test";
import { writeChat } from "../fixtures/past-chats.ts";
import { box, expect, test } from "./helpers.ts";

const at = "2026-11-03T17:20:00.000Z";
const shoot = async (page: Page, name: string) => {
  if (!process.env.NH_SCREENSHOTS) return;
  for (const width of [1280, 390]) for (const colorScheme of ["light", "dark"] as const) {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(300);
    await page.screenshot({ path: `test-results/picked-chat/${name}-${width}-${colorScheme}.png` });
  }
  await page.setViewportSize({ width: 1280, height: 800 });
};

test("a chat picked after @ stands in the message as a link, and the model gets its text", async ({ admin: page, server, script }) => {
  const space = server.core.services.spaces.get(server.core.services.accounts.users()[0]?.id as string);
  const said = ["Which heater suits a small greenhouse?", "The 2 kW fan heater, because it is dry."];
  const chat = writeChat(space, { title: "Greenhouse [heating]", at, said });
  writeChat(space, { title: "Green paint", at: "2026-11-05T17:20:00.000Z", said, archived: true });
  writeChat(space, { title: "Trip to Porto", at, said });
  await page.reload();
  const options = page.getByRole("option");
  await box(page).fill("Go on from @gree");
  // Archived ones too, the one used last first.
  await expect(options).toHaveText([/Green paint/, /Greenhouse \[heating\]/]);
  await shoot(page, "menu");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(box(page)).toHaveValue(`Go on from [Greenhouse (heating)](#/c/${chat.id}) `);
  // A word that fits nothing opens nothing, so Enter sends.
  await box(page).fill(`Ask @nobody about [Greenhouse (heating)](#/c/${chat.id})`);
  await expect(options).toHaveCount(0);
  script((request) => ({ text: JSON.stringify(request.messages).includes("2 kW fan heater") ? "I have read it." : "I know nothing of it." }));
  await page.keyboard.press("Enter");
  await expect(page.getByRole("article").getByText("I have read it.")).toBeVisible();
  await expect(page.getByText("An earlier chat was given to the assistant")).toBeVisible();
  const link = page.locator(".user-text").getByRole("link", { name: "Greenhouse (heating)" });
  await expect(page.locator(".user-text")).toHaveText("Ask @nobody about Greenhouse (heating)");
  await shoot(page, "sent");
  await link.click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Greenhouse [heating]");
});

test("no chat is offered in an incognito chat", async ({ admin: page, server }) => {
  const space = server.core.services.spaces.get(server.core.services.accounts.users()[0]?.id as string);
  writeChat(space, { title: "Greenhouse", at, said: ["One", "Two"] });
  await page.reload();
  await box(page).fill("@green");
  await expect(page.getByRole("option")).toHaveCount(1);
  await page.getByRole("switch", { name: /incognito/i }).click();
  await expect(page.getByRole("option")).toHaveCount(0);
});
