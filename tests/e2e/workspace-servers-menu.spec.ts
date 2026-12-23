import type { ConnectorTransport } from "../../packages/protocol/src/index.ts";
import { startCounted } from "../fixtures/mcp/counted.ts";
import { box, expect, test } from "./helpers.ts";

test("the menu of the message box offers a workspace's MCP servers in its own work only", async ({ admin: page, server }) => {
  const [garden, mine] = [await startCounted("the garden"), await startCounted("the person")];
  const { services } = server.core;
  const { connectors, spaces, accounts, db, network, workspaceManager } = services;
  const { writeServerSettings, readServerSettings } = await import("../../packages/core/src/storage/settings.ts");
  writeServerSettings(db, { allowedPrivate: [...readServerSettings(db).allowedPrivate, ...[garden, mine].map(({ url }) => new URL(url).host)] });
  await network.apply();
  connectors.sourceProblem = () => undefined;
  const user = accounts.users()[0]?.id as string, space = spaces.get(user);
  const { id: workspaceId } = await workspaceManager.createScratch(space, "Garden");
  const add = async (url: string, source?: { kind: "workspace"; id: string; key: string; shown: string }) => {
    const transport: ConnectorTransport = { type: "remote", url, headers: {}, secretHeaders: [], clientId: "" };
    const { id } = await connectors.save(user, { name: "db", scope: "personal", transport, source });
    await connectors.enable(user, id, true);
    await connectors.consent(user, id, connectors.describe(user, id).consent);
    await expect.poll(() => connectors.describe(user, id).state).toBe("ready");
  };
  await add(garden.url, { kind: "workspace", id: workspaceId, key: "db", shown: "" });
  await add(mine.url);

  const line = (name: string) => page.getByRole("option").filter({ hasText: name });
  const notes = page.getByRole("option").filter({ hasText: "notes" });
  await box(page).fill("/db");
  await expect(line("/db:daily")).toBeVisible();
  await expect(line("/db-project:daily")).toHaveCount(0);
  await box(page).fill("@notes");
  await expect(notes).toHaveCount(1);

  await page.goto(`http://localhost:${server.port}/#/agent/${workspaceId}`);
  await page.reload();
  await expect(page.getByText("Garden").first()).toBeVisible();
  await box(page).fill("/db");
  await expect(line("/db:daily")).toBeVisible();
  await expect(line("/db-project:daily")).toBeVisible();
  await box(page).fill("@notes");
  await expect(notes).toHaveCount(2);
  for (const each of [garden, mine]) each.close();
});
