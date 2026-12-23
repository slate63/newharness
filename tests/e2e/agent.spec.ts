import { TestClient } from "../fixtures/client.ts";
import { startsOf } from "../../packages/core/src/starts/starts.ts";
import { box, confirmPassword, expect, password, send, test } from "./helpers.ts";

test("agent work: a change is shown as a diff, allowed, and lands in the workspace", async ({ admin: page, server, script }) => {
  await page.goto(`http://localhost:${server.port}/#/agent`);
  await expect(box(page)).toBeVisible();
  script((request) => (request.messages.at(-1)?.role === "tool" ? { text: "Written." } : { calls: [{ name: "write", args: { path: "hello.txt", content: "good morning\n" } }] }));
  await send(page, "write hello.txt");
  const card = page.getByRole("region", { name: "Waiting for you" });
  await expect(card.getByText("good morning")).toBeVisible();
  await card.getByRole("button", { name: /^allow/i }).first().click();
  await expect(page.getByRole("article").getByText("Written.")).toBeVisible();
  await page.goto(`http://localhost:${server.port}/#/workspaces`);
  await page.getByRole("link", { name: /work/i }).last().click();
  await page.getByRole("button", { name: "hello.txt" }).or(page.getByRole("link", { name: "hello.txt" })).first().click();
  await expect(page.getByText("good morning")).toBeVisible();
});

test("agent work: a file is deleted only after a yes, and another is moved", async ({ admin: page, server, script }, info) => {
  const steps = [{ path: "old.ts", content: "export const one = 1;\n" }, { path: "old.ts", move_to: "src/new.ts" }, { path: "src/new.ts", delete: true }];
  await page.goto(`http://localhost:${server.port}/#/agent`);
  await expect(box(page)).toBeVisible();
  script((request) => { const args = steps[request.messages.filter((message) => message.role === "tool").length]; return args ? { calls: [{ name: "write", args }] } : { text: "Tidied up." }; });
  await send(page, "tidy up");
  const card = page.getByRole("region", { name: "Waiting for you" });
  const pictures = async (name: string, seen: () => Promise<void>) => {
    for (const width of [390, 1280]) for (const colorScheme of ["light", "dark"] as const) {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme });
      await seen();
      await page.screenshot({ animations: "disabled", path: info.outputPath(`${name}-${width}-${colorScheme}.png`) });
    }
  };
  for (const title of ["Create /workspace/old.ts?", "Move /workspace/old.ts to /workspace/src/new.ts?", "Delete /workspace/src/new.ts?"]) {
    await expect(card.getByText(title)).toBeVisible();
    if (!title.startsWith("Create")) await pictures(title.slice(0, 4), () => expect(card.getByText(title)).toBeVisible());
    await card.getByRole("button", { name: /^allow/i }).first().click();
  }
  const reply = page.getByRole("article").filter({ hasText: "Tidied up." });
  await expect(reply.getByText("Tidied up.")).toBeVisible();
  const row = (text: RegExp) => page.locator("details.tool summary").filter({ hasText: text });
  await expect(row(/^Moved/)).toContainText("old.ts to src/new.ts");
  await expect(row(/^Deleted/)).toContainText("src/new.ts");
  await pictures("done", () => expect(row(/^Deleted/)).toBeVisible());
});

test("a job waits for an answer, says so, and finishes", async ({ admin: page, server, script }) => {
  const { core } = server;
  const user = core.services.accounts.users()[0];
  const space = core.services.spaces.get(user?.id as string);
  const workspace = await core.services.workspaceManager.createScratch(space, "Night work");
  script((request) => (request.messages.at(-1)?.role === "tool" ? { text: "Painted it blue." } : { calls: [{ name: "ask_user", args: { question: "Which colour?", options: ["Blue", "Red"] } }] }));
  core.services.jobs.create(space, { kind: "agent", prompt: "Paint", title: "Paint the shed", workspaceId: workspace.id, mode: "ask" });
  await page.goto(`http://localhost:${server.port}/#/jobs`);
  await expect(page.getByText("Paint the shed").first()).toBeVisible();
  await expect(page.getByText(/waiting|needs you|answer/i).first()).toBeVisible();
  await page.getByRole("link", { name: /Paint the shed|open/i }).first().click();
  await page.getByRole("button", { name: "Blue", exact: true }).click();
  await expect(page.getByRole("article").getByText("Painted it blue.")).toBeVisible();
  await page.goto(`http://localhost:${server.port}/#/jobs`);
  await expect(page.getByText(/finished/i).first()).toBeVisible();
});

test("a chat that starts by itself stands among the jobs as a chat, and both it and an old schedule are among the starts", async ({ admin: page, server, script }, info) => {
  const { services } = server.core;
  const space = services.spaces.get(services.accounts.users()[0]?.id as string);
  const workspace = await services.workspaceManager.createScratch(space, "Night work");
  script(() => ({ text: "Rain in the morning." }));
  const starts = startsOf(services);
  starts.saveSchedule(space, { name: "Tidy up", prompt: "Tidy", workspaceId: workspace.id, mode: "ask", enabled: true, cron: "0 7 * * *", timeZone: "UTC" });
  const { id } = starts.save(space, { start: { name: "Weather", enabled: true, when: { kind: "repeat", cron: "0 7 * * *", timeZone: "UTC" }, does: { kind: "chat", projectId: null, web: false }, prompt: "What will it be like?", model: null, ifStillGoing: "skip", withLast: false, tellMe: "when-something", whenAsked: "wait", tools: [] } });
  starts.runNow(space, id);
  await page.goto(`http://localhost:${server.port}/#/jobs`);
  const row = page.getByRole("region", { name: "Ended" }).getByRole("listitem").filter({ hasText: "Weather" });
  await expect(row.getByText("Rain in the morning.")).toBeVisible();
  await expect(row.getByText("Chat", { exact: true })).toBeVisible();
  await expect(row.getByText("Deleted workspace")).toHaveCount(0);
  const all = page.getByRole("region", { name: "Starts", exact: true });
  await expect(all.getByRole("listitem")).toHaveCount(2);
  await expect(all.getByRole("listitem").filter({ hasText: "Tidy up" })).toContainText("Night work");
  await expect(all.getByRole("listitem").filter({ hasText: "Weather" })).toContainText("Last: finished");
  for (const width of [390, 1280]) for (const colorScheme of ["light", "dark"] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme });
    await page.reload();
    await expect(row.getByText("Rain in the morning.")).toBeVisible();
    await page.screenshot({ animations: "disabled", path: info.outputPath(`jobs-${width}-${colorScheme}.png`), fullPage: true });
  }
  await all.getByRole("button", { name: "Run now: Tidy up" }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "Night work" }).filter({ hasText: "From a start" })).toBeVisible();
  // While it runs, what is new about it is sent to the menu too.
  await expect(all.getByRole("listitem").filter({ hasText: "Tidy up" })).toContainText("Last: finished");
  await row.getByRole("button", { name: "Delete: Weather" }).click();
  await expect(page.locator("dialog[open]").getByText("\"Weather\" and its chat are deleted. This cannot be undone.")).toBeVisible();
  await page.keyboard.press("Escape");
  // It stands among the chats like any other, and agent work of a job does not.
  await page.reload();
  const menu = page.getByRole("navigation");
  await expect(menu.getByRole("link", { name: "Weather", exact: true })).toBeVisible();
  await expect(menu.getByRole("link", { name: /Tidy up/ })).toHaveCount(0);
  await page.screenshot({ animations: "disabled", path: info.outputPath("chat-list.png") });
  await row.getByRole("link", { name: "Weather" }).click();
  await expect(page.getByRole("article").getByText("Rain in the morning.")).toBeVisible();
  await expect(page.getByText("The assistant was told how to say that there is nothing new")).toBeVisible();
});

test("an invited person joins, sees nothing of anyone else, and no administrator screens", async ({ admin: page, server, browser }) => {
  await send(page, "administrator's private note");
  await expect(page.getByRole("article").getByText("Hello from the model.")).toBeVisible();
  await page.goto(`http://localhost:${server.port}/#/settings/users`);
  await page.getByRole("button", { name: /invite/i }).first().click();
  const dialog = page.locator("dialog[open]");
  await dialog.getByRole("button", { name: /make|create|invite/i }).last().click();
  await confirmPassword(page);
  const code = await expect(page.getByText(/[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}/).first()).toBeVisible().then(async () => /[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}/.exec(await page.locator("body").innerText())?.[0] ?? "");
  const other = await (await browser.newContext()).newPage();
  await other.goto(`http://localhost:${server.port}/`);
  await other.getByRole("button", { name: /invitation/i }).or(other.getByRole("link", { name: /invitation/i })).first().click();
  await other.getByLabel(/invitation code|^code/i).fill(code);
  await other.getByLabel(/^username/i).fill("bob");
  for (const field of await other.locator("input[type=password]").all()) await field.fill(password);
  await other.keyboard.press("Enter");
  await expect(box(other)).toBeVisible();
  await expect(other.getByText("No conversations yet.")).toBeVisible();
  await other.goto(`http://localhost:${server.port}/#/settings/general`);
  await expect(other.getByRole("link", { name: /^users/i })).toHaveCount(0);
  const again = new TestClient(server.port);
  expect((await again.signIn("invitation", { code, username: "carl", password })).state).toBe("signed-out");
});
