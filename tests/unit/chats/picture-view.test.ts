import { globSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { holdsOutsideText } from "../../../packages/core/src/conversation/outside-text.ts";
import type { UserSpace } from "../../../packages/core/src/users/space.ts";
import type { Attachment, ModelRef } from "../../../packages/protocol/src/index.ts";
import { member } from "../../fixtures/assistant.ts";
import { TestClient } from "../../fixtures/client.ts";
import type { FakeRequest } from "../../fixtures/fake-model.ts";
import { avif, bmp, gif, jpeg, png, svg, webp } from "../../fixtures/pictures.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

let server: TestServer;
let ada: TestClient;
let bob: TestClient;
let space: UserSpace;
let ref: ModelRef;
beforeAll(async () => {
  server = await startTestServer({ script: () => ({ text: "Seen." }) });
  ada = await server.administrator();
  bob = await member(server, ada);
  space = server.core.services.spaces.get((await ada.call("server.info", {})).user.id);
  const { model } = await ada.call("conversations.create", { kind: "chat" });
  ref = model;
}, 60_000);
afterAll(() => server.stop());
beforeEach(async () => { server.model.requests.length = 0; await ada.call("models.updateModel", { ref, vision: true, contextByHand: 32_768 }); });

const chat = async (over: { incognito?: boolean } = {}) => (await ada.call("conversations.create", { kind: "chat", ...over })).id;
const attach = async (conversation: string, name: string, bytes: Buffer): Promise<Attachment> => {
  const reply = await ada.http("POST", `/api/upload?${new URLSearchParams({ conversation, name })}`, bytes);
  expect(reply.status, reply.body).toBe(200);
  return JSON.parse(reply.body) as Attachment;
};
const post = async (of: Record<string, string>, bytes: Buffer, { client = ada, headers = {} }: { client?: TestClient; headers?: Record<string, string> } = {}) => {
  const { status, body } = await client.http("POST", `/api/picture-view?${new URLSearchParams(of)}`, bytes, headers);
  return { status, body: JSON.parse(body) as Attachment & { problem?: string } };
};
const get = async (of: Record<string, string>) => {
  const answer = await fetch(`http://localhost:${server.port}/api/picture?${new URLSearchParams(of)}`, { headers: { cookie: ada.cookie } });
  return { type: answer.headers.get("content-type"), bytes: Buffer.from(await answer.arrayBuffer()) };
};
const viewsOf = (id: string) => globSync("views/*", { cwd: space.conversationFolder(id) }).map((path) => path.slice("views/".length));
const sent = (request: FakeRequest | undefined) => (request?.messages ?? []).flatMap(({ content }) => (typeof content === "string" ? [] : content.flatMap((part) => (part.type === "image_url" ? [part.image_url.url] : []))));
const asSent = (type: string, bytes: Buffer) => `data:${type};base64,${bytes.toString("base64")}`;
const filled = (picture: Buffer, bytes: number) => Buffer.concat([picture, Buffer.alloc(bytes - picture.length, 7)]);
const photo = jpeg(4032, 3024);
const copy = jpeg(1024, 768);

describe("the wish for a smaller copy", () => {
  it("names the longest side, by the length of the model's window", async () => {
    const id = await chat();
    expect(await attach(id, "photo.jpg", photo)).toMatchObject({ wantsView: 1024, delivery: "image" });
    await ada.call("models.updateModel", { ref, contextByHand: 65_536 });
    expect(await attach(id, "photo.jpg", photo)).toMatchObject({ wantsView: 1568 });
    expect((await attach(id, "small.jpg", jpeg(1568, 900))).wantsView).toBeUndefined();
  });
  it("is there for what is large, heavy or of a kind that few models take, and for nothing else", async () => {
    const id = await chat();
    const wish = async (name: string, bytes: Buffer) => (await attach(id, name, bytes)).wantsView;
    expect(await wish("plan.png", filled(png(800, 600), 200_000))).toBeUndefined();
    expect(await wish("heavy.png", filled(png(800, 600), 1_500_001))).toBe(1024);
    for (const [name, bytes] of [["a.gif", gif(30, 20)], ["a.webp", webp(30, 20, "lossy")], ["a.avif", avif(30, 20)], ["a.bmp", bmp(30, 20)], ["false-name.jpg", webp(30, 20, "lossy")]] as const) expect(await wish(name, bytes), name).toBe(1024);
    // The server does not know this kind, but the browser of the one who has such a photo mostly does.
    for (const name of ["IMG_1.HEIC", "b.heif"]) expect(await wish(name, Buffer.from([0, 0, 0, 24, 1, 2, 3, 255, 0, 254])), name).toBe(1024);
    for (const [name, bytes] of [["notes.md", Buffer.from("hello")], ["odd.png", Buffer.from("no picture")]] as const) expect(await wish(name, bytes), name).toBeUndefined();
  });
  it("is never there for a drawing, whose text the model reads as before", async () => {
    const id = await chat();
    const drawing = await attach(id, "logo.svg", svg('width="5000" height="6000"', "<title>Heron</title>"));
    expect(drawing).toMatchObject({ delivery: "text" });
    expect(drawing.wantsView).toBeUndefined();
    expect((await post({ conversation: id, attachment: drawing.id }, copy)).status).toBe(400);
    await ada.say(id, "what is it?", { attachments: [drawing.id] });
    expect(sent(server.model.requests[0])).toEqual([]);
    expect(JSON.stringify(server.model.requests[0]?.messages)).toContain("<title>Heron</title>");
  });
});

describe("a smaller copy", () => {
  it("goes to the model in place of the original, and the file says so", async () => {
    const id = await chat();
    const { id: attachment } = await attach(id, "photo.jpg", photo);
    const { status, body } = await post({ conversation: id, attachment }, copy);
    expect([status, body]).toEqual([200, expect.objectContaining({ id: attachment, name: "photo.jpg", delivery: "image", note: "The model sees a smaller copy, 1,024 × 768.", picture: expect.objectContaining({ width: 4032 }) })]);
    expect(body.wantsView).toBeUndefined();
    // The person still sees the original.
    expect((await get({ conversation: id, attachment })).bytes.equals(photo)).toBe(true);
    expect((await get({ conversation: id, attachment, view: "1" })).bytes.equals(copy)).toBe(true);
    await ada.say(id, "what is this?", { attachments: [attachment] });
    expect(sent(server.model.requests[0])).toEqual([asSent("image/jpeg", copy)]);

    const late = await post({ conversation: id, attachment }, copy);
    expect([late.status, late.body.problem]).toEqual([409, "This picture was sent already."]);
  });
  it("is refused when the message was sent without one, and the original stays", async () => {
    const id = await chat();
    const { id: attachment } = await attach(id, "photo.jpg", photo);
    await ada.say(id, "what is this?", { attachments: [attachment] });
    expect((await post({ conversation: id, attachment }, copy)).status).toBe(409);
    await ada.say(id, "and now?");
    expect(sent(server.model.requests.at(-1))).toEqual([asSent("image/jpeg", photo)]);
    expect(viewsOf(id)).toEqual([]);
  });
  it("shows the model what it could not have been shown, if it sees", async () => {
    const id = await chat();
    const files = [await attach(id, "photo.heic", Buffer.from([0, 0, 0, 24, 1, 2, 3, 255, 0, 254])), await attach(id, "a.avif", avif(300, 200)), await attach(id, "large.png", filled(png(800, 600), 15_000_001))];
    for (const file of files) {
      expect(file, file.name).toMatchObject({ delivery: "unreadable", wantsView: 1024 });
      expect((await post({ conversation: id, attachment: file.id }, png(300, 200))).body, file.name).toMatchObject({ delivery: "image", note: "The model sees a smaller copy, 300 × 200." });
    }
    await ada.say(id, "look", { attachments: files.map((file) => file.id) });
    expect(sent(server.model.requests[0])).toEqual(files.map(() => asSent("image/png", png(300, 200))));
  });
  it("waits for a model that sees", async () => {
    await ada.call("models.updateModel", { ref, vision: false });
    const id = await chat();
    const file = await attach(id, "a.avif", avif(300, 200));
    expect((await post({ conversation: id, attachment: file.id }, copy)).body).toMatchObject({ delivery: "unreadable", note: "This model cannot see pictures. Choose one that can." });
    await ada.say(id, "look", { attachments: [file.id] });
    expect(sent(server.model.requests[0])).toEqual([]);
    expect(JSON.stringify(server.model.requests[0]?.messages)).toContain("a.avif, a picture that you cannot be shown");
    await ada.call("models.updateModel", { ref, vision: true });
    await ada.say(id, "and now?");
    expect(sent(server.model.requests.at(-1))).toEqual([asSent("image/jpeg", copy)]);
  });
  it("comes along to a fork, and what was not sent stays behind", async () => {
    const id = await chat();
    const [one, other] = [await attach(id, "photo.jpg", photo), await attach(id, "other.jpg", photo)];
    await post({ conversation: id, attachment: one.id }, copy);
    await post({ conversation: id, attachment: other.id }, copy);
    await ada.say(id, "what is this?", { attachments: [one.id] });
    const { id: fork } = await ada.call("conversations.fork", { id });
    expect(viewsOf(fork)).toHaveLength(1);
    expect(viewsOf(fork)).not.toEqual([`${one.id}.jpg`]);
    await ada.call("conversations.delete", { id });
    await ada.say(fork, "and now?");
    expect(sent(server.model.requests.at(-1))).toEqual([asSent("image/jpeg", copy)]);
  });
  it("goes when its file is removed", async () => {
    const id = await chat();
    const { id: attachment } = await attach(id, "photo.jpg", photo);
    await post({ conversation: id, attachment }, copy);
    expect(viewsOf(id)).toEqual([`${attachment}.jpg`]);
    await ada.call("attachments.remove", { conversationId: id, id: attachment });
    expect(viewsOf(id)).toEqual([]);
    expect((await post({ conversation: id, attachment }, copy)).status).toBe(404);
  });
  it("of a file that was made is kept too, the first one, until the file changes", async () => {
    const id = await chat();
    const { made } = server.core.services.spaces;
    const file = await made.keep(space, id, { name: "chart.webp", bytes: webp(3000, 2000, "lossy"), eventId: null, place: "tool" });
    const of = { conversation: id, file: file.id };
    const { status, body } = await post(of, copy);
    expect([status, body]).toEqual([200, JSON.parse(JSON.stringify(made.get(space, id, file.id)))]);
    expect(body.picture).toEqual({ mediaType: "image/webp", width: 3000, height: 2000, moving: false });
    expect((await post(of, png(10, 10))).status).toBe(409);
    expect((await get({ ...of, view: "1" })).bytes.equals(copy)).toBe(true);
    expect((await get(of)).type).toBe("image/webp");
    // What the model was given as it is stays so, and a page that comes too late reads why.
    const plan = await made.keep(space, id, { name: "plan.png", bytes: png(20, 20), eventId: null, place: "tool" });
    made.noteGiven(space, id, plan.id);
    const late = await post({ conversation: id, file: plan.id }, png(10, 10));
    expect([late.status, late.body.problem]).toEqual([409, "The model was shown this picture already."]);
    const text = await made.keep(space, id, { name: "a.csv", bytes: Buffer.from("a,b"), eventId: null, place: "tool" });
    expect((await post({ conversation: id, file: text.id }, copy)).status).toBe(400);
  });
});

it("a page that has the conversation open is asked for the copy of a picture that the model reads, which counts as text from outside", async () => {
  const id = await chat();
  const scratch = join(space.conversationFolder(id), "scratch");
  mkdirSync(scratch, { recursive: true });
  writeFileSync(join(scratch, "photo.jpg"), photo);
  // Whoever has opened it is told, and nobody else.
  await ada.call("conversations.open", { id });
  const wanted = () => ada.events.filter((event) => event.type === "picture.wanted");
  const outside = () => holdsOutsideText(server.core.services, space, id);
  expect(outside()).toBe(false);
  server.model.script = (request) => (request.messages.at(-1)?.role === "user" && !sent(request).length ? { calls: [{ name: "read", args: { path: "photo.jpg" } }] } : { text: "Seen." });
  try {
    await ada.call("conversations.send", { id, text: "look at photo.jpg" });
    await expect.poll(wanted).toEqual([{ type: "picture.wanted", conversationId: id, fileId: expect.any(String), side: 1024 }]);
    const [event] = wanted();
    const of = { conversation: id, file: event?.type === "picture.wanted" ? event.fileId : "" };
    expect((await post(of, copy, { client: bob })).status).toBe(404);
    expect((await post(of, copy)).status).toBe(200);
    expect((await post(of, copy)).status).toBe(409);
    await ada.settled(id);
  } finally { server.model.script = () => ({ text: "Seen." }); }
  expect(sent(server.model.requests.at(-1))).toEqual([asSent("image/jpeg", copy)]);
  expect(outside()).toBe(true);
  expect(bob.events.filter((event) => event.type === "picture.wanted")).toEqual([]);
});

describe("what comes as a smaller copy", () => {
  it("is a PNG or JPEG by its first bytes, and small", async () => {
    const id = await chat();
    const { id: attachment } = await attach(id, "photo.jpg", photo);
    const status = async (bytes: Buffer) => (await post({ conversation: id, attachment }, bytes)).status;
    expect(await status(jpeg(1600, 900))).toBe(413);
    expect(await status(png(900, 1569))).toBe(413);
    expect(await status(filled(copy, 4_000_000))).toBe(413);
    for (const bytes of [gif(30, 20), webp(30, 20, "lossy"), svg('width="5" height="5"'), Buffer.from("<html>"), Buffer.alloc(0)]) expect(await status(bytes)).toBe(415);
    expect(viewsOf(id)).toEqual([]);
    expect(await status(filled(png(1568, 1568), 3_000_000))).toBe(200);
    expect((await post({ conversation: id }, copy)).status).toBe(400);
    expect((await post({ attachment }, copy)).status).toBe(400);
  });
  it("comes from the server's own page or with a key that may change things", async () => {
    const id = await chat();
    const of = { conversation: id, attachment: (await attach(id, "photo.jpg", photo)).id };
    for (const headers of [{ origin: "https://elsewhere.example" }, { "x-nh-request": "" }, { cookie: "" }] as Record<string, string>[]) expect((await post(of, copy, { headers })).status).toBe(401);
    const withKey = async (access: "read" | "change") => {
      const { key } = await ada.confirmed("apiKeys.create", { name: access, access });
      return (await fetch(`http://localhost:${server.port}/api/picture-view?${new URLSearchParams(of)}`, { method: "POST", body: new Uint8Array(copy), headers: { authorization: `Bearer ${key}` } })).status;
    };
    expect([await withKey("read"), await withKey("change")]).toEqual([403, 200]);
    const description = await (await fetch(`http://localhost:${server.port}/api/v1/openapi.json`)).json() as { paths: Record<string, { post?: { description: string } }> };
    expect(description.paths["/api/picture-view"]?.post?.description).toContain("Needs a key that may change things.");
  });
  it("is taken only for a picture of one's own", async () => {
    const id = await chat();
    const { id: attachment } = await attach(id, "photo.jpg", photo);
    const file = await server.core.services.spaces.made.keep(space, id, { name: "b.png", bytes: png(3000, 2), eventId: null, place: "tool" });
    const his = (await bob.call("conversations.create", { kind: "chat" })).id;
    for (const of of [{ conversation: id, attachment }, { conversation: his, attachment }, { conversation: id, file: file.id }, { conversation: his, file: file.id }] as Record<string, string>[]) expect((await post(of, copy, { client: bob })).status).toBe(404);
    expect((await post({ conversation: await chat(), attachment }, copy)).status).toBe(404);
    expect(viewsOf(id)).toEqual([]);
  });
});
