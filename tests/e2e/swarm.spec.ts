import { isHelper } from "../fixtures/leaving.ts";
import { box, expect, send, test } from "./helpers.ts";

const tasks = [
  { id: "letters", helper: "scout", task: "Say what can go from the folder with the letters." },
  { id: "pictures", helper: "scout", task: "Say what can go from the folder with the pictures." },
];

test("/swarm hands a task to helpers, and says first that they work one after another here", async ({ admin: page, server, script }) => {
  script((request) => {
    // Slow enough that the helpers can be seen at work.
    if (isHelper(request)) return { text: "Nothing in here is needed. ".repeat(120), delayMs: 20 };
    return request.messages.some((message) => message.role === "assistant") ? { text: "Both folders are tidy." } : { text: "I will split this up.", calls: [{ name: "delegate", args: { tasks } }] };
  });
  await page.goto(`http://localhost:${server.port}/#/agent`);
  await expect(page.getByRole("heading", { name: "New agent work" })).toBeVisible();
  await send(page, "/swarm tidy both folders");
  await expect(page.getByText("Helpers work one after another here, because this model connection takes one request at a time.")).toBeVisible();
  const helpers = page.getByRole("list", { name: "Tasks" });
  const item = (id: string) => helpers.getByRole("listitem").filter({ has: page.getByRole("button", { name: id, exact: true }) });
  await expect(item("letters")).toContainText("Working");
  await expect(item("pictures")).toContainText("Waits for its turn");
  await expect(page.getByRole("article").getByText("Both folders are tidy.")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("2 of 2 done", { exact: true })).toBeVisible();
  // Only once the work is at rest can no further request come.
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
  // The assistant twice and each helper once: nobody was sent back.
  expect(server.model.requests).toHaveLength(4);
});

test("in a chat /swarm is not sent, and the person is told why", async ({ admin: page, server }) => {
  await send(page, "Hello");
  await expect(page.getByRole("article").getByText("Hello from the model.")).toBeVisible();
  await send(page, "/swarm tidy both folders");
  await expect(page.locator(".toast").filter({ hasText: "Helpers are for agent work outside plan mode." })).toBeVisible();
  // It is back in the box, for the person to change.
  await expect(box(page)).toHaveValue("/swarm tidy both folders");
  await expect(page.getByRole("article").getByText("/swarm tidy both folders")).toHaveCount(0);
  expect(server.model.requests).toHaveLength(1);
});
