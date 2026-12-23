import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Notice } from "../../../packages/core/src/notices/notices.ts";
import type { Params } from "../../../packages/protocol/src/index.ts";
import { member } from "../../fixtures/assistant.ts";
import type { TestClient } from "../../fixtures/client.ts";
import { FakeWeb } from "../../fixtures/fake-web.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

type New = Params<"notices.addDevice">;
type Received = { method: string; path: string; headers: IncomingHttpHeaders; body: unknown };

/** A server on this computer that writes down what it is sent. */
async function listen() {
  const received: Received[] = [];
  const at = { received, place: "", ended: 0, answer: (response: ServerResponse): void => { response.end("{}"); } };
  const server = createServer(async (request, response) => {
    response.once("close", () => { at.ended++; });
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    received.push({ method: request.method ?? "", path: request.url ?? "", headers: request.headers, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
    at.answer(response);
  });
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  at.place = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  return Object.assign(at, { close: () => { server.closeAllConnections(); server.close(); } });
}

describe("sending to ntfy and to a webhook", () => {
  const web = new FakeWeb();
  let server: TestServer, ada: TestClient, bob: TestClient, bobId: string;
  let target: Awaited<ReturnType<typeof listen>>, other: typeof target;
  const s = () => server.core.services;
  const token = "tk_zanzibartoken", secret = "zanzibar-header", inAddress = "zanzibar-address";
  const answers = (status: number, headers: Record<string, string> = {}, body = "") => { target.answer = (response) => { response.writeHead(status, headers).end(body); }; };
  const allow = (hosts: Params<"notices.setServer">["hosts"]) => ada.confirmed("notices.setServer", { push: false, hosts });
  const ntfy = (more: object = {}): New => ({ kind: "ntfy", name: "Phone", url: `http://${target.place}`, text: "title", token, ...more });
  const webhook = (more: object = {}): New => ({ kind: "webhook", name: "Gotify", url: `http://${target.place}/message?token=${inAddress}`, text: "title", header: { name: "X-Gotify-Key", value: secret }, ...more });
  const add = async (input: New) => { const { device: { id }, topic } = await bob.confirmed("notices.addDevice", input); return { id, topic }; };
  const test = (id: string) => bob.call("notices.test", { id });
  const device = async (id: string) => (await bob.call("notices.devices", {})).devices.find((each) => each.id === id);
  /** Tells Bob of something, and lets the wait before it is sent be over. */
  const tell = async (id: string, notice: Notice) => {
    s().engine.notices.tell(s().spaces.get(bobId), notice);
    s().db.run("UPDATE notice_waiting SET due_at = 0");
    await bob.call("notices.updateDevice", { id });
    await vi.waitFor(() => { expect(s().db.all("SELECT id FROM notice_waiting")).toEqual([]); }, 5000);
  };

  beforeAll(async () => {
    server = await startTestServer({ web });
    ada = await server.administrator();
    bob = await member(server, ada);
    bobId = (await bob.call("server.info", {})).user.id;
    [target, other] = [await listen(), await listen()];
  }, 60_000);
  afterEach(async () => {
    for (const { id } of (await bob.call("notices.devices", {})).devices) await bob.call("notices.removeDevice", { id });
    for (const each of [target, other]) { each.received.length = 0; each.ended = 0; }
    answers(200);
  });
  afterAll(async () => { target.close(); other.close(); await server.stop(); });
  const allowTarget = () => allow([{ host: target.place, home: true }]);

  it("gives ntfy a question in its own form", async () => {
    await allowTarget();
    const { id, topic } = await add(ntfy());
    const { id: about } = await bob.call("conversations.create", { kind: "chat" });
    await tell(id, { kind: "question", conversationId: about, title: "Kitchen plan", state: "It has a question for you.", text: "Red or blue?" });
    expect(target.received).toEqual([{
      method: "POST", path: "/", headers: expect.objectContaining({ authorization: `Bearer ${token}`, "content-type": "application/json" }),
      body: { topic, title: "Kitchen plan", message: "It has a question for you.", click: `http://localhost:${server.port}/#/c/${about}`, priority: 4, sequence_id: expect.stringMatching(/^[0-9a-f]{32}$/) },
    }]);
    expect(await device(id)).toMatchObject({ lastOkAt: expect.any(String), problem: "" });
  });

  it("gives a webhook a question with its header, and other news with a lower priority", async () => {
    await allowTarget();
    const { id } = await add(webhook());
    const { id: about } = await bob.call("conversations.create", { kind: "chat" });
    const news = { conversationId: about, title: "Kitchen plan", text: "" };
    await tell(id, { ...news, kind: "question", state: "It has a question for you." });
    await tell(id, { ...news, kind: "approval", state: "It needs your decision." });
    await tell(id, { ...news, kind: "job", state: "The job is done." });
    const link = `http://localhost:${server.port}/#/c/${about}`, at = expect.stringMatching(/^\d{4}-.*Z$/) as string;
    expect(target.received[0]).toEqual({
      method: "POST", path: `/message?token=${inAddress}`, headers: expect.objectContaining({ "x-gotify-key": secret, "content-type": "application/json" }),
      body: { title: "Kitchen plan", message: "It has a question for you.", priority: 8, link, kind: "question", at },
    });
    expect(target.received.slice(1).map(({ body }) => body)).toEqual([
      { title: "Kitchen plan", message: "It needs your decision.", priority: 8, link, kind: "approval", at },
      { title: "Kitchen plan", message: "The job is done.", priority: 5, link, kind: "job", at },
    ]);
  });

  it("sends a test with the usual priority, and no sign-in to an ntfy server that needs none", async () => {
    await allowTarget();
    const [phone, hook] = [await add(ntfy({ token: undefined })), await add(webhook({ header: undefined }))];
    expect([await test(phone.id), await test(hook.id)]).toEqual([{ sent: true, problem: "" }, { sent: true, problem: "" }]);
    expect(target.received.map(({ body }) => body)).toEqual([
      expect.objectContaining({ title: "NewHarness", message: "This is a test.", priority: 3 }), expect.objectContaining({ title: "NewHarness", message: "This is a test.", priority: 5, kind: "test" }),
    ]);
    expect(target.received[0]?.headers).not.toHaveProperty("authorization");
  });

  it("says only the number of an answer that refuses, and nothing that is secret anywhere", async () => {
    await allowTarget();
    const [phone, hook] = [await add(ntfy()), await add(webhook())];
    answers(401, {}, `No entry for ${token} ${secret} ${inAddress}`);
    const problem = `It did not work: the server at ${target.place} answered 401.`;
    const said = [await test(phone.id), await test(hook.id)];
    expect(said).toEqual([{ sent: false, problem }, { sent: false, problem }]);
    // A server that breaks off is not answered with the text of the error, which can hold the address.
    target.answer = (response) => { response.destroy(); };
    const broken = [await test(phone.id), await test(hook.id)];
    expect(broken).toEqual(Array(2).fill({ sent: false, problem: `It did not work: the server at ${target.place} cannot be reached.` }));
    s().writeLog();
    const everything = JSON.stringify([said, broken, await bob.call("notices.devices", {}), bob.events, ada.events, await ada.call("server.audit", {}), await ada.call("privacy.log", {}), s().db.all("SELECT * FROM notice_devices"), server.log]);
    for (const word of [token, secret, inAddress, phone.topic]) expect(everything).not.toContain(word);
  });

  it("does not follow where an answer leads", async () => {
    await allow([{ host: target.place, home: true }, { host: other.place, home: true }]);
    const [phone, hook] = [await add(ntfy()), await add(webhook())];
    for (const status of [302, 307]) {
      answers(status, { location: `http://${other.place}/` });
      const refused = { sent: false, problem: `It did not work: the server at ${target.place} answered ${status}.` };
      expect([await test(phone.id), await test(hook.id)]).toEqual([refused, refused]);
    }
    expect(target.received).toHaveLength(4);
    expect(other.received).toEqual([]);
  });

  it("reads nothing of an answer, however long it goes on", async () => {
    await allowTarget();
    const { id } = await add(webhook());
    target.answer = (response) => { response.writeHead(200).write("a"); };
    expect(await test(id)).toEqual({ sent: true, problem: "" });
    await vi.waitFor(() => { expect(target.ended).toBe(1); }, 3000);
  });

  it("gives up after 10 seconds", async () => {
    await allowTarget();
    const { id } = await add(ntfy());
    target.answer = () => undefined;
    const began = performance.now();
    expect(await test(id)).toEqual({ sent: false, problem: "It did not work: there was no answer within 10 seconds." });
    expect(performance.now() - began).toBeGreaterThan(9500);
    expect(performance.now() - began).toBeLessThan(14_000);
    await vi.waitFor(() => { expect(target.ended).toBe(1); }, 3000);
  }, 20_000);

  it("reaches a host no more once it is off the list, and the connection log shows both", async () => {
    await allowTarget();
    const { id } = await add(ntfy());
    expect((await test(id)).sent).toBe(true);
    await allow([]);
    expect(await test(id)).toEqual({ sent: false, problem: `${target.place} is not on the administrator's list for notifications. Ask them to add it.` });
    expect(target.received).toHaveLength(1);
    const [host, port] = target.place.split(":");
    await vi.waitFor(async () => {
      const [refused, allowed] = (await bob.call("privacy.log", {})).filter((entry) => entry.port === Number(port));
      expect(allowed).toMatchObject({ user: "bob", purpose: "notify", host, allowed: true });
      expect(refused).toMatchObject({ user: "bob", purpose: "notify", host, allowed: false });
    }, 5000);
  });

  it("says when a name leads into the home network and nobody ticked that", async () => {
    web.site("push.example.com", () => ({ body: "{}" }), ["192.168.1.9"]);
    await allow([{ host: "http://push.example.com", home: false }]);
    const words = "This address leads into your home network. An administrator has to tick that for this host under What notifications may use.";
    for (const input of [ntfy({ url: "http://push.example.com" }), webhook({ url: "http://push.example.com/x" })]) expect(await test((await add(input)).id)).toEqual({ sent: false, problem: words });
    expect(web.requests).toEqual([]);
    await allow([{ host: "http://push.example.com", home: true }]);
    const [first] = (await bob.call("notices.devices", {})).devices;
    expect(await test(first?.id ?? "")).toEqual({ sent: true, problem: "" });
  });
});
