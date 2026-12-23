import type { ChatMessage, ContentPart } from "../../../packages/runtime/src/index.ts";
import { describe, expect, it } from "vitest";
import { characters, holdsPicture, tokensFor } from "../../../packages/core/src/conversation/tokens.ts";
import { createHarness } from "../../fixtures/harness.ts";

const picture: ContentPart = { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } };
const text = "word ".repeat(800);

describe("what a model's tokens for each character are learned from", () => {
  it("learns nothing from a request with a picture, and learns from the same request without it", async () => {
    const h = await createHarness((request) => ({ text: "Seen.", promptTokens: holdsPicture(request.messages) ? 4000 : 2000 }), {
      userContent: (_space, event) => (event.body.text.startsWith("Look") ? [{ type: "text", text: event.body.text }, picture] : event.body.text),
    });
    const { id } = h.create();
    await h.say(id, `Look: ${text}`);
    expect(h.reply(id)?.body).toMatchObject({ text: "Seen.", usage: { promptTokens: 4000 } });
    expect(tokensFor(1000, h.ref.model)).toBe(290);

    // The picture stays in the conversation, so every later request holds it as well.
    await h.say(id, text);
    expect(tokensFor(1000, h.ref.model)).toBe(290);

    const other = h.create();
    await h.say(other.id, text);
    expect(h.reply(other.id)?.body).toMatchObject({ usage: { promptTokens: 2000 } });
    const sent = h.model.requests.at(-1);
    expect(tokensFor(1000, h.ref.model)).toBe(Math.ceil(1000 * (2000 / characters(sent?.messages ?? [], sent?.tools))));
    expect(tokensFor(1000, h.ref.model)).not.toBe(290);
  });

  it("finds a picture in any message, and none in text alone", () => {
    const system: ChatMessage = { role: "system", content: "Be brief." };
    expect(holdsPicture([])).toBe(false);
    expect(holdsPicture([system, { role: "user", content: "image_url" }, { role: "user", content: [{ type: "text", text: "Hi" }] }])).toBe(false);
    expect(holdsPicture([system, { role: "user", content: [{ type: "text", text: "Hi" }, picture] }, { role: "assistant", content: "Hello." }])).toBe(true);
  });
});
