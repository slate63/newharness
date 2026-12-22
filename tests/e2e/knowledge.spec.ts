import { box, expect, send, test } from "./helpers.ts";

test("a project's file reaches the model, and an attachment too", async ({ admin: page, server }) => {
  await page.getByRole("button", { name: /new project/i }).first().click();
  await page.locator("dialog[open]").getByRole("textbox").first().fill("Handbook");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Handbook" })).toBeVisible();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: /add files|upload/i }).first().click();
  await (await chooser).setFiles({ name: "facts.md", mimeType: "text/markdown", buffer: Buffer.from("The code word is marmalade.") });
  await expect(page.getByText("facts.md").first()).toBeVisible();
  await page.getByRole("button", { name: /new chat in|new chat/i }).or(page.getByRole("link", { name: /new chat in/i })).last().click();
  const second = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Attach files" }).click();
  await (await second).setFiles({ name: "note.txt", mimeType: "text/plain", buffer: Buffer.from("Attached quokka note") });
  await send(page, "What do you know?");
  await expect(page.getByRole("article").getByText("Hello from the model.")).toBeVisible();
  const text = JSON.stringify(server.model.requests.at(-1)?.messages);
  expect(text).toContain("marmalade");
  expect(text).toContain("Attached quokka note");
});

test("a proposed memory is kept from its card and then listed", async ({ admin: page, server, script }) => {
  script((request) => (request.messages.at(-1)?.role === "tool" ? { text: "Proposed." } : { calls: [{ name: "note", args: { text: "The user likes rye bread." } }] }));
  await send(page, "I like rye bread");
  await expect(page.getByText("The user likes rye bread.").first()).toBeVisible();
  await expect(box(page)).toBeVisible();
  await page.getByRole("button", { name: /^keep/i }).first().click();
  await page.goto(`http://localhost:${server.port}/#/memory`);
  await expect(page.getByText("The user likes rye bread.").first()).toBeVisible();
});
