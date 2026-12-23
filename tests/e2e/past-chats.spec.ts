import type { Page } from "@playwright/test";
import type { FakeRequest } from "../fixtures/fake-model.ts";
import { stepsOf } from "../fixtures/leaving.ts";
import { writeChat } from "../fixtures/past-chats.ts";
import type { TestServer } from "../fixtures/server.ts";
import { expect, send, test } from "./helpers.ts";

const monthAgo = new Date(Date.now() - 30 * 86_400_000).toISOString();
const filler = (count: number) => Array.from({ length: count }, (_, index) => `Something about the weather, part ${index}. `.repeat(12));
/** A long chat whose answer about the heater stands in the middle. */
function written({ core }: TestServer) {
  const space = core.services.spaces.get(core.services.accounts.users()[0]?.id as string);
  return { space, chat: writeChat(space, { title: "Greenhouse heating", at: monthAgo, said: [...filler(12), "Which heater suits a small greenhouse?", "The 2 kW fan heater, because it is dry.", ...filler(12)] }) };
}
const looks = (request: FakeRequest) => (stepsOf(request) ? { text: "You chose the 2 kW fan heater." } : { calls: [{ name: "find", args: { kind: "conversations", query: "greenhouse heater" } }] });
const marked = (page: Page) => page.locator(".at-message");
const shoot = async (page: Page, name: string) => {
  if (!process.env.NH_SCREENSHOTS) return;
  for (const width of [1280, 390]) for (const colorScheme of ["light", "dark"] as const) {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(400);
    await page.screenshot({ path: `test-results/past-chats/${name}-${width}-${colorScheme}.png` });
  }
  await page.setViewportSize({ width: 1280, height: 800 });
};

test("the step and the reply name the earlier chat, and the link opens it at its message", async ({ admin: page, server, script }) => {
  const { chat } = written(server);
  script(looks);
  await send(page, "Which heater did we choose?");
  await expect(page.getByRole("article").getByText("You chose the 2 kW fan heater.")).toBeVisible();
  const step = page.getByRole("list", { name: "Earlier chats that were found" }).getByRole("link", { name: "Greenhouse heating" });
  const below = page.getByRole("list", { name: "From earlier chats" }).getByRole("link", { name: "Greenhouse heating" });
  await expect(step).toBeVisible();
  await expect(page.locator(".tool-subject")).toHaveText("greenhouse heater in earlier chats");
  await shoot(page, "reply");
  await below.click();
  await expect(page).toHaveURL(new RegExp(`#/c/${chat.id}/${chat.events[12]}$`));
  await expect(marked(page)).toHaveAttribute("data-event", chat.events[12] as string);
  await expect(marked(page)).toBeInViewport({ ratio: 1 });
  await shoot(page, "marked");
  // The mark goes, and the page stays where it is.
  await expect(marked(page)).toHaveCount(0, { timeout: 8000 });
  await expect(page.getByText("Which heater suits a small greenhouse?")).toBeInViewport();
});

test("a hit in the sidebar opens at its message, also a second time", async ({ admin: page, server }) => {
  const { chat } = written(server);
  await page.getByRole("searchbox", { name: "Search conversations" }).fill("fan heater");
  const hit = page.locator(".hit a").filter({ hasText: "2 kW" });
  await hit.click();
  await expect(marked(page)).toHaveAttribute("data-event", chat.events[13] as string);
  await expect(marked(page)).toBeInViewport({ ratio: 1 });
  await page.locator("#conversation").evaluate((box) => { box.scrollTop = 0; });
  await expect(marked(page)).not.toBeInViewport();
  await hit.click();
  await expect(marked(page)).toBeInViewport({ ratio: 1 });
});

test("a message on another branch can be shown, and one that is gone is said to be", async ({ admin: page, server }) => {
  const { space, chat } = written(server);
  // The person went back to the first message and went on from there.
  const kept = chat.events[1] as string, dropped = chat.events[12] as string;
  space.conversations.setHead(chat.id, kept);
  const address = (event: string) => `http://localhost:${server.port}/#/c/${chat.id}/${event}`;
  await page.goto(address(dropped));
  const line = page.getByText("This message is in another version of this chat.");
  await expect(line).toBeVisible();
  await expect(marked(page)).toHaveCount(0);
  await shoot(page, "other-version");
  await page.getByRole("button", { name: "Show it" }).click();
  await expect(marked(page)).toHaveAttribute("data-event", dropped);
  await expect(marked(page)).toBeInViewport({ ratio: 1 });
  await expect(line).toHaveCount(0);
  await page.goto(address("0000000000000000000000"));
  await expect(page.getByText("That message is no longer there.")).toBeVisible();
});

test("the switch on the Memory page closes earlier chats to the assistant", async ({ admin: page, server, script }) => {
  written(server);
  await page.goto(`http://localhost:${server.port}/#/memory`);
  const button = page.getByRole("switch", { name: "Look through earlier chats" });
  await expect(button).toBeChecked();
  await button.click();
  await expect(button).not.toBeChecked();
  await button.scrollIntoViewIfNeeded();
  await shoot(page, "switch");
  await page.goto(`http://localhost:${server.port}/#/new`);
  script(looks);
  await send(page, "Which heater did we choose?");
  await expect(page.locator(".tool").getByText("Failed", { exact: true })).toBeVisible();
  await expect(page.getByRole("list", { name: "From earlier chats" })).toHaveCount(0);
});
