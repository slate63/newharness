import { TestClient } from "../fixtures/client.ts";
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

test("a job waits for an answer, says so, and finishes", async ({ admin: page, server, script }) => {
  const { core } = server;
  const user = core.services.accounts.users()[0];
  const space = core.services.spaces.get(user?.id as string);
  const workspace = await core.services.workspaceManager.createScratch(space, "Night work");
  script((request) => (request.messages.at(-1)?.role === "tool" ? { text: "Painted it blue." } : { calls: [{ name: "ask_user", args: { question: "Which colour?", options: ["Blue", "Red"] } }] }));
  core.services.jobs.create(space, { prompt: "Paint", title: "Paint the shed", workspaceId: workspace.id, mode: "ask" });
  await page.goto(`http://localhost:${server.port}/#/jobs`);
  await expect(page.getByText("Paint the shed").first()).toBeVisible();
  await expect(page.getByText(/waiting|needs you|answer/i).first()).toBeVisible();
  await page.getByRole("link", { name: /Paint the shed|open/i }).first().click();
  await page.getByRole("button", { name: "Blue", exact: true }).click();
  await expect(page.getByRole("article").getByText("Painted it blue.")).toBeVisible();
  await page.goto(`http://localhost:${server.port}/#/jobs`);
  await expect(page.getByText(/finished/i).first()).toBeVisible();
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

test("a helper's line says which kind it is, what it was asked and what it may change", async ({ admin: page, server, script }) => {
  await page.goto(`http://localhost:${server.port}/#/agent`);
  await expect(box(page)).toBeVisible();
  script((request) => (String(request.messages[0]?.content).includes("# Your part") ? { text: "The header shows the date." } : request.messages.at(-1)?.role === "tool" ? { text: "All done." } : { calls: [{ name: "delegate", args: { helper: "builder", task: "Add the date to the header.", files: ["src/header.ts"] } }] }));
  await send(page, "add the date");
  const reply = page.getByRole("article");
  await expect(reply.getByText("All done.")).toBeVisible();
  await reply.getByText("Builder", { exact: true }).click();
  for (const text of ["The header shows the date.", "May change only", "src/header.ts"]) await expect(reply.getByText(text, { exact: true })).toBeVisible();
});

test("what a helper may change is shown while it waits, and when it was refused", async ({ admin: page, server, script }) => {
  await page.goto(`http://localhost:${server.port}/#/agent`);
  await expect(box(page)).toBeVisible();
  const asked = [{ helper: "painter", task: "Paint it.", files: ["walls"] }, { helper: "builder", task: "Go up.", files: ["../up"] }, { helper: "builder", task: "Slow job.", files: ["src"] }];
  script((request) => {
    if (String(request.messages[0]?.content).includes("# Your part")) return request.messages.at(-1)?.role === "tool" ? { text: "Built." } : { calls: [{ name: "write", args: { path: "src/a.txt", content: "a" } }] };
    const args = asked.shift();
    return args ? { calls: [{ name: "delegate", args }] } : { text: "All done." };
  });
  await send(page, "go");
  await expect(page.getByRole("region", { name: "Waiting for you" })).toBeVisible();
  const line = (text: string) => page.locator("details.tool").filter({ hasText: text });
  for (const text of ["Paint it.", "Go up.", "Slow job."]) await line(text).locator("summary").click();
  await expect(line("Paint it.").getByText(/"helper": "painter"[\s\S]*"walls"/)).toBeVisible();
  await expect(line("Go up.").getByText("../up", { exact: true })).toBeVisible();
  await expect(line("Slow job.").getByText("May change only", { exact: true })).toBeVisible();
  await expect(line("Slow job.").getByText("src", { exact: true })).toBeVisible();
  await page.screenshot({ path: "test-results/helper-waiting.png", fullPage: true });
});
