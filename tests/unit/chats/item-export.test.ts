import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TestClient } from "../../fixtures/client.ts";
import { png } from "../../fixtures/pictures.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

let server: TestServer;
let ada: TestClient;
let of: { conversationId: string; id: string };
beforeAll(async () => {
  server = await startTestServer();
  ada = await server.administrator();
  const { id: conversationId } = await ada.call("conversations.create", { kind: "chat" });
  const { id } = await ada.call("panel.create", { conversationId, type: "markdown", title: "Plan", content: "# One\r\ntwo" });
  of = { conversationId, id };
}, 60_000);
afterAll(() => server.stop());

const invalid = (message: string | RegExp) => ({ code: "invalid", message: expect.stringMatching(message) });
const picture = (width: number, height: number) => png(width, height).toString("base64");

describe("an item as a file", () => {
  it("comes by a link that works once, in the version that was asked for", async () => {
    const { versions } = await ada.call("panel.list", { conversationId: of.conversationId }).then(([item]) => item!);
    const { panel, spaces } = server.core.services;
    panel.update(spaces.get((await ada.call("server.info", {})).user.id), of.conversationId, of.id, "new");
    const load = async (version?: number) => {
      const { ticket, lost } = await ada.call("panel.export", { ...of, format: "md", ...(version !== undefined && { version }) });
      expect(lost).toEqual([]);
      const first = await ada.http("GET", `/api/download/${ticket}`);
      expect((await ada.http("GET", `/api/download/${ticket}`)).status).not.toBe(200);
      return [first.status, first.headers["content-disposition"], first.body];
    };
    expect(await load(versions[0]?.number)).toEqual([200, expect.stringContaining('filename="Plan.md"'), "# One\ntwo"]);
    expect((await load())[2]).toBe("new");
    await expect(ada.call("panel.export", { ...of, format: "md", version: 99 })).rejects.toMatchObject({ code: "not-found" });
  });

  it("is offered only in formats that this server can make", async () => {
    const { exports = [] } = await ada.call("server.info", {});
    expect(exports).toContain("md");
    for (const format of ["docx", "pptx", "xlsx", "csv"] as const) if (!exports.includes(format)) await expect(ada.call("panel.export", { ...of, format })).rejects.toMatchObject(invalid("cannot be made"));
    const code = await ada.call("panel.create", { conversationId: of.conversationId, type: "code", title: "a", content: "x" });
    await expect(ada.call("panel.export", { conversationId: of.conversationId, id: code.id, format: "md" })).rejects.toMatchObject(invalid("cannot be made"));
  });

  it("takes pictures only when they are PNG, not too large and not too many", async () => {
    const send = (pictures: string[]) => ada.call("panel.export", { ...of, format: "md", pictures });
    await send(Array.from({ length: 40 }, () => picture(4000, 4000)));
    await send([picture(2, 2), "", picture(2, 2)]);
    await expect(send(Array.from({ length: 41 }, () => picture(2, 2)))).rejects.toMatchObject(invalid("pictures"));
    for (const wrong of [Buffer.from("GIF89a, no PNG").toString("base64"), "%%%", picture(4001, 10), picture(10, 4001)]) await expect(send([picture(2, 2), wrong])).rejects.toMatchObject(invalid("PNG"));
    await expect(send(["A".repeat(1_300_000), "A".repeat(1_300_000)])).rejects.toMatchObject(invalid("too large"));
  });
});
