import { getCACertificates, setDefaultCACertificates } from "node:tls";
import type { CallToolResult } from "@modelcontextprotocol/client";
import type { Fetch } from "../../../packages/runtime/src/index.ts";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type ServiceEntry, services, type Upload } from "../../../packages/core/src/connectors/services.ts";
import { carryOut } from "../../../packages/core/src/connectors/upload.ts";
import { member } from "../../fixtures/assistant.ts";
import type { FakeReply } from "../../fixtures/fake-model.ts";
import { startLeaving, stepsOf } from "../../fixtures/leaving.ts";
import { startUploads } from "../../fixtures/mcp/upload-http.ts";

const png = Buffer.concat([Buffer.from("89504e470d0a1a0a0000000d4948445200000002000000020806000000", "hex"), Buffer.from([0, 255, 10, 13, 34])]);
const recipe = (hosts: string[], rest: Partial<Upload> = {}): Upload => ({
  tool: "place_picture", argument: "asset", start: { tool: "create_upload", name: "filename", bytes: "size", mediaType: "type" },
  address: "/upload/url", reference: "/upload/id", method: "PUT", field: null, hosts, ...rest,
});

describe("one upload", () => {
  const file = { path: "/a/plan.png", name: "plan.png", bytes: png.length, mediaType: "image/png", sha256: "" };
  type Sent = { url: string; init: Parameters<Fetch>[1] };
  async function carried(answer: Record<string, unknown>, rest: Partial<Upload> = {}, given = file, status = 200) {
    const sent: Sent[] = [], calls: [string, Record<string, unknown>][] = [];
    const call = async (tool: string, args: Record<string, unknown>): Promise<CallToolResult> => { calls.push([tool, args]); return { content: [], structuredContent: answer }; };
    const fetch: Fetch = async (url, init) => { sent.push({ url, init }); return new Response(null, { status }); };
    const end = await carryOut(recipe(["files.example"], rest), given, png, call, fetch).then((reference) => ({ reference }), (error: Error) => ({ problem: error.message }));
    return { sent, calls, end };
  }
  const answer = (url: unknown, id: unknown = "asset-7") => ({ upload: { url, id } });

  it("asks for an address, sends the file and gives the reference", async () => {
    const { sent, calls, end } = await carried(answer("https://files.example/put/7?signature=x"));
    expect(calls).toEqual([["create_upload", { filename: "plan.png", size: png.length, type: "image/png" }]]);
    expect(sent).toEqual([{ url: "https://files.example/put/7?signature=x", init: { method: "PUT", headers: { "content-type": "image/png" }, body: new Uint8Array(png) } }]);
    expect(end).toEqual({ reference: "asset-7" });
  });
  it("sends a form where the service wants one, and no name of a file can add to it", async () => {
    const { sent } = await carried(answer("https://files.example/"), { method: "POST", field: "file" }, { ...file, name: 'a"\r\nX-Other: 1.png' });
    const { headers, body } = sent[0]?.init ?? {};
    const form = await new Response(body as Uint8Array<ArrayBuffer>, { headers: headers ?? {} }).formData();
    expect([...form.keys()]).toEqual(["file"]);
    const part = form.get("file") as File;
    expect([part.type, Buffer.from(await part.arrayBuffer()).equals(png)]).toEqual(["image/png", true]);
    expect(Buffer.from(body as Uint8Array).toString("latin1")).toContain('filename="a%22%0D%0AX-Other: 1.png"');
  });
  it("says that it is finished where the service wants to hear that", async () => {
    expect((await carried(answer("https://files.example/"), { finish: { tool: "finish_upload", reference: "id" } })).calls.at(-1)).toEqual(["finish_upload", { id: "asset-7" }]);
  });
  it.each([
    ["https://files.example.evil.example/x", "The service named an upload address on files.example.evil.example, which was not agreed to. Nothing was sent."],
    ["https://sub.files.example/x", "The service named an upload address on sub.files.example, which was not agreed to. Nothing was sent."],
    ["https://files.example:8443/x", "The service named an upload address on files.example:8443, which was not agreed to. Nothing was sent."],
    ["https://files.example@evil.example/x", "The service named an upload address that cannot be used. Nothing was sent."],
    ["https://ada:secret@files.example/x", "The service named an upload address that cannot be used. Nothing was sent."],
    ["http://files.example/x", "The service named an upload address without encryption. Nothing was sent."],
    ["/put/7", "The service named no upload address. Nothing was sent."],
    [undefined, "The service named no upload address. Nothing was sent."],
  ])("sends nothing to %s", async (url, problem) => {
    const { sent, end } = await carried(answer(url));
    expect([sent, end]).toEqual([[], { problem }]);
  });
  it("sends nothing when there would be nothing to give to the tool", async () => {
    for (const id of [null, "", { a: 1 }]) expect(await carried(answer("https://files.example/", id))).toMatchObject({ sent: [], end: { problem: "The service gave no reference for the file. Nothing was sent." } });
  });
  it("fails when the file was not taken, and does not finish", async () => {
    const { calls, end } = await carried(answer("https://files.example/"), { finish: { tool: "finish_upload", reference: "id" } }, file, 403);
    expect(end).toEqual({ problem: "files.example did not take the file (status 403)." });
    expect(calls).toHaveLength(1);
  });
});

describe("a tool whose service wants files at an address of its own", () => {
  const cleanup: (() => unknown)[] = [];
  let h: Awaited<ReturnType<typeof startLeaving>>, service: Awaited<ReturnType<typeof startUploads>>, id: string, entry: ServiceEntry;
  beforeAll(async () => {
    h = await startLeaving(cleanup);
    service = await startUploads();
    cleanup.push(service.close);
    const usual = getCACertificates("default");
    setDefaultCACertificates([...usual, service.cert]);
    cleanup.push(() => setDefaultCACertificates(usual));
    const files = new URL(service.files).host;
    await h.ada.confirmed("server.updateSettings", { allowedPrivate: [...(await h.ada.call("server.settings", {})).allowedPrivate, new URL(service.url).host, files, new URL(service.unencrypted).host] });
    entry = { ...(services[0] as ServiceEntry), id: "test-drawings", name: "Drawings", uploads: [recipe([files], { finish: { tool: "finish_upload", reference: "id" } })] };
    services.push(entry);
    cleanup.push(() => { services.splice(services.indexOf(entry), 1); });
    id = await h.save("Drawings", service.url);
    const { name, scope, transport } = h.services.connectors.describe(h.space.id, id);
    await h.services.connectors.save(h.space.id, { id, name, scope, transport: { ...transport, headers: { Authorization: "Bearer key-of-ada" } } as never, serviceId: entry.id });
    const state = async () => (await h.ada.call("connectors.list", {})).find((each) => each.id === id);
    await vi.waitFor(async () => { const now = await state(); if (now?.state === "needs-consent") await h.ada.confirmed("connectors.consent", { id, consent: now.consent }); expect(now?.state).toBe("ready"); }, { timeout: 10_000 });
    h.services.connectors.setTool(h.space.id, id, "place_picture", "allow");
  }, 60_000);
  afterAll(async () => { for (const stop of cleanup) await stop(); });
  beforeEach(() => { service.arrived.length = 0; service.calls.length = 0; Object.assign(service.state, { address: undefined, status: 200, refuses: undefined, meanwhile: () => {} }); });

  const places = (asset: unknown): FakeReply => ({ calls: [{ name: "call_tool", args: { name: "drawings.place_picture", arguments: { drawing: "Garden", asset } } }] });
  const lastOf = (chat: string) => { const event = h.space.storeFor(chat).path(chat).findLast((each) => each.kind === "tool"); if (event?.kind !== "tool") throw new Error("No result."); return event.body; };
  async function placed(answer = { allow: true }, asset: unknown = { file: "/attachments/plan.png" }) {
    const chat = await h.chat();
    expect((await h.ada.http("POST", `/api/upload?conversation=${chat}&name=plan.png`, png)).status).toBe(200);
    const cards = await h.go(chat, (request) => (stepsOf(request) ? { text: "Done." } : places(asset)), answer);
    return { chat, cards, result: lastOf(chat) };
  }

  it("gets the reference, the bytes arrive at the address, and one card stands for all of it", async () => {
    const { chat, cards, result } = await placed();
    expect(result).toMatchObject({ ok: true });
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ personOnly: true, title: "Let the assistant use place_picture from Drawings?" });
    expect(cards[0]?.reason).toContain(`plan.png, ${png.length} bytes, PNG. Drawings receives the whole file. It is sent to ${new URL(service.files).host}.`);
    expect(service.arrived).toHaveLength(1);
    expect(service.arrived[0]).toMatchObject({ method: "PUT", path: "/put/7?signature=very-secret" });
    expect(service.arrived[0]?.body.equals(png)).toBe(true);
    expect(service.calls).toEqual([
      { tool: "create_upload", args: { filename: "plan.png", size: png.length, type: "image/png" } },
      { tool: "finish_upload", args: { id: "asset-7" } },
      { tool: "place_picture", args: { drawing: "Garden", asset: "asset-7" } },
    ]);
    // The address is a key to that place: neither the model, the conversation nor a log has it.
    expect(JSON.stringify([h.space.storeFor(chat).path(chat), h.server.model.requests.at(-1), h.services.logLines])).not.toContain("very-secret");
  });
  it("sends no sign-in to that address", async () => {
    await placed();
    expect(service.arrived[0]?.headers).not.toHaveProperty("authorization");
    expect(service.arrived[0]?.headers).not.toHaveProperty("cookie");
    expect(JSON.stringify(service.arrived[0]?.headers)).not.toContain("key-of-ada");
  });
  it("has the host open only while the file is sent", async () => {
    let during: string[] = [];
    await h.services.connectors.forUpload(h.space.id, id, recipe(["files.example"]), new AbortController().signal, async () => { during = h.services.connectors.remoteHosts([]); });
    expect(during).toContain("files.example");
    expect(h.services.connectors.remoteHosts([])).not.toContain("files.example");
  });
  it("sends nothing for a person whose administrator does not list the host", async () => {
    const bob = await member(h.server, h.ada, "bob");
    const { user } = await bob.call("server.info", {});
    const send = vi.fn();
    await expect(h.services.connectors.forUpload(user.id, id, recipe(["files.example"]), new AbortController().signal, send)).rejects.toThrow("files.example is not on the administrator's list of hosts. Ask them to add it.");
    expect(send).not.toHaveBeenCalled();
  });
  it("sends nothing to a host that the recipe does not name, nor without encryption", async () => {
    for (const [address, words] of [["https://127.0.0.1:9/x", "The service named an upload address on 127.0.0.1:9, which was not agreed to. Nothing was sent."], [`${service.unencrypted}/x`, "The service named an upload address without encryption. Nothing was sent."]] as const) {
      service.state.address = address;
      expect((await placed()).result).toMatchObject({ ok: false, text: words });
    }
    expect(service.arrived).toEqual([]);
    expect(service.calls.map(({ tool }) => tool)).toEqual(["create_upload", "create_upload"]);
  });
  it("does not follow the place for files elsewhere, and does not call the tool then", async () => {
    service.state.status = 307;
    expect((await placed()).result).toMatchObject({ ok: false, text: `${new URL(service.files).host} did not take the file (status 307).` });
    expect(service.arrived).toHaveLength(1);
    expect(service.calls.map(({ tool }) => tool)).toEqual(["create_upload"]);
  });
  it("asks the service for nothing before the person agreed", async () => {
    expect((await placed({ allow: false })).result).toMatchObject({ ok: false, detail: { notAllowed: true } });
    expect([service.calls, service.arrived]).toEqual([[], []]);
  });
  it("passes on why the service wants no file, as words from outside", async () => {
    service.state.refuses = "Your storage is full.";
    const { result } = await placed();
    expect(result.ok).toBe(false);
    expect(result.text).toMatch(/^The service gave no upload address\. Nothing was sent\.\s*<source[^>]*>[^]*Your storage is full\./);
    expect(service.arrived).toEqual([]);
  });
  it("is refused when a tool of the upload is blocked, and before a card", async () => {
    h.services.connectors.setTool(h.space.id, id, "create_upload", "block");
    try {
      const { cards, result } = await placed();
      expect(cards).toEqual([]);
      expect(result).toMatchObject({ ok: false, text: "Drawings takes files only with its tool create_upload, which is blocked or missing. Nothing was sent." });
    } finally { h.services.connectors.setTool(h.space.id, id, "create_upload", "ask"); }
  });
  it("still takes a reference that the assistant has, without an upload", async () => {
    const { result } = await placed({ allow: true }, "asset-3");
    expect(result).toMatchObject({ ok: true });
    expect(service.calls).toEqual([{ tool: "place_picture", args: { drawing: "Garden", asset: "asset-3" } }]);
  });
  it("tells the assistant how to hand over a file", async () => {
    const chat = await h.chat();
    await h.go(chat, (request) => (stepsOf(request) ? { text: "Done." } : { calls: [{ name: "find", args: { kind: "tools", query: "place picture drawing" } }] }));
    expect(lastOf(chat).text).toContain('For a file give {"file": "<path>"} as asset.');
  });
});
