import { FakeHolder, folderOf } from "../fixtures/holder-temp.ts";
import { expect, send, test } from "./helpers.ts";

// Temporary: shows once how the question of a computer looks in the page. It goes away again before the change is finished.
for (const [width, height, scheme] of [[1280, 800, "light"], [390, 780, "dark"]] as const) {
  test(`a computer's question is shown and answered at ${width}`, async ({ admin: page, server, script }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme });
    const user = server.core.services.accounts.users()[0]!;
    const mac = new FakeHolder(server, user.id, "device-of-ada");
    mac.files.set("/workspace/a.txt", "one\ntwo\n");
    mac.folders = [folderOf("folder-1", { mode: "ask", answersFromWeb: true })];
    mac.answer = (call) => (call.do === "writeText" ? { never: true } : undefined);
    await mac.connect();
    await page.goto(`http://localhost:${server.port}/#/agent`);
    await page.getByRole("button", { name: /Location/ }).click();
    await page.getByRole("menuitemradio", { name: /Papers/ }).or(page.getByRole("menuitem", { name: /Papers/ })).first().click();
    script((_request, index) => (index === 0 ? { calls: [{ name: "edit", args: { path: "a.txt", old_text: "two", new_text: "three" } }] } : { text: "Changed there." }));
    await send(page, "change it");
    await expect.poll(() => mac.did("writeText").length).toBe(1);
    const { n } = mac.calls.at(-1)!;
    const card = page.getByRole("group", { name: "Asking on MacBook" });
    const picture = async (name: string) => { await card.scrollIntoViewIfNeeded(); await test.info().attach(`${name}-${width}-${scheme}`, { body: await page.screenshot(), contentType: "image/png" }); };
    const fits = async () => { expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true); };
    // Only there.
    mac.ask(n, "Change a.txt?", "@@ -1,2 +1,2 @@\n one\n-two\n+three\n", { answerable: false });
    await expect(card.getByText("Answer it there.")).toBeVisible();
    await expect(card.getByText("Change a.txt?")).toBeVisible();
    await expect(card.getByText(/Waiting since/)).toBeVisible();
    await expect(card.locator("time")).toHaveAttribute("datetime", /^\d{4}-/);
    await expect(card.getByText("three")).toBeVisible();
    await expect(card.getByRole("button", { name: /allow/i })).toHaveCount(0);
    await fits(); await picture("there");
    // Nothing of what the computer sends is a part of the page, and no line is left out.
    mac.ask(n, "Change <b>a.txt</b>?", "--- a.txt\n+++ <img src=x onerror=alert(1)>\n@@ -1 +1 @@\n-two\n+th\u202Eree\n");
    await expect(card.getByText("Change <b>a.txt</b>?")).toBeVisible();
    await expect(card.locator("pre")).toContainText("+++ <img src=x onerror=alert(1)>");
    await expect(card.locator("pre")).toContainText("+th[U+202E]ree");
    await expect(card.locator("img, b, script, a")).toHaveCount(0);
    await fits(); await picture("here");
    // It goes away when it was answered there.
    mac.closed(n);
    await expect(card).toHaveCount(0);
    mac.ask(n, "Change a.txt?", "@@ -1,2 +1,2 @@\n one\n-two\n+three\n");
    await card.getByRole("textbox").fill("Not today");
    await card.getByRole("button", { name: "Do not allow" }).click();
    await expect(card).toHaveCount(0);
    await expect.poll(() => mac.answers).toMatchObject([{ n, allow: false, feedback: "Not today" }]);
    mac.ask(n, "Change a.txt, again?", "x", { subjectKind: "text" });
    await card.getByRole("button", { name: "Allow", exact: true }).click();
    await expect.poll(() => mac.answers.at(-1)).toMatchObject({ n, allow: true });
    mac.done(n, { created: false });
    await expect(page.getByRole("article").getByText("Changed there.")).toBeVisible();
    await expect(card).toHaveCount(0);
  });
}
