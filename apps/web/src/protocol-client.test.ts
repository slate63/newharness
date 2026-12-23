import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pictureAddress, ProtocolClient } from "./protocol-client.ts";

it("the address of a picture names where it is, and nothing in a name can add to it", () => {
  expect(pictureAddress({ conversationId: "c1", attachmentId: "a1" })).toBe("/api/picture?conversation=c1&attachment=a1");
  expect(pictureAddress({ conversationId: "c1", fileId: "f1" }, true)).toBe("/api/picture?conversation=c1&file=f1&view=1");
  const address = pictureAddress({ workspaceId: "w1", path: "a&view=1#x/ü ?.png" });
  expect([...new URL(address, "http://x").searchParams]).toEqual([["workspace", "w1"], ["path", "a&view=1#x/ü ?.png"]]);
});

describe("coming back to a page that was hidden", () => {
  /** A connection that says what the test tells it to. */
  class FakeSocket extends EventTarget {
    static readonly OPEN = 1;
    static all: FakeSocket[] = [];
    readyState = 0;
    sent: { id: number; method: string }[] = [];
    constructor() { super(); FakeSocket.all.push(this); }
    send(text: string): void { this.sent.push(JSON.parse(text)); }
    close(): void { this.readyState = 3; }
    say(data: unknown): void { this.dispatchEvent(Object.assign(new Event("message"), { data: JSON.stringify(data) })); }
    greet(): void { this.readyState = 1; }
    lose(): void { this.readyState = 3; this.dispatchEvent(Object.assign(new Event("close"), { code: 1006 })); }
  }
  const status = vi.fn();
  const start = () => {
    const client = new ProtocolClient({ status, event: () => undefined });
    client.connect();
    const socket = FakeSocket.all[0] as FakeSocket;
    socket.greet();
    return { client, socket };
  };
  beforeEach(() => {
    vi.useFakeTimers();
    FakeSocket.all = [];
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.stubGlobal("location", { href: "http://localhost/" });
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it("connects at once when the connection is known to be lost", () => {
    const { client, socket } = start();
    socket.lose();
    expect(FakeSocket.all).toHaveLength(1);
    client.returned(0);
    expect(FakeSocket.all).toHaveLength(2);
  });
  it("asks the server after a long time, and connects again when no answer comes in 3 seconds", () => {
    const { client, socket } = start();
    client.returned(60_000);
    expect(socket.sent.map(({ method }) => method)).toEqual(["server.info"]);
    vi.advanceTimersByTime(2_900);
    expect(FakeSocket.all).toHaveLength(1);
    vi.advanceTimersByTime(200);
    expect(FakeSocket.all).toHaveLength(2);
  });
  it("keeps a connection that answers", async () => {
    const { client, socket } = start();
    client.returned(60_000);
    socket.say({ id: socket.sent[0]?.id, error: { code: "invalid", message: "" } });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(FakeSocket.all).toHaveLength(1);
  });
  it("asks nothing after a short time", () => {
    const { client, socket } = start();
    client.returned(20_000);
    expect(socket.sent).toEqual([]);
  });
  it("leaves a page alone that is not signed in", () => {
    new ProtocolClient({ status, event: () => undefined }).returned(60_000);
    const { client } = start();
    client.close();
    client.returned(60_000);
    expect(FakeSocket.all).toHaveLength(1);
  });
});
