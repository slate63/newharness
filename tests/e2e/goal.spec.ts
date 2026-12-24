import type { Page } from "@playwright/test";
import type { FakeReply, FakeRequest } from "../fixtures/fake-model.ts";
import type { TestServer } from "../fixtures/server.ts";
import { box, expect, send, test } from "./helpers.ts";

const line = (page: Page) => page.getByText("Goal: the file exists", { exact: true });
const pause = (page: Page) => page.locator(".notice", { hasText: 'Paused with the goal not reached. Say what to do differently, or choose "Go on".' });
const said = (page: Page, text: string) => page.getByRole("article").getByText(text, { exact: true });
const isCheck = (request: FakeRequest) => JSON.stringify(request.messages.at(-1)?.content).includes("Does it hold now?");

/** Agent work whose goal was asked about twice and not reached, so that it is paused. `holds` says whether the model finds the goal reached by now. */
async function pausedWithGoal(page: Page, server: TestServer, script: (script: (request: FakeRequest) => FakeReply) => void, holds: () => boolean): Promise<void> {
  script((request) => {
    if (isCheck(request)) return { text: holds() ? "Goal reached: it is there." : "Goal not reached." };
    return { text: holds() ? "I looked again." : "I have begun." };
  });
  await page.goto(`http://localhost:${server.port}/#/agent`);
  await expect(page.getByRole("heading", { name: "New agent work" })).toBeVisible();
  await send(page, "Make the file");
  await expect(said(page, "I have begun.")).toBeVisible();
  await expect(line(page)).toHaveCount(0);
  await send(page, "/goal the file exists");
  await expect(line(page)).toBeVisible();
  await expect(box(page)).toHaveValue("");
  await expect(pause(page)).toBeVisible();
  await expect(said(page, "Goal not reached.")).toHaveCount(2);
  await expect(page.getByText("The assistant was asked whether the goal is reached", { exact: true })).toHaveCount(2);
}

test("work with a goal goes on until the model says that it holds, and pauses when nothing comes of it", async ({ admin: page, server, script }) => {
  let there = false;
  await pausedWithGoal(page, server, script, () => there);
  // The goal stands while the work is paused.
  await expect(line(page)).toBeVisible();
  there = true;
  await pause(page).getByRole("button", { name: "Go on" }).click();
  await expect(said(page, "Goal reached: it is there.")).toBeVisible();
  await expect(line(page)).toHaveCount(0);
  await expect(pause(page)).toHaveCount(0);
});

test("a goal can be taken away, and /goal then says that there is none", async ({ admin: page, server, script }) => {
  await pausedWithGoal(page, server, script, () => false);
  const asked = server.model.requests.length;
  await page.getByRole("button", { name: "Clear the goal", exact: true }).click();
  await expect(line(page)).toHaveCount(0);
  await expect(box(page)).toBeFocused();
  await send(page, "/goal");
  await expect(page.locator(".toast").filter({ hasText: "No goal is set." })).toBeVisible();
  await expect(box(page)).toHaveValue("");
  // Neither of the two is a message to the model.
  expect(server.model.requests).toHaveLength(asked);
});
