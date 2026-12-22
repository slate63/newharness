import { spawn } from "node:child_process";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import type { SetupStatus, SetupStep } from "../../packages/protocol/src/index.ts";
import { TestClient } from "../fixtures/client.ts";
import type { FakeRequest } from "../fixtures/fake-model.ts";
import type { TestServer } from "../fixtures/server.ts";
import { expect, password, send, test } from "./helpers.ts";

const step = (id: SetupStep["id"], state: SetupStep["state"]): SetupStep => ({ id, title: id, state, where: "#/settings/general", tool: "" });
const cleanup: (() => unknown)[] = [];
test.afterEach(async () => { for (const stop of cleanup.splice(0)) await stop(); });

const offer = (page: Page) => page.getByRole("region", { name: "Finish setting up" });
const begin = (page: Page) => page.getByRole("button", { name: "Set up with the assistant" });
const open = async (page: Page, server: TestServer, address: string) => { await page.goto(`http://localhost:${server.port}/#/${address}`); };

/** Adds the stand-in under the built-in server's name, and answers `setup.status` in its place. Both go once the real ones are here. */
async function standIn(page: Page, server: TestServer, status: () => SetupStatus): Promise<{ client: TestClient; id: string }> {
  const child = spawn(process.execPath, [join(import.meta.dirname, "../fixtures/mcp/setup-tools.ts")], { stdio: ["ignore", "pipe", "ignore"] });
  cleanup.push(() => child.kill());
  const port = await new Promise<number>((resolve) => child.stdout.once("data", (line: Buffer) => resolve((JSON.parse(line.toString()) as { port: number }).port)));
  const client = new TestClient(server.port);
  await client.signIn("signin", { username: "ada", password });
  await client.connect();
  cleanup.push(() => client.close());
  const { allowedPrivate } = await client.call("server.settings", {});
  await client.confirmed("server.updateSettings", { allowedPrivate: [...allowedPrivate, `127.0.0.1:${port}`] });
  const { id } = await client.confirmed("connectors.save", { name: "NewHarness", scope: "personal", transport: { type: "remote", url: `http://127.0.0.1:${port}/mcp`, headers: {}, secretHeaders: [], clientId: "" } });
  const { consent } = await client.confirmed("connectors.enable", { id, enabled: true });
  await client.confirmed("connectors.consent", { id, consent });
  await expect.poll(async () => (await client.call("connectors.list", {}))[0]?.state).toBe("ready");
  // Reading the setup never asks, as with the real server.
  await client.confirmed("connectors.setTool", { id, tool: "setup_status", setting: "allow" });
  await page.routeWebSocket(/\/api\/protocol/, (socket) => {
    const real = socket.connectToServer();
    socket.onMessage((message) => {
      const request = JSON.parse(String(message)) as { id: number; method: string };
      if (request.method === "setup.status") socket.send(JSON.stringify({ id: request.id, result: status() }));
      else real.send(message);
    });
  });
  await page.reload();
  return { client, id };
}

const said = (request: FakeRequest) => JSON.stringify(request.messages.at(-1));
const use = (name: string, args: object) => ({ calls: [{ name: "call_tool", args: { name: `newharness.${name}`, arguments: args } }] });
/** Does what the skill says, the way a model that follows it would. */
const follow = (request: FakeRequest) => {
  const last = said(request);
  if (last.includes("did not allow")) return { text: "That is fine. Nothing was changed. Another name, or skip it?" };
  if (last.includes("created")) return use("setup_status", {});
  if (last.includes("Tool: create_project")) return { text: "A project keeps chats and files together. Do you want to make one now?" };
  if (last.includes("Make a project: done")) return { text: "Setup is finished." };
  if (last.includes("call it Garden")) return use("create_project", { name: "Garden" });
  if (last.includes("call it Work")) return use("create_project", { name: "Work" });
  return use("setup_status", {});
};

test("the setup goes through a chat, one step at a time, and a declined card changes nothing", async ({ admin: page, server, script }) => {
  await standIn(page, server, () => ({ steps: [step("model", "done"), step("project", "todo"), step("people", "not-yours")], summary: "" }));
  script(follow);
  await expect(offer(page).getByText("1 step is left.")).toBeVisible();
  await begin(page).click();
  const reply = page.getByRole("article");
  await expect(reply.getByText("Do you want to make one now?")).toBeVisible();
  const first = JSON.stringify(server.model.requests[0]?.messages);
  expect(first).toContain("The user started a skill. Follow it now.");
  expect(first).toContain("newharness.setup_status");
  expect(first).toContain("Help me set up NewHarness.");

  await send(page, "yes, call it Work");
  await page.getByRole("button", { name: "Do not allow" }).click();
  await expect(reply.getByText("Nothing was changed.")).toBeVisible();
  await send(page, "yes, call it Garden");
  await page.getByRole("button", { name: /^allow once|^allow$/i }).first().click();
  await expect(reply.getByText("Setup is finished.")).toBeVisible();
  const last = JSON.stringify(server.model.requests.at(-1)?.messages);
  expect(last).toMatch(/created[^}]*Garden/);
  expect(last).not.toMatch(/created[^}]*Work/);
});

test("the offer leaves the first screen when closed, stays in Settings, and is remembered", async ({ admin: page, server }) => {
  await standIn(page, server, () => ({ steps: [step("backup", "optional"), step("people", "optional"), step("mcp", "todo")], summary: "" }));
  await expect(offer(page).getByText("2 steps are left.")).toBeVisible();
  await page.getByRole("button", { name: "Hide this" }).click();
  await expect(offer(page)).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("heading", { name: "New chat" })).toBeVisible();
  await open(page, server, "settings/general");
  await expect(begin(page)).toBeVisible();
  await page.getByRole("button", { name: "Hide this" }).click();
  await expect(offer(page)).toHaveCount(0);
});

test("the offer goes when nothing is left, and when the built-in MCP server is switched off", async ({ admin: page, server }) => {
  let steps = [step("project", "optional")];
  const { client, id } = await standIn(page, server, () => ({ steps, summary: "" }));
  await expect(begin(page)).toBeVisible();
  await client.confirmed("connectors.enable", { id, enabled: false });
  await expect(begin(page)).toHaveCount(0);
  await client.confirmed("connectors.enable", { id, enabled: true });
  await expect(begin(page)).toBeVisible();
  steps = [step("project", "done"), step("backup", "optional"), step("people", "not-yours")];
  await open(page, server, "settings/general");
  await expect(page.getByRole("heading", { name: "General" })).toBeVisible();
  await expect(begin(page)).toHaveCount(0);
});

// Uses nothing above but the offer and the script, so it proves the skill against the real tools.
test("the setup works with the real built-in MCP server", async ({ admin: page, server, script }) => {
  test.skip(true, "Needs the built-in MCP server and setup.status from the branch built-in-mcp. Remove this line when both are merged.");
  script((request) => {
    const last = said(request);
    if (request.messages.at(-1)?.role === "tool" && JSON.stringify(request.messages).includes("newharness.create_project\\\"")) return { text: "Your project is there." };
    if (last.includes("call it Garden")) return use("create_project", { name: "Garden" });
    return request.messages.at(-1)?.role === "tool" ? { text: "Do you want to make a project now?" } : use("setup_status", {});
  });
  await begin(page).click();
  await expect(page.getByRole("article").getByText("Do you want to make a project now?")).toBeVisible();
  const status = JSON.stringify(server.model.requests.at(-1)?.messages);
  for (const title of ["Make a project", "Plan a backup"]) expect(status).toContain(title);
  await send(page, "yes, call it Garden");
  await page.getByRole("region", { name: "Waiting for you" }).getByRole("button", { name: /allow/i }).first().click();
  await expect(page.getByRole("link", { name: "Garden" })).toBeVisible();
});
