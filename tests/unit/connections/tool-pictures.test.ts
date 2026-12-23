import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CallToolResult } from "@modelcontextprotocol/client";
import type { FakeReply, FakeRequest } from "../../fixtures/fake-model.ts";
import { type leavingOn, startLeaving, stepsOf } from "../../fixtures/leaving.ts";
import { filePart, imagePart, startFiles } from "../../fixtures/mcp/files-http.ts";
import { png } from "../../fixtures/pictures.ts";

const cleanup: (() => unknown)[] = [];
let h: Awaited<ReturnType<typeof leavingOn>>;
let files: Awaited<ReturnType<typeof startFiles>>;
let connectorId: string;
const sees = async (vision: boolean) => {
  const { model: ref } = await h.ada.call("conversations.create", { kind: "chat" });
  await h.ada.call("models.updateModel", { ref, vision });
};
beforeAll(async () => {
  h = await startLeaving(cleanup);
  files = await startFiles();
  cleanup.push(files.close);
  await h.ada.confirmed("server.updateSettings", { allowedPrivate: [...(await h.ada.call("server.settings", {})).allowedPrivate, new URL(files.url).host] });
  connectorId = await h.save("Files", files.url);
  h.services.connectors.setTool(h.space.id, connectorId, "chart", "allow");
}, 60_000);
beforeEach(async () => { h.server.model.requests.length = 0; await sees(true); await h.ada.call("connectors.setPictures", { id: connectorId, pictures: true }); });
afterAll(async () => { for (const stop of cleanup) await stop(); });

type Call = { name: string; args: object };
const chart: Call = { name: "call_tool", args: { name: "files.chart", arguments: {} } };
const read = (path: string): Call => ({ name: "read", args: { path } });
const results = (id: string) => h.space.storeFor(id).path(id).flatMap((event) => (event.kind === "tool" ? [{ text: event.body.text, detail: (event.body.detail ?? {}) as { made?: string[]; toModel?: string[]; links?: { key: string }[] } }] : []));
const last = () => h.server.model.requests.at(-1) as FakeRequest;
const picturesIn = (request: FakeRequest) => request.messages.flatMap(({ content }) => (typeof content === "string" ? [] : (content ?? []).flatMap((part) => (part.type === "image_url" ? [part.image_url.url] : []))));
const asSent = (bytes: Buffer) => `data:image/png;base64,${bytes.toString("base64")}`;
/** One message, with these calls in the first step of the answer. */
async function go(id: string, calls: Call[], content?: CallToolResult["content"]) {
  if (content) files.answers.tool = { content };
  await h.go(id, (request): FakeReply => (calls.length && !stepsOf(request) && !picturesSince(request) ? { calls } : { text: "Done." }));
  return results(id).at(-1) as ReturnType<typeof results>[number];
}
/** Whether the last message holds pictures of results, so that it is not one the person wrote. */
const picturesSince = ({ messages }: FakeRequest) => JSON.stringify(messages.at(-1)?.content ?? "").includes("Pictures from the results above");
/** Each request repeats the one before it to the byte, and only adds to it. */
function growsOnly(requests: readonly FakeRequest[]): void {
  for (const [index, { messages, tools }] of requests.slice(1).entries()) {
    const before = requests[index] as FakeRequest;
    expect(JSON.stringify(tools)).toBe(JSON.stringify(before.tools));
    expect(messages.slice(0, before.messages.length).map((each) => JSON.stringify(each))).toEqual(before.messages.map((each) => JSON.stringify(each)));
  }
}
const kept = async (id: string) => (await h.services.spaces.made.list(h.space, id)).files;

describe("pictures that a tool of an MCP server returns", () => {
  it("follow the last result of the step for a model that sees", async () => {
    const id = await h.chat();
    const { detail } = await go(id, [chart, { name: "find", args: { kind: "tools", query: "chart" } }], [{ type: "text", text: "Here it is." }, imagePart(png(20, 10))]);
    const [first] = results(id);
    expect(first?.text).toBe(`<source name="files.chart">\nHere it is.\n[Picture kept: /received/chart.png, ${png(20, 10).length} bytes]\n</source>`);
    expect(first?.detail.toModel).toEqual(first?.detail.made);
    expect(first?.detail.toModel).toHaveLength(1);
    expect(detail.toModel).toBeUndefined();
    expect(last().messages.slice(-3).map(({ role }) => role)).toEqual(["tool", "tool", "user"]);
    expect(last().messages.at(-1)?.content).toEqual([{ type: "text", text: "Pictures from the results above, in order: chart.png." }, { type: "image_url", image_url: { url: asSent(png(20, 10)) } }]);
  });

  it("are only named to a model that cannot see, which is told why", async () => {
    await sees(false);
    const id = await h.chat();
    const { text, detail } = await go(id, [chart], [{ type: "text", text: "Here it is." }, imagePart(png(20, 10))]);
    expect(text).toBe(`<source name="files.chart">\nHere it is.\n[Picture kept: /received/chart.png, ${png(20, 10).length} bytes. chart.png is a picture (20 × 10). You cannot see pictures. The user can see it in the chat.]\n</source>`);
    expect(detail).toMatchObject({ made: [expect.any(String)], toModel: [] });
    expect(h.server.model.requests.flatMap(picturesIn)).toEqual([]);
  });

  it("are four at most of one result, and all are kept", async () => {
    const id = await h.chat();
    const { text, detail } = await go(id, [chart], Array.from({ length: 5 }, (_, index) => imagePart(png(10 + index, 10))));
    expect(detail.made).toHaveLength(5);
    expect(detail.toModel).toEqual(detail.made?.slice(0, 4));
    expect(text.split("\n").at(-2)).toMatch(/^\[Picture kept: \/received\/chart \(5\)\.png, \d+ bytes\. Not shown to you, because only the first 4 pictures of a result can be\.\]$/);
    expect(picturesIn(last())).toEqual([0, 1, 2, 3].map((index) => asSent(png(10 + index, 10))));
  });

  it("leave the messages before them the same to the byte, however long the conversation gets and whatever is switched later", async () => {
    const id = await h.chat();
    await go(id, [chart], [imagePart(png(20, 10)), imagePart(png(30, 10))]);
    await h.ada.call("connectors.setPictures", { id: connectorId, pictures: false });
    for (let turn = 0; turn < 7; turn++) await go(id, [chart], [{ type: "text", text: `Turn ${turn}` }, imagePart(png(40, 10))]);
    expect(h.space.storeFor(id).path(id).length).toBeGreaterThan(20);
    growsOnly(h.server.model.requests);
    expect(picturesIn(last())).toEqual([asSent(png(20, 10)), asSent(png(30, 10))]);
  });

  it("are sent in a fork too", async () => {
    const id = await h.chat();
    await go(id, [chart], [imagePart(png(20, 10))]);
    const fork = (await h.ada.call("conversations.fork", { id })).id;
    await go(fork, []);
    expect(picturesIn(last())).toEqual([asSent(png(20, 10))]);
  });

  it("are not shown when they are for the user alone", async () => {
    const id = await h.chat();
    const { text, detail } = await go(id, [chart], [{ ...imagePart(png(20, 10)), annotations: { audience: ["user"] } }]);
    expect(text).toContain("[Shown to the user only]");
    expect(detail.made).toHaveLength(1);
    expect(detail.toModel ?? []).toEqual([]);
    expect(h.server.model.requests.flatMap(picturesIn)).toEqual([]);
  });

  it("follow a link that is read", async () => {
    const id = await h.chat();
    const { detail } = await go(id, [chart], [{ type: "resource_link", uri: "files://all", name: "all" }]);
    files.answers.resource = { contents: [{ uri: "files://all/plan.png", blob: png(50, 10).toString("base64") }] };
    const path = `/links/${detail.links?.[0]?.key}`;
    const shown = await go(id, [read(path)]);
    expect(shown.detail.toModel).toEqual(shown.detail.made);
    expect(picturesIn(last())).toEqual([asSent(png(50, 10))]);

    await h.ada.call("connectors.setPictures", { id: connectorId, pictures: false });
    files.answers.resource = { contents: [{ uri: "files://all/other.png", blob: png(60, 10).toString("base64") }] };
    const hidden = await go(id, [read(path)]);
    expect(hidden.text).toContain("Not shown to you.]");
    expect(hidden.detail).toMatchObject({ made: [expect.any(String)], toModel: [] });
    expect(picturesIn(last())).toEqual([asSent(png(50, 10))]);
  });
});

describe("with pictures of an MCP server switched off", () => {
  beforeEach(async () => { expect(await h.ada.call("connectors.setPictures", { id: connectorId, pictures: false })).toMatchObject({ id: connectorId, pictures: false }); });

  it("the model reads only that one came, and it is still kept", async () => {
    const id = await h.chat();
    const { text, detail } = await go(id, [chart], [imagePart(png(20, 10)), filePart("files://plan.txt", Buffer.from("x"))]);
    expect(text).toBe(`<source name="files.chart">\n[Picture kept: /received/chart.png, ${png(20, 10).length} bytes. Not shown to you.]\n[File kept: /received/plan.txt, 1 byte]\n</source>`);
    expect(detail.toModel).toEqual([]);
    expect(detail.made).toHaveLength(2);
    expect((await kept(id)).map(({ path }) => path).sort()).toEqual(["/received/chart.png", "/received/plan.txt"]);
    expect(h.server.model.requests.flatMap(picturesIn)).toEqual([]);
  });

  it("the model cannot look at the kept file with read either, also in a fork, until it is switched on again", async () => {
    const id = await h.chat();
    await go(id, [chart], [imagePart(png(20, 10))]);
    const fork = (await h.ada.call("conversations.fork", { id })).id;
    for (const each of [id, fork]) {
      const { text, detail } = await go(each, [read("/received/chart.png")]);
      expect(text).toBe("chart.png came from an MCP server whose pictures are not shown to you. The user can see it in the chat, and can attach it to a message.");
      expect(detail.toModel).toEqual([]);
    }
    expect(h.server.model.requests.flatMap(picturesIn)).toEqual([]);
    await h.ada.call("connectors.setPictures", { id: connectorId, pictures: true });
    await go(id, [read("/received/chart.png")]);
    expect(picturesIn(last())).toEqual([asSent(png(20, 10))]);
  });

  it("an exact copy under another name is not shown either, and another picture of the workspace is", async () => {
    const id = await h.chat();
    await go(id, [chart], [imagePart(png(20, 10))]);
    const folder = join(h.space.conversationFolder(id), "scratch");
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "copy.png"), png(20, 10));
    await writeFile(join(folder, "other.png"), png(10, 20));
    expect((await go(id, [read("/workspace/copy.png")])).detail.toModel).toEqual([]);
    expect(h.server.model.requests.flatMap(picturesIn)).toEqual([]);
    expect((await go(id, [read("/workspace/other.png")])).detail.toModel).toHaveLength(1);
    expect(picturesIn(last())).toEqual([asSent(png(10, 20))]);
  });

  it("one that came before it was switched off is not looked at again", async () => {
    await h.ada.call("connectors.setPictures", { id: connectorId, pictures: true });
    const id = await h.chat();
    await go(id, [chart], Array.from({ length: 5 }, (_, index) => imagePart(png(10 + index, 10))));
    await h.ada.call("connectors.setPictures", { id: connectorId, pictures: false });
    expect((await go(id, [read("/received/chart (5).png")])).detail.toModel).toEqual([]);
    expect(picturesIn(last())).toHaveLength(4);
  });

  it("one whose smaller copy is still being made when it is switched off is not shown, nor one that was ready before it", async () => {
    await h.ada.call("connectors.setPictures", { id: connectorId, pictures: true });
    const id = await h.chat();
    const ended = go(id, [chart], [imagePart(png(20, 10)), imagePart(png(3000, 2000))]);
    const large = async () => (await kept(id)).find(({ picture }) => picture?.width === 3000);
    let file = await large();
    while (!file) { await new Promise((resolve) => setTimeout(resolve, 20)); file = await large(); }
    // It is waited for from the moment after it was kept.
    await new Promise((resolve) => setTimeout(resolve, 200));
    await h.ada.call("connectors.setPictures", { id: connectorId, pictures: false });
    const copy = png(900, 600);
    h.services.spaces.pictures.keepView(h.space, id, file.id, copy, { mediaType: "image/png", width: 900, height: 600, moving: false });
    const { text, detail } = await ended;
    expect(text.split("came from an MCP server whose pictures are not shown to you.")).toHaveLength(3);
    expect(detail.toModel).toEqual([]);
    expect(h.server.model.requests.flatMap(picturesIn)).toEqual([]);
  });

  it("the switch is each person's own, is on for one that was added before there was a switch, and is not there for the app's own", async () => {
    const list = await h.ada.call("connectors.list", {});
    expect(list.find(({ id }) => id === connectorId)?.pictures).toBe(false);
    expect(list.find(({ transport }) => transport.type === "built-in")).not.toHaveProperty("pictures");
    const { db } = h.space;
    const before = String(db.get("SELECT body FROM connector_choices WHERE connector_id = ?", connectorId)?.body);
    const { pictures, ...older } = JSON.parse(before) as Record<string, unknown>;
    expect(pictures).toBe(false);
    db.run("UPDATE connector_choices SET body = ? WHERE connector_id = ?", JSON.stringify(older), connectorId);
    expect((await h.ada.call("connectors.list", {})).find(({ id }) => id === connectorId)?.pictures).toBe(true);
  });
});
