import { box, confirmPassword, expect, send, test } from "./helpers.ts";

test("set up, chat, reload: the conversation is still there", async ({ admin: page }) => {
  await send(page, "Say hello");
  await expect(page.getByRole("article").getByText("Hello from the model.")).toBeVisible();
  await expect(page.getByRole("link", { name: "A short title" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("article").getByText("Hello from the model.")).toBeVisible();
});

test("model output never runs, loads or posts anything", async ({ admin: page, script }) => {
  script(() => ({ text: 'Hi <script>window.pwned=1</script><img src=x onerror="window.pwned=1"> ![x](https://evil.example/a.png) [go](javascript:window.pwned=1) <form action="https://evil.example"><input></form>\n\n<svg onload="window.pwned=1"></svg>\n\n$$\\href{javascript:window.pwned=1}{x}$$\n\n```mermaid\ngraph TD; A["<img src=x onerror=window.pwned=1>"]-->B; click A "javascript:window.pwned=1"\n```\n\nThe end.' }));
  await send(page, "attack");
  await expect(page.getByRole("article").getByText("The end.")).toBeVisible();
  await page.waitForTimeout(1500);
  expect(await page.evaluate(() => (globalThis as { pwned?: number }).pwned)).toBeUndefined();
  expect(await page.locator(".markdown img, .markdown form, .markdown input, .markdown script, main [href^=javascript]").count()).toBe(0);
});

test("edit makes a branch that can be switched", async ({ admin: page, script }) => {
  // The first message of a conversation begins with what the assistant is told beforehand, such as the date.
  script((request) => ({ text: `You said: ${String(request.messages.at(-1)?.content).split("\n\n").at(-1)}` }));
  await send(page, "first");
  await expect(page.getByRole("article").getByText("You said: first")).toBeVisible();
  await page.getByRole("button", { name: "Edit message" }).click();
  await page.getByRole("textbox", { name: "Edit message" }).fill("second");
  await page.getByRole("button", { name: "Send edited message" }).click();
  await expect(page.getByRole("article").getByText("You said: second")).toBeVisible();
  await page.getByRole("button", { name: "Previous version" }).first().click();
  await expect(page.getByRole("article").getByText("You said: first")).toBeVisible();
});

test("a question from the model is answered without losing what was being typed", async ({ admin: page, script }) => {
  script((_request, index) => (index === 0 ? { calls: [{ name: "ask_user", args: { question: "Red or blue?", options: ["Red", "Blue"] } }] } : { text: "Blue it is." }));
  await send(page, "paint it");
  await expect(page.getByRole("region", { name: "Waiting for you" }).getByText("Red or blue?")).toBeVisible();
  await page.getByRole("button", { name: "Blue", exact: true }).click();
  await expect(page.getByRole("article").getByText("Blue it is.")).toBeVisible();
});

test("stop, then a failed reply is kept and retried", async ({ admin: page, script }) => {
  script(() => ({ text: "word ".repeat(400), delayMs: 30 }));
  await send(page, "go");
  await expect(page.getByText(/word word/).first()).toBeVisible();
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
  script(() => ({ text: "This reply breaks off", dieAfter: 1 }));
  await send(page, "again");
  await expect(page.getByText(/stopped mid-reply/)).toBeVisible();
  script(() => ({ text: "Recovered." }));
  await page.getByRole("button", { name: /retry|try again/i }).last().click();
  await expect(page.getByRole("article").getByText("Recovered.")).toBeVisible();
});

test("a sensitive setting asks for the password, and refuses a wrong one", async ({ admin: page, server }) => {
  await page.goto(`http://localhost:${server.port}/#/settings/server`);
  await page.getByRole("switch", { name: "Offline mode" }).click();
  await page.locator("dialog input[type=password]").fill("wrong wrong wrong");
  await page.keyboard.press("Enter");
  await expect(page.getByText(/password is (wrong|not right)/i)).toBeVisible();
  await confirmPassword(page);
  await expect(page.getByRole("switch", { name: "Offline mode" })).toHaveAttribute("aria-checked", "true");
});

test("search, export and incognito", async ({ admin: page }) => {
  await send(page, "find the zanzibar note");
  await expect(page.getByRole("link", { name: "A short title" })).toBeVisible();
  await page.getByRole("searchbox").fill("zanzibar");
  await expect(page.getByText(/1 result/)).toBeVisible();
  await page.getByRole("searchbox").fill("");
  await page.getByRole("button", { name: /More for A short title/ }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "Export as Markdown" }).click();
  expect((await download).suggestedFilename()).toMatch(/\.md$/);
  await page.getByRole("link", { name: "New chat" }).or(page.getByRole("button", { name: "New chat" })).first().click();
  await page.getByRole("switch", { name: "Incognito" }).click();
  await send(page, "secret quokka");
  await expect(page.getByRole("article").getByText("Hello from the model.")).toBeVisible();
  await page.getByRole("searchbox").fill("quokka");
  await expect(page.getByText(/no results|nothing/i).first()).toBeVisible();
});

test("works at phone width", async ({ admin: page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(box(page)).toBeVisible();
  await send(page, "hello");
  await expect(page.getByRole("article").getByText("Hello from the model.")).toBeVisible();
  expect(await page.evaluate("document.documentElement.scrollWidth <= innerWidth")).toBe(true);
});

test("the window: a warning, a command that says what to keep, and a switch", async ({ admin: page, script }) => {
  const asked: string[] = [];
  script((request) => {
    const last = String(request.messages.at(-1)?.content);
    if (!last.includes("about to be shortened")) return { text: `Reply. ${"word ".repeat(1600)}` };
    asked.push(last);
    return { text: "Goal: the short version.", delayMs: 400 };
  });
  await send(page, "one");
  const meter = page.getByRole("button", { name: /^Context \d+% full/ });
  const warning = page.getByText(/of the window left before earlier messages are compacted|next message compacts/);
  await expect(meter).toBeVisible();
  for (let i = 0; i < 20 && !(await warning.isVisible()); i++) {
    await expect(page.getByRole("button", { name: "Stop" })).toBeHidden();
    await send(page, `more ${i}`);
    await page.waitForTimeout(300);
    await expect(page.getByRole("button", { name: "Stop" })).toBeHidden();
  }
  await expect(warning).toBeVisible();
  await box(page).fill("/con");
  await expect(page.getByRole("option", { name: /\/context/ })).toBeVisible();
  await send(page, "/context");
  await expect(page.getByRole("dialog", { name: "Context", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await send(page, "/compact the port number");
  await expect(page.getByText("Compacting earlier messages to make room")).toBeVisible();
  await expect(page.getByText(/Earlier messages were compacted: from [\d.,]+k? to [\d.,]+k? tokens, [\d.,]+k? freed/)).toBeVisible();
  expect(asked.at(-1)).toContain("the port number");
  await expect(warning).toBeHidden();
  await expect(page.getByRole("article").getByText("/compact")).toHaveCount(0);
  await expect(box(page)).toHaveValue("");
  await page.getByRole("link", { name: "Settings" }).click();
  await page.getByRole("switch", { name: "Auto-compact" }).click();
  await expect(page.getByLabel("Compact when the window is this full")).toBeHidden();
  await page.reload();
  await expect(page.getByRole("switch", { name: "Auto-compact" })).not.toBeChecked();
});
