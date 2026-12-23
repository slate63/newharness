import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Page } from "@playwright/test";
import { enginesOf } from "../../packages/core/src/workspace/engines/engines.ts";
import type { CommandStatus } from "../../packages/protocol/src/index.ts";
import { TestClient } from "../fixtures/client.ts";
import type { FakeRequest } from "../fixtures/fake-model.ts";
import type { TestServer } from "../fixtures/server.ts";
import { box, expect, password, send } from "./helpers.ts";

export const last = (request: FakeRequest) => request.messages.at(-1);
/** The letters of the narrowest test are as wide as they get on any system. `addStyleTag` fails when the browser happens to say something about the policy of a frame meanwhile. */
export async function wideLetters(page: Page): Promise<void> {
  const font = await page.evaluate(() => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(":root { --sans: Verdana, 'DejaVu Sans', sans-serif !important; --mono: Verdana, 'DejaVu Sans Mono', monospace !important; }");
    document.adoptedStyleSheets.push(sheet);
    return getComputedStyle(document.body).fontFamily;
  });
  expect(font).toContain("Verdana");
}
/** What is wider than its place. */
const tooWide = `(() => {
  const inner = [...document.querySelectorAll(".transcript, .panel-body, dialog[open], .panel-head, .item-bar, .made-card, .file-view, .file-chip, .conversation > .screen-head")].filter((each) => each.scrollWidth > each.clientWidth);
  return [document.documentElement.scrollWidth > innerWidth ? "page" : "", ...inner.map((each) => each.className)].filter(Boolean);
})()`;
export const fits = async (page: Page) => expect(await page.evaluate(tooWide)).toEqual([]);

/** Commands need a sandbox, which this computer may not have: this one only puts files into the chat's folder. */
export async function setup(page: Page, server: TestServer) {
  const ada = new TestClient(server.port);
  await ada.signIn("signin", { username: "ada", password });
  await ada.connect();
  const { services } = server.core, space = services.spaces.get((await ada.call("server.info", {})).user.id);
  const status: CommandStatus = { engine: "sandbox", reason: "", background: true, network: false, device: null };
  /** Null takes the file away. */
  const makes: { files: Record<string, string | Buffer | null> } = { files: {} };
  enginesOf(services).set("sandbox", { status: () => status, open: (place) => ({
    status: () => status, longestMs: 1000, background: () => [], close: async () => {}, runInBackground: async () => ({ handle: "bg1", outputPath: "/spill/bg1.txt" }),
    run: async () => {
      const folder = place.roots().find((root) => root.inside === "/workspace")?.host as string;
      for (const [name, content] of Object.entries(makes.files)) {
        if (content === null) { rmSync(join(folder, name)); continue; }
        mkdirSync(dirname(join(folder, name)), { recursive: true }); writeFileSync(join(folder, name), content);
      }
      return { exitCode: 0, output: "done\n", timedOut: false, stopped: false };
    },
  }) });
  const chat = async () => {
    const { id } = await ada.call("conversations.create", { kind: "chat" });
    space.storeFor(id).update(id, { consents: ["run"] });
    await page.goto(`http://localhost:${server.port}/#/c/${id}`);
    await expect(box(page)).toBeVisible();
    return id;
  };
  /** One reply that runs a command, which makes these files, and then says this. */
  const making = async (files: typeof makes.files, text: string) => {
    makes.files = files;
    server.model.script = (request) => (last(request)?.role === "tool" ? { text } : { calls: [{ name: "run", args: { command: "python3 make_report.py" } }] });
    await send(page, "make it");
  };
  return { ada, services, space, chat, making, folderOf: (id: string) => join(space.conversationFolder(id), "scratch") };
}
