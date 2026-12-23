import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { startProgram } from "../../../packages/core/src/workspace/programs.ts";
import { member } from "../../fixtures/assistant.ts";
import type { FakeReply } from "../../fixtures/fake-model.ts";
import { type leavingOn, type PermissionCard, startLeaving, stepsOf } from "../../fixtures/leaving.ts";
import { answeringProgram } from "../../fixtures/mcp/program.ts";
import { type FileTool, fileTools, startTakesFiles } from "../../fixtures/mcp/takes-files.ts";

/** Set here, so that nothing depends on whether this computer has a sandbox. No program is really started. */
vi.mock(import("../../../packages/core/src/workspace/sandbox-status.ts"), async (original) => ({ ...await original(), checkSandbox: async () => ({ available: true, reason: "" }) as never }));
vi.mock(import("../../../packages/core/src/workspace/programs.ts"), async (original) => ({ ...await original(), startProgram: vi.fn() }));
vi.setConfig({ testTimeout: 30_000 });

const cleanup: (() => unknown)[] = [];
const offered = mkdtempSync(join(tmpdir(), "nh-given-"));
let h: Awaited<ReturnType<typeof leavingOn>>;
let drive: Awaited<ReturnType<typeof startTakesFiles>>;
let connectorId: string;
beforeAll(async () => {
  mkdirSync(join(offered, "papers"));
  h = await startLeaving(cleanup, { env: { NH_OFFERED_DIR: offered } });
  drive = await startTakesFiles();
  cleanup.push(drive.close);
  await h.ada.confirmed("server.updateSettings", { allowedPrivate: [...(await h.ada.call("server.settings", {})).allowedPrivate, new URL(drive.url).host] });
  connectorId = await h.save("Drive", drive.url);
  for (const tool of fileTools) h.services.connectors.setTool(h.space.id, connectorId, tool, "allow");
}, 60_000);
afterAll(async () => { for (const stop of cleanup) await stop(); });

const pdf = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(84_000 - 9, 32)]);
const hands = (tool: FileTool | string, args: Record<string, unknown>): FakeReply => ({ calls: [{ name: "call_tool", args: { name: tool.includes(".") ? tool : `drive.${tool}`, arguments: args } }] });
const once = (reply: FakeReply) => (request: Parameters<typeof stepsOf>[0]) => (stepsOf(request) ? { text: "Done." } : reply);
const attach = async (id: string, name: string, bytes: Buffer) => { const reply = await h.ada.http("POST", `/api/upload?conversation=${id}&name=${encodeURIComponent(name)}`, bytes); expect(reply.status).toBe(200); };
const chatWith = async (name = "report.pdf", bytes = pdf) => { const id = await h.chat(); await attach(id, name, bytes); return id; };
const last = (id: string) => { const event = h.space.storeFor(id).path(id).findLast((each) => each.kind === "tool"); if (event?.kind !== "tool") throw new Error("No result."); return event.body; };
const upload = (path: string) => hands("upload_file", { name: "report.pdf", content: { file: path } });
/** Has the tool called once and says yes. Gives the cards and what arrived. */
async function handed(id: string, reply: FakeReply, answer?: Parameters<typeof h.go>[2]) {
  const before = drive.calls.length;
  const cards = await h.go(id, once(reply), answer);
  return { cards, calls: drive.calls.slice(before), result: last(id) };
}
/** Starts the call and waits for its card. */
async function asked(id: string, reply: FakeReply): Promise<PermissionCard> {
  h.server.model.script = once(reply);
  await h.ada.call("conversations.send", { id, text: "go" });
  await expect.poll(async () => (await h.ada.call("conversations.open", { id })).pending.length, { timeout: 10_000 }).toBe(1);
  return (await h.ada.call("conversations.open", { id })).pending[0] as PermissionCard;
}
const yes = (id: string, card: PermissionCard) => h.ada.call("conversations.answer", { id, requestId: card.id, answer: { kind: "permission", allow: true } });

describe("a file that the assistant hands to a tool", () => {
  it("is asked about though the tool is allowed and commands run by themselves, and arrives whole", async () => {
    const workspaceId = (await h.ada.call("workspaces.create", { name: "Garden", kind: "scratch" })).id;
    const { id } = await h.ada.confirmed("conversations.create", { kind: "agent", mode: "auto-run", workspaceId });
    writeFileSync(join(h.services.workspaceManager.folder(h.space, workspaceId), "report.pdf"), pdf);
    const { cards, calls, result } = await handed(id, upload("report.pdf"));
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ title: "Let the assistant use upload_file from Drive?", rule: null, personOnly: true, tool: "call_tool" });
    expect(cards[0]?.reason).toMatch(/^Hands over: report\.pdf, 84 KB, PDF\. Drive receives the whole file\./);
    expect(cards[0]?.reason).toContain("This conversation holds private material: workspace Garden.");
    expect(cards[0]?.remember ?? null).toBeNull();
    expect(JSON.parse(cards[0]?.subject ?? "")).toEqual({ name: "report.pdf", content: { file: "report.pdf" } });
    expect(calls).toEqual([{ tool: "upload_file", args: { name: "report.pdf", content: pdf.toString("base64") } }]);
    expect(result).toMatchObject({ ok: true });
    // The conversation keeps the name of the file, never what is in it.
    const kept = JSON.stringify([h.space.storeFor(id).path(id), h.server.model.requests.at(-1)]);
    expect(kept).toContain('\\"file\\":\\"report.pdf\\"');
    expect(kept).not.toContain(pdf.toString("base64").slice(0, 40));
  });

  it("is asked about each time, whatever was ticked or answered before", async () => {
    const id = await chatWith();
    // The tick of the usual card, which settles the question for calls without a file.
    const [usual] = await h.go(id, once(hands("open_file", { source: { file: "x" } })), { allow: true, remember: true });
    expect(usual?.remember).toBe("Do not ask again for Drive in this conversation");
    expect((await handed(id, hands("open_file", { source: { file: "x" } }))).cards).toEqual([]);
    for (let round = 0; round < 2; round++) {
      const { cards, calls } = await handed(id, upload("/attachments/report.pdf"), { allow: true, always: true, remember: true });
      expect(cards).toHaveLength(1);
      expect(cards[0]?.reason).toContain("This conversation holds private material: file report.pdf. The tool can send it to Drive.");
      expect(calls).toHaveLength(1);
    }
  });

  it("is not sent when the person says no, and what they say reaches the model", async () => {
    const id = await chatWith();
    const card = await asked(id, upload("/attachments/report.pdf"));
    const before = drive.calls.length;
    await h.ada.call("conversations.answer", { id, requestId: card.id, answer: { kind: "permission", allow: false, feedback: "Not this one." } });
    await h.ada.settled(id);
    expect(drive.calls).toHaveLength(before);
    expect(last(id)).toMatchObject({ ok: false, text: "The user did not allow this. They said: Not this one.", detail: { notAllowed: true } });
  });

  it("cannot be agreed to with an API key, which may still decline", async () => {
    const { key } = await h.ada.confirmed("apiKeys.create", { name: "Script", access: "change", expiresAt: null });
    const id = await chatWith();
    const answers = async (requestId: string, allow: boolean) => {
      const response = await fetch(`http://localhost:${h.server.port}/api/v1/conversations.answer`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ params: { id, requestId, answer: { kind: "permission", allow } }, confirm: { password: h.ada.password } }) });
      return [response.status, ((await response.json()) as { error?: { message: string } }).error?.message];
    };
    const before = drive.calls.length;
    const card = await asked(id, upload("/attachments/report.pdf"));
    expect(await answers(card.id, true)).toEqual([403, "Only a person can answer this, in a browser."]);
    expect((await h.ada.call("conversations.open", { id })).pending.map((each) => each.id)).toEqual([card.id]);
    expect(drive.calls).toHaveLength(before);
    await yes(id, card);
    await h.ada.settled(id);
    expect(drive.calls).toHaveLength(before + 1);
    expect(await answers((await asked(id, upload("/attachments/report.pdf"))).id, false)).toEqual([200, undefined]);
    await h.ada.settled(id);
    expect(drive.calls).toHaveLength(before + 1);
  });

  it("is not used in plan mode, and nobody is asked", async () => {
    const workspaceId = (await h.ada.call("workspaces.create", { name: "Plans", kind: "scratch" })).id;
    const { id } = await h.ada.call("conversations.create", { kind: "agent", mode: "plan", workspaceId });
    expect(await handed(id, upload("report.pdf"))).toMatchObject({ cards: [], calls: [], result: { ok: false, text: "Plan mode is on: MCP servers are not used." } });
  });

  it("reaches its card in each form a tool can want, and a missing argument is said before it", async () => {
    const file = { file: "/attachments/hello.txt" };
    for (const [tool, whole, missing, arrives] of [
      ["upload_file", { name: "a", content: file }, { content: file }, { name: "a", content: "aGVsbG8=" }],
      ["add_picture", { title: "a", picture: file }, { picture: file }, { title: "a", picture: "data:text/plain;base64,aGVsbG8=" }],
      ["save_document", { folder: "a", document: file }, { document: file }, { folder: "a", document: { name: "hello.txt", mediaType: "text/plain", data: "aGVsbG8=" } }],
    ] as const) {
      const id = await chatWith("hello.txt", Buffer.from("hello"));
      const refused = await handed(id, hands(tool, missing));
      expect([refused.cards, refused.calls, refused.result.ok], tool).toEqual([[], [], false]);
      expect(refused.result.text).toContain(`Invalid arguments for drive.${tool}.`);
      const { cards, calls } = await handed(id, hands(tool, whole));
      expect(cards, tool).toHaveLength(1);
      expect(cards[0]?.reason).toMatch(/^Hands over: hello\.txt, 5 bytes, text\./);
      expect(calls).toEqual([{ tool, args: arrives }]);
    }
  });

  it("cannot be written out by the model where the tool marks a field for a file", async () => {
    const { cards, calls, result } = await handed(await h.chat(), hands("save_document", { folder: "a", document: { name: "a.txt", mediaType: "text/plain", data: "AA==" } }));
    expect([cards, calls, result.ok]).toEqual([[], [], false]);
    expect(result.text).toContain('A file is given as {"file": "<path>"}, not by its contents.');
  });

  it("is only named where the tool has a field called file of its own", async () => {
    const { calls } = await handed(await h.chat(), hands("open_file", { source: { file: "/etc/passwd" } }));
    expect(calls).toEqual([{ tool: "open_file", args: { source: { file: "/etc/passwd" } } }]);
  });

  it("can be large where the tool describes base64 by a pattern", async () => {
    const id = await chatWith("large.bin", Buffer.alloc(6_000_000, 7));
    const { calls, result } = await handed(id, hands("strict_upload", { content: { file: "/attachments/large.bin" } }));
    expect(result.text).toContain("Stored.");
    expect(String(calls[0]?.args.content)).toHaveLength(8_000_000);
  });

  it("is not sent when the tool cannot take it, and the reason leaves out what is in it", async () => {
    const id = await chatWith("words.txt", Buffer.from("a secret that is long"));
    const { cards, calls, result } = await handed(id, hands("short_upload", { content: { file: "/attachments/words.txt" } }));
    expect([cards.length, calls]).toEqual([1, []]);
    expect(result).toMatchObject({ ok: false, detail: { notAllowed: true } });
    expect(result.text).toMatch(/^drive\.short_upload does not take this file\. .* The tool was not called\.$/);
    expect(result.text).not.toContain(Buffer.from("a secret").toString("base64").slice(0, 8));
  });
});

describe("what cannot be handed over", () => {
  it("is anything outside the conversation's own folders", async () => {
    const other = await chatWith("other.txt", Buffer.from("theirs"));
    const id = await chatWith();
    const own = h.space.conversationFolder(id);
    mkdirSync(join(own, "scratch"), { recursive: true });
    symlinkSync(join(h.space.conversationFolder(other), "attachments"), join(own, "scratch", "link"));
    symlinkSync("/etc/hosts", join(own, "scratch", "hosts"));
    for (const path of ["/etc/passwd", "../../secrets", "~/../../etc/passwd", `/conversations/${other}/attachments/other.txt`, `../../${other}/attachments/other.txt`, join(h.space.conversationFolder(other), "attachments", "other.txt"), "link/other.txt", "hosts", "/attachments/other.txt", "/attachments", ""]) {
      const { cards, calls, result } = await handed(id, upload(path));
      expect([cards, calls, result.ok], path).toEqual([[], [], false]);
      expect(result.detail).toMatchObject({ connectorId, notAllowed: true });
      expect(result.text, path).toMatch(/is outside the folders you can use|does not exist, or is a link|is a folder/);
    }
  });

  it("is a file of a folder that the person may no longer use, also when that ends while the card is open", async () => {
    const bob = await member(h.server, h.ada);
    const people = [h.space.id, (await bob.call("server.info", {})).user.id];
    writeFileSync(join(offered, "papers", "plan.txt"), "the plan");
    await h.ada.confirmed("folders.save", { name: "papers", writable: false, people });
    const workspaceId = (await h.ada.call("workspaces.create", { name: "Papers", kind: "offered", offered: "papers" })).id;
    const { id } = await h.ada.confirmed("conversations.create", { kind: "agent", mode: "auto-run", workspaceId });
    expect((await handed(id, upload("plan.txt"))).calls).toHaveLength(1);
    const before = drive.calls.length;
    const card = await asked(id, upload("plan.txt"));
    await h.ada.confirmed("folders.save", { name: "papers", writable: false, people: people.slice(1) });
    await yes(id, card);
    await h.ada.settled(id);
    expect(drive.calls).toHaveLength(before);
    expect(last(id)).toMatchObject({ ok: false, detail: { notAllowed: true } });
    const later = await handed(id, upload("plan.txt"));
    expect([later.cards, later.calls]).toEqual([[], []]);
  });

  it("is a file that changed while the card was open", async () => {
    const id = await h.chat();
    const file = join(h.space.conversationFolder(id), "scratch", "draft.txt");
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, "agreed to");
    const before = drive.calls.length;
    const card = await asked(id, upload("draft.txt"));
    writeFileSync(file, "exchanged");
    await yes(id, card);
    await h.ada.settled(id);
    expect(drive.calls).toHaveLength(before);
    expect(last(id)).toMatchObject({ ok: false, text: "The file was changed while the user was asked. Call the tool again." });
  });

  it("is anything once the tool was blocked while the card was open", async () => {
    const id = await chatWith();
    const before = drive.calls.length;
    const card = await asked(id, upload("/attachments/report.pdf"));
    h.services.connectors.setTool(h.space.id, connectorId, "upload_file", "block");
    try { await yes(id, card); await h.ada.settled(id); } finally { h.services.connectors.setTool(h.space.id, connectorId, "upload_file", "allow"); }
    expect(drive.calls).toHaveLength(before);
    expect(last(id)).toMatchObject({ ok: false, text: "drive.upload_file cannot be used any more. Nothing was sent." });
  });

  it("is anything once plan mode came on while the card was open", async () => {
    const workspaceId = (await h.ada.call("workspaces.create", { name: "Later", kind: "scratch" })).id;
    const { id } = await h.ada.confirmed("conversations.create", { kind: "agent", mode: "auto-run", workspaceId });
    writeFileSync(join(h.services.workspaceManager.folder(h.space, workspaceId), "report.pdf"), pdf);
    const before = drive.calls.length;
    const card = await asked(id, upload("report.pdf"));
    await h.ada.call("conversations.update", { id, mode: "plan" });
    await yes(id, card);
    await h.ada.settled(id);
    expect(drive.calls).toHaveLength(before);
    // The notice of plan mode makes the scripted model try once more, so the first result counts.
    const first = h.space.storeFor(id).path(id).find((each) => each.kind === "tool");
    expect(first?.body).toMatchObject({ ok: false, text: "drive.upload_file cannot be used any more. Nothing was sent." });
  });

  it("is anything once the MCP server leads to another address than when the card came", async () => {
    const other = await startTakesFiles();
    cleanup.push(other.close);
    const id = await chatWith();
    const before = drive.calls.length;
    const card = await asked(id, upload("/attachments/report.pdf"));
    await h.ada.confirmed("server.updateSettings", { allowedPrivate: [...(await h.ada.call("server.settings", {})).allowedPrivate, new URL(other.url).host] });
    const describe = () => h.services.connectors.describe(h.space.id, connectorId);
    const move = async (url: string) => {
      await h.ada.confirmed("connectors.save", { id: connectorId, name: "Drive", scope: "personal", transport: { type: "remote", url, headers: {}, secretHeaders: [], clientId: "" } });
      await h.ada.confirmed("connectors.consent", { id: connectorId, consent: describe().consent });
      await expect.poll(() => describe().state, { timeout: 10_000 }).toBe("ready");
    };
    await move(other.url);
    try { await yes(id, card); await h.ada.settled(id); } finally { await move(drive.url); }
    expect([drive.calls.length, other.calls]).toEqual([before, []]);
    expect(last(id).text).toBe("drive.upload_file cannot be used any more. Nothing was sent.");
    for (const tool of fileTools) h.services.connectors.setTool(h.space.id, connectorId, tool, "allow");
  });

  it("is a file of 26 MB, which is not even read", async () => {
    const id = await h.chat();
    const scratch = join(h.space.conversationFolder(id), "scratch");
    mkdirSync(scratch, { recursive: true });
    writeFileSync(join(scratch, "film.mp4"), "");
    truncateSync(join(scratch, "film.mp4"), 26_000_000);
    const { cards, result } = await handed(id, upload("film.mp4"));
    expect(cards).toEqual([]);
    expect(result.text).toBe("/workspace/film.mp4 is 26 MB. An MCP server can be given files up to 25 MB.");
  });
});

it("a tool that takes the content of a file says how to give one", async () => {
  const id = await h.chat();
  await h.go(id, once({ calls: [{ name: "find", args: { kind: "tools", query: "upload file content" } }] }));
  expect(last(id).text).toContain('To pass a file give {"file": "<path>"}.');
  await h.go(id, once({ calls: [{ name: "find", args: { kind: "tools", query: "drive open_file source" } }] }));
  const open = last(id).text.split("\n\n").find((part) => part.includes("drive.open_file"));
  expect(open).not.toContain("To pass a file");
});

it("a program gets a copy in its home folder, after the card", async () => {
  const received: string[] = [];
  vi.mocked(startProgram).mockImplementation(() => answeringProgram(received));
  const { id: program } = await h.ada.confirmed("connectors.save", { name: "Local", scope: "personal", transport: { type: "program", command: "local-server", args: [], environment: {}, secretEnvironment: [] } });
  await h.ada.confirmed("connectors.enable", { id: program, enabled: true });
  await h.ada.confirmed("connectors.consent", { id: program, consent: h.services.connectors.describe(h.space.id, program).consent });
  await expect.poll(async () => h.services.connectors.describe(h.space.id, program).state, { timeout: 10_000 }).toBe("ready");
  h.services.connectors.setTool(h.space.id, program, "query", "allow");
  const id = await chatWith("hello.txt", Buffer.from("hello"));
  const card = await asked(id, hands("local.query", { path: { file: "/attachments/hello.txt" } }));
  const home = join(h.space.folder, "connectors", program, "home");
  expect(existsSync(join(home, "received"))).toBe(false);
  await yes(id, card);
  await h.ada.settled(id);
  const { path } = (JSON.parse(received[0] ?? "") as { params: { arguments: { path: string } } }).params.arguments;
  expect(path).toMatch(/^\/home\/user\/received\/[0-9a-z]{6}\/hello\.txt$/);
  expect(readFileSync(path.replace("/home/user", home), "utf8")).toBe("hello");
});
