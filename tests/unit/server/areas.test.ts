import { readdirSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { coreAccess } from "../../../packages/protocol/src/api.ts";
import { coreEvents, coreMethods, methodAccess, methods, PushedEvent } from "../../../packages/protocol/src/index.ts";
import { id, type Method, method, type MethodAccess, none } from "../../../packages/protocol/src/method.ts";

type Event = z.ZodObject<{ type: z.ZodLiteral<string> }>;
type Area = { name: string; methods: Record<string, Method>; access: Record<string, MethodAccess>; events: readonly Event[] };

const folder = new URL("../../../packages/protocol/src/areas/", import.meta.url);
/** Every file in the folder, so that one nobody joined to the protocol is noticed. */
const areas: Area[] = await Promise.all(readdirSync(folder).sort().map(async (file) => {
  const name = file.replace(/\.ts$/, "");
  const all = (await import(new URL(file, folder).href)) as Record<string, unknown>;
  return { name, methods: all[`${name}Methods`], access: all[`${name}Access`], events: all[`${name}Events`] } as Area;
}));
const twice = (names: string[]) => names.filter((name, index) => names.indexOf(name) !== index);
const typeOf = (event: Event) => event.shape.type.value;

afterEach(() => { vi.unstubAllGlobals(); vi.doUnmock("../../../packages/protocol/src/areas/items.ts"); vi.resetModules(); });

it("every area gives its methods, their access and its events", () => {
  expect(areas.length).toBeGreaterThan(0);
  expect(areas.filter((area) => !area.methods || !area.access || !Array.isArray(area.events)).map((area) => area.name)).toEqual([]);
});

it("no two areas define the same method", () => {
  const names = [coreMethods, ...areas.map((area) => area.methods)].flatMap((part) => Object.keys(part));
  expect(twice(names)).toEqual([]);
  expect(Object.keys(methods).sort()).toEqual(names.sort());
});

it("no two events have the same type", () => {
  const types = [...coreEvents, ...areas.flatMap((area) => area.events)].map((event) => typeOf(event as Event));
  expect(twice(types)).toEqual([]);
  expect(PushedEvent.options.map((event) => typeOf(event as Event)).sort()).toEqual(types.sort());
});

it("every method has an access, given by the area that defines it", () => {
  expect(Object.keys(methodAccess).sort()).toEqual(Object.keys(methods).sort());
  for (const part of [{ name: "core", methods: coreMethods, access: coreAccess }, ...areas]) {
    expect(Object.keys(part.access).sort(), part.name).toEqual(Object.keys(part.methods).sort());
    expect(methodAccess, part.name).toMatchObject(part.access);
  }
});

it("a method and an event of an area reach the protocol, and the interface's client reads the event", async () => {
  vi.resetModules();
  vi.doMock("../../../packages/protocol/src/areas/items.ts", () => ({
    itemsMethods: { "items.example": method(none, z.array(id)) },
    itemsAccess: { "items.example": "read" },
    itemsEvents: [z.object({ type: z.literal("items.example-changed"), id })],
  }));
  class Socket extends EventTarget {
    static last: Socket;
    constructor() { super(); Socket.last = this; }
    close(): void { /* nothing to close */ }
    receive(message: unknown): void { this.dispatchEvent(Object.assign(new globalThis.Event("message"), { data: JSON.stringify(message) })); }
  }
  vi.stubGlobal("WebSocket", Socket);
  vi.stubGlobal("location", { href: "http://localhost/" });
  const protocol = await import("../../../packages/protocol/src/index.ts");
  expect(protocol.methods).toHaveProperty(["items.example"]);
  expect(protocol.methodAccess).toHaveProperty(["items.example"], "read");

  // Named by a variable, because these checks are compiled without the types of a browser.
  const file = "../../../apps/web/src/protocol-client.ts";
  const { ProtocolClient } = (await import(file)) as { ProtocolClient: new (listener: object) => { connect: () => void; close: () => void } };
  const unreadable = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const events: unknown[] = [];
  const client = new ProtocolClient({ status: () => undefined, event: (event: unknown) => events.push(event) });
  client.connect();
  Socket.last.receive({ event: { type: "items.example-changed", id: "a" } });
  expect(events).toEqual([{ type: "items.example-changed", id: "a" }]);
  expect(unreadable).not.toHaveBeenCalled();
  Socket.last.receive({ event: { type: "items.nobody-knows" } });
  expect(events).toHaveLength(1);
  expect(unreadable).toHaveBeenCalledOnce();
  unreadable.mockRestore();
  client.close();
});
