import type { Page } from "@playwright/test";
import { shelfOf } from "../../packages/core/src/items/shelf.ts";
import type { TestServer } from "../fixtures/server.ts";
import { expect, test } from "./helpers.ts";

const spaceOf = ({ core: { services } }: TestServer) => services.spaces.get(services.accounts.users()[0]?.id as string);
/** A chat with a title and so many items. */
function chatWith(server: TestServer, title: string, items: number, projectId: string | null = null): string {
  const { services } = server.core, space = spaceOf(server);
  const model = services.connections.defaultModel(space.id);
  if (!model) throw new Error("There is no model.");
  const { id } = space.createConversation({ kind: "chat", title, pinned: false, incognito: false, projectId, workspaceId: null, model, window: "chat", effort: "medium", mode: "ask", instructions: "" });
  for (let i = 1; i <= items; i++) services.panel.create(space, id, { type: "markdown", title: `${title} ${i}`, content: "text", language: "" }, "user");
  services.engine.announce(space, id);
  return id;
}
const inLibrary = (server: TestServer) => { const space = spaceOf(server); return server.core.services.panel.list(space, shelfOf(space)).map(({ title }) => title).toSorted(); };
const dialog = (page: Page) => page.locator("dialog[open]");
const tick = (page: Page) => dialog(page).getByRole("checkbox");
const askToDelete = async (page: Page, title: string) => {
  await page.getByRole("button", { name: `More for ${title}` }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
};
const remove = (page: Page) => dialog(page).getByRole("button", { name: "Delete", exact: true }).click();
async function pictures(page: Page, name: string): Promise<void> {
  for (const width of [390, 1280]) for (const colorScheme of ["light", "dark"] as const) {
    await page.setViewportSize({ width, height: 860 });
    await page.emulateMedia({ colorScheme });
    await expect(tick(page)).toBeInViewport();
    await page.screenshot({ path: `test-results/keep-items-pictures/${name}-${width}-${colorScheme}.png`, animations: "disabled" });
  }
}

test("deleting a chat asks whether to keep what was made in it", async ({ admin: page, server }) => {
  const [trip] = [chatWith(server, "Trip", 3), chatWith(server, "Budget", 1), chatWith(server, "Talk", 0)];
  await askToDelete(page, "Trip");
  await expect(dialog(page).getByRole("checkbox", { name: "Keep the 3 items made here in the library" })).not.toBeChecked();
  await tick(page).check();
  await pictures(page, "chat");
  await remove(page);
  await expect(dialog(page)).toHaveCount(0);
  await expect.poll(() => inLibrary(server)).toEqual(["Trip 1", "Trip 2", "Trip 3"]);
  expect(spaceOf(server).has(trip)).toBe(false);

  await askToDelete(page, "Budget");
  await expect(dialog(page).getByRole("checkbox", { name: "Keep the item made here in the library" })).not.toBeChecked();
  await remove(page);
  await expect(page.getByRole("link", { name: "Budget" })).toHaveCount(0);
  expect(inLibrary(server)).toHaveLength(3);

  await askToDelete(page, "Talk");
  await expect(dialog(page).getByRole("button", { name: "Delete", exact: true })).toBeEnabled();
  await expect(tick(page)).toHaveCount(0);
});

test("deleting a project with its chats asks the same for all of them", async ({ admin: page, server }) => {
  const { services } = server.core, space = spaceOf(server);
  const { id } = services.projects.create(space, "Journey", "");
  const [, old] = [chatWith(server, "Trip", 2, id), chatWith(server, "Old", 1, id)];
  space.conversations.update(old, { archived: true });
  await page.goto(`http://localhost:${server.port}/#/project/${id}`);
  // The page was not told of a project that was made behind its back.
  await page.reload();
  await page.getByRole("button", { name: "Delete project" }).click();
  await expect(dialog(page)).toBeVisible();
  await expect(tick(page)).toHaveCount(0);
  await dialog(page).getByRole("radio", { name: "Delete them too" }).check();
  await expect(dialog(page).getByRole("checkbox", { name: "Keep the 3 items made here in the library" })).not.toBeChecked();
  await tick(page).check();
  await pictures(page, "project");
  await dialog(page).getByRole("button", { name: "Delete project" }).click();
  await expect.poll(() => inLibrary(server)).toEqual(["Old 1", "Trip 1", "Trip 2"]);
  expect(space.has(old)).toBe(false);
});
