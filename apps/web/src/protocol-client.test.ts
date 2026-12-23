import { expect, it } from "vitest";
import { pictureAddress } from "./protocol-client.ts";

it("the address of a picture names where it is, and nothing in a name can add to it", () => {
  expect(pictureAddress({ conversationId: "c1", attachmentId: "a1" })).toBe("/api/picture?conversation=c1&attachment=a1");
  expect(pictureAddress({ conversationId: "c1", fileId: "f1" }, true)).toBe("/api/picture?conversation=c1&file=f1&view=1");
  const address = pictureAddress({ workspaceId: "w1", path: "a&view=1#x/ü ?.png" });
  expect([...new URL(address, "http://x").searchParams]).toEqual([["workspace", "w1"], ["path", "a&view=1#x/ü ?.png"]]);
});
