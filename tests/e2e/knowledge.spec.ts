import { helpersOf } from "../../packages/core/src/helpers/own.ts";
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

test("a note that a helper proposes names the helper, waits while its notes are full, and is no memory", async ({ admin: page, server }) => {
  const { services } = server.core;
  await send(page, "Hello");
  await expect(page.getByRole("article").getByText("Hello from the model.")).toBeVisible();
  const space = services.spaces.get(services.accounts.users()[0]?.id as string);
  const helpers = helpersOf(services);
  const { id } = helpers.save(space, { text: "---\nname: release-notes\ndescription: Writes release notes\nmemory: true\n---\nWrite them.\n" });
  helpers.update(space, { id, notes: "word ".repeat(680) });
  const text = "The changes of each version stand in CHANGES.md, the newest at the top.";
  services.memories.proposeNote(space, { helperId: id, text, conversationId: space.conversations.all()[0]?.id as string, from: "outside" });
  services.bus.toUser(space.id, { type: "memory.changed", proposals: services.memories.proposals(space) });
  const card = page.getByRole("group", { name: "release-notes wants to remember" });
  await expect(card.getByText(text)).toBeVisible();
  for (const colorScheme of ["light", "dark"] as const) for (const width of [390, 1280]) {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width, height: 800 });
    // On a phone the menu slides out of the way first.
    if (width === 390) await expect(page.getByPlaceholder("Search conversations")).not.toBeInViewport();
    await expect(card.getByRole("button", { name: "Discard" })).toBeInViewport();
    await page.screenshot({ path: test.info().outputPath(`${colorScheme}-${width}.png`) });
  }
  await card.getByRole("button", { name: "Keep", exact: true }).click();
  await expect(page.getByText("The notes of release-notes are full. Shorten them first.").first()).toBeVisible();
  await expect(card).toBeVisible();
  helpers.update(space, { id, notes: "" });
  await card.getByRole("button", { name: "Keep", exact: true }).click();
  await expect(card).toBeHidden();
  expect(helpers.find(space, {}, "release-notes")?.notes).toBe(`- ${text}`);
  await page.goto(`http://localhost:${server.port}/#/memory`);
  await expect(page.getByText("Nothing is remembered yet.")).toBeVisible();
});
