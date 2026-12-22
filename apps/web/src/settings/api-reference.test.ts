import { describe, expect, it } from "vitest";
import { type ApiDocument, type Entry, type Schema, bodyProblem, cleanKey, curlOf, keyProblem, entriesOf, groupsOf, readAnswer, rowsOf, send, skeletonOf } from "./api-reference.ts";

const json = (schema: Schema) => ({ content: { "application/json": { schema } } });
const ref = (name: string): Schema => ({ $ref: `#/components/schemas/${name}` });
const method = (id: string, text: string, params: Schema, extra: Schema = {}, required: string[] = []): Record<string, Schema> => ({
  post: {
    operationId: id, tags: [id.split(".")[0]], description: text,
    requestBody: json({ type: "object", additionalProperties: false, properties: { params, ...extra }, required }),
    responses: { 200: { description: "Done.", ...json({ type: "object", properties: { result: ref("Tree") }, required: ["result"] }) } },
  },
});

const schemas: Record<string, Schema> = {
  "projects.create.params": {
    type: "object", additionalProperties: false, required: ["name"],
    properties: { name: { type: "string" }, colour: { type: "string", enum: ["red", "blue"] } },
  },
  Settings: { type: "object", properties: { offline: { type: "boolean" } } },
  Confirmation: { type: "object", properties: { password: { type: "string" }, secondFactor: { type: "string" } }, required: ["password"] },
  Tree: { type: "object", required: ["id", "children"], properties: { id: { type: "string" }, children: { type: "array", items: ref("Tree") } } },
};

const doc: ApiDocument = {
  paths: {
    "/api/v1/server.updateSettings": method("server.updateSettings", "Needs a key that may change things. Only for administrators. Needs the password in confirm.", ref("Settings"), { confirm: ref("Confirmation") }, ["confirm"]),
    "/api/v1/projects.list": method("projects.list", "Works with every key.", { type: "object", properties: {} }),
    "/api/v1/projects.create": method("projects.create", "Needs a key that may change things.", ref("projects.create.params"), {}, ["params"]),
    "/api/upload": { post: {
      operationId: "files.upload", tags: ["files"], description: "Adds a file to a conversation. Needs a key that may change things.",
      parameters: [{ name: "conversation", in: "query", required: true, schema: { type: "string" } }],
      requestBody: { required: true, content: { "application/octet-stream": {} } }, responses: { 200: { description: "Done.", ...json(ref("Tree")) } },
    } },
    "/api/download/{ticket}": { get: {
      operationId: "files.download", tags: ["files"], description: "Fetches a file once.",
      parameters: [{ name: "ticket", in: "path", required: true, schema: { type: "string" } }], responses: { 200: { description: "The file.", content: { "application/octet-stream": {} } } },
    } },
  },
  components: { schemas },
};

const by = Object.fromEntries(entriesOf(doc).map((entry) => [entry.id, entry])) as Record<string, Entry>;
const list = by["projects.list"]!;
const create = by["projects.create"]!;
const update = by["server.updateSettings"]!;

describe("the API reference reads the description", () => {
  it("lists every operation by name", () => {
    expect(entriesOf(doc).map((entry) => entry.id)).toEqual(["files.download", "files.upload", "projects.create", "projects.list", "server.updateSettings"]);
  });
  it("knows what changes things, what needs the password and what can be sent", () => {
    expect([list.changes, create.changes]).toEqual([false, true]);
    expect([create.needsPassword, update.needsPassword]).toEqual([false, true]);
    expect([list.sendable, by["files.upload"]!.sendable, by["files.download"]!.sendable]).toEqual([true, false, false]);
    expect([create.verb, create.path, by["files.download"]!.verb]).toEqual(["post", "/api/v1/projects.create", "get"]);
  });
  it("survives a description with nothing in it", () => {
    expect(entriesOf({ paths: {} })).toEqual([]);
    expect(entriesOf({} as ApiDocument)).toEqual([]);
  });
  it("groups by area and filters on name and description, whatever the case", () => {
    expect(groupsOf(entriesOf(doc), "").map((group) => [group.tag, group.entries.length])).toEqual([["files", 2], ["projects", 2], ["server", 1]]);
    expect(groupsOf(entriesOf(doc), " CREATE ").map((group) => group.entries.map((entry) => entry.id))).toEqual([["projects.create"]]);
    expect(groupsOf(entriesOf(doc), "administrators").map((group) => group.tag)).toEqual(["server"]);
    expect(groupsOf(entriesOf(doc), "zzz")).toEqual([]);
  });
});

describe("a schema becomes rows a person can read", () => {
  it("names each value, its kind and whether it is needed", () => {
    expect(rowsOf(create.params, schemas)).toEqual([
      { name: "name", depth: 0, kind: "text", required: true, note: "" },
      { name: "colour", depth: 0, kind: "text", required: false, note: "red, blue" },
    ]);
  });
  it("has no rows where there are no values", () => {
    expect(rowsOf(list.params, schemas)).toEqual([]);
    expect(rowsOf(null, schemas)).toEqual([]);
  });
  it("opens a schema that holds itself only once", () => {
    const rows = rowsOf(ref("Tree"), schemas);
    expect(rows.filter((row) => row.name === "children")).toHaveLength(1);
    expect(rows.find((row) => row.name === "children")?.kind).toBe("list of Tree");
  });
  it("puts what is inside a group one step in", () => {
    const rows = rowsOf({ type: "object", required: ["owner"], properties: { owner: { type: "object", required: ["id"], properties: { id: { type: "integer", minimum: 1 } } } } }, schemas);
    expect(rows).toEqual([
      { name: "owner", depth: 0, kind: "group", required: true, note: "" },
      { name: "id", depth: 1, kind: "number", required: true, note: "at least 1" },
    ]);
  });
  it("says so when a value may be empty or is one of several kinds", () => {
    const rows = rowsOf({ type: "object", properties: {
      end: { anyOf: [{ type: "string", format: "date-time" }, { type: "null" }] },
      what: { anyOf: [{ type: "string" }, { type: "number" }] },
      mode: { type: "string", const: "chat" },
      any: {},
      name: { type: "string", maxLength: 80 },
      tags: { type: "array", items: { type: "string" } },
    } }, schemas);
    expect(rows.map((row) => [row.name, row.kind, row.note])).toEqual([
      ["end", "text", "date-time, may be empty"],
      ["what", "one of: text, number", ""],
      ["mode", "text", "always chat"],
      ["any", "anything", ""],
      ["name", "text", "at most 80 characters"],
      ["tags", "list of text", ""],
    ]);
  });
  it("shows a list answer by what is in it", () => {
    expect(rowsOf({ type: "array", items: ref("Settings") }, schemas)).toEqual([
      { name: "each", depth: 0, kind: "group", required: true, note: "" },
      { name: "offline", depth: 1, kind: "yes or no", required: false, note: "" },
    ]);
  });
  it("counts one character as one", () => {
    expect(rowsOf({ type: "object", properties: { id: { type: "string", minLength: 1, maxLength: 1 } } }, schemas)[0]?.note).toBe("at least 1 character, at most 1 character");
  });
  it("stops at a schema that is not there", () => {
    expect(rowsOf(ref("Gone"), schemas)).toEqual([]);
  });
});

describe("a request to start from", () => {
  it("holds the required values only", () => {
    expect(JSON.parse(skeletonOf(list, schemas))).toEqual({});
    expect(JSON.parse(skeletonOf(create, schemas))).toEqual({ params: { name: "" } });
    expect(skeletonOf(create, schemas)).toBe('{\n  "params": {\n    "name": ""\n  }\n}');
  });
  it("has a place for the password where it is needed", () => {
    expect(JSON.parse(skeletonOf(update, schemas))).toEqual({ params: {}, confirm: { password: "" } });
  });
  it("ends for a schema that needs itself", () => {
    const entry: Entry = { ...create, params: ref("Tree") };
    expect(JSON.parse(skeletonOf(entry, schemas))).toEqual({ params: { id: "", children: [] } });
  });
});

describe("a line for the terminal", () => {
  it("names the key and never holds it", () => {
    expect(curlOf("http://localhost:8080", create, '{\n  "params": { "name": "Garden" }\n}')).toBe(`curl http://localhost:8080/api/v1/projects.create \\\n  -H "Authorization: Bearer $NEWHARNESS_KEY" \\\n  -d '{"params":{"name":"Garden"}}'`);
  });
  it("escapes a quote in the body for the shell", () => {
    expect(curlOf("http://x", create, `{"params":{"name":"it's"}}`)).toContain(`it'\\''s`);
  });
  it("keeps a body that is not JSON as it was typed", () => {
    expect(curlOf("http://x", create, "{oops")).toContain("-d '{oops'");
  });
});

it("takes the spaces off a pasted key", () => {
  expect(cleanKey("  nh_abc\n")).toBe("nh_abc");
});

describe("an answer is shown as it came", () => {
  it("shows JSON pretty and other text as it came", () => {
    expect(readAnswer(200, 5, '{"result":[]}')).toEqual({ status: 200, milliseconds: 5, text: '{\n  "result": []\n}', cut: false });
    expect(readAnswer(502, 5, "<html>Bad gateway</html>")).toMatchObject({ status: 502, text: "<html>Bad gateway</html>", cut: false });
    expect(readAnswer(204, 5, "")).toMatchObject({ status: 204, text: "" });
  });
  it("cuts a very long answer", () => {
    expect(readAnswer(200, 1, JSON.stringify("x".repeat(50)), 10)).toMatchObject({ cut: true, text: expect.stringMatching(/^.{10}$/s) });
  });
});

describe("a request is sent as a program would send it", () => {
  it("says what is wrong with a body", () => {
    expect([bodyProblem("{"), bodyProblem("[]"), bodyProblem('"x"'), bodyProblem("null"), bodyProblem("{}"), bodyProblem("  ")]).toEqual(["not-json", "not-object", "not-object", "not-object", null, null]);
  });
  it("asks for the method's address with the key and the request", async () => {
    const calls: string[][] = [];
    const answer = await send(create, "nh_abc", '{"params":{"name":"x"}}', async (...call) => { calls.push(call); return { status: 200, body: '{"result":{}}' }; });
    expect(calls).toEqual([["/api/v1/projects.create", "nh_abc", '{"params":{"name":"x"}}']]);
    expect(answer).toMatchObject({ status: 200, text: '{\n  "result": {}\n}' });
  });
  it("sends an empty request as an empty object", async () => {
    let sent = "";
    await send(list, "k", " ", async (_path, _key, body) => { sent = body; return { status: 200, body: "{}" }; });
    expect(sent).toBe("{}");
  });
  it("shows a refusal like any other answer", async () => {
    expect(await send(create, "k", "{}", async () => ({ status: 403, body: '{"error":{"code":"refused","message":"No."}}' }))).toMatchObject({ status: 403, text: expect.stringContaining("refused") });
  });
  it("answers with a problem when no answer comes", async () => {
    expect(await send(create, "k", "{}", async () => { throw new TypeError("Failed to fetch"); })).toEqual({ problem: "Failed to fetch" });
  });
});

describe("what the review found", () => {
  it("never writes the password or the code into the line for the terminal", () => {
    const line = curlOf("http://x", update, '{"params":{"offline":true},"confirm":{"password":"hunter2","secondFactor":"123456"}}');
    expect(line).not.toMatch(/hunter2|123456/);
    expect(line).toContain(`-d '{"params":{"offline":true},"confirm":{"password":"...","secondFactor":"..."}}'`);
  });
  it("leaves out a password that was not filled in, so that it does not count as a wrong one", async () => {
    const sent: string[] = [];
    const ask = async (_path: string, _key: string, body: string) => { sent.push(body); return { status: 200, body: "{}" }; };
    await send(update, "k", '{"params":{},"confirm":{"password":""}}', ask);
    await send(update, "k", '{"params":{},"confirm":{"password":"hunter2"}}', ask);
    expect(sent).toEqual(['{"params":{}}', '{"params":{},"confirm":{"password":"hunter2"}}']);
  });
  it("sees a key that cannot be sent as it is", () => {
    expect([keyProblem("nh_abc"), keyProblem(""), keyProblem("nh_abc\u200B"), keyProblem("nh_\u201Cabc"), keyProblem("nh a")]).toEqual([false, false, true, true, true]);
  });
  it("takes a method to change things unless the description says it does not", () => {
    const reworded = entriesOf({ paths: { "/api/v1/x.y": method("x.y", "May change things.", { type: "object", properties: {} }) } });
    expect(reworded[0]?.changes).toBe(true);
  });
  it("says nothing of the bounds every whole number has", () => {
    const whole = { type: "integer", minimum: -9007199254740991, maximum: 9007199254740991 };
    expect(rowsOf({ type: "object", properties: { seq: whole } }, schemas)[0]?.note).toBe("");
    const entry: Entry = { ...create, params: { type: "object", required: ["seq", "page"], properties: { seq: whole, page: { type: "integer", minimum: 1 } } } };
    expect(JSON.parse(skeletonOf(entry, schemas))).toEqual({ params: { seq: 0, page: 1 } });
  });
});
