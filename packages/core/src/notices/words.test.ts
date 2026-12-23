import { describe, expect, it } from "vitest";
import { duringQuiet, messageFor, upTo } from "./words.ts";

const news = (over: object = {}) => ({ private: false, title: "Kitchen plan", state: "The reply is ready.", text: "I compared three", ...over });
const nothing = { title: "NewHarness", body: "Something is waiting for you." };

describe("what a device is told", () => {
  it("is as much as was chosen for it", () => {
    expect(messageFor(news(), "nothing")).toEqual(nothing);
    expect(messageFor(news(), "title")).toEqual({ title: "Kitchen plan", body: "The reply is ready." });
    expect(messageFor(news(), "text")).toEqual({ title: "Kitchen plan", body: "The reply is ready. I compared three" });
    expect(messageFor(news({ text: "" }), "text").body).toBe("The reply is ready.");
  });
  it("leaves out a reason unless the text may be said", () => {
    const failed = news({ state: "The job failed: connect 192.168.1.9 refused", text: "" });
    expect(messageFor(failed, "title").body).toBe("The job failed.");
    expect(messageFor(failed, "text").body).toBe("The job failed: connect 192.168.1.9 refused");
    expect(messageFor(news({ state: "The reply stopped: a: b" }), "title").body).toBe("The reply stopped.");
    // The reason was nothing but spaces, or stands on a line of its own.
    expect(messageFor(news({ state: "The reply stopped:" }), "title").body).toBe("The reply stopped.");
    expect(messageFor(news({ state: "The reply stopped:\nsecret.txt" }), "title").body).toBe("The reply stopped.");
    expect(messageFor(news({ state: "Paused after 40 steps. Open it to go on." }), "title").body).toBe("Paused after 40 steps. Open it to go on.");
  });
  it("is never a word of a private conversation", () => {
    for (const level of ["nothing", "title", "text"] as const) expect(messageFor(news({ private: true }), level)).toEqual(nothing);
    expect(upTo(news({ private: true }), "text")).toEqual({ nothing });
  });
  it("is kept for the levels up to that of the device and for none above", () => {
    expect(Object.keys(upTo(news(), "nothing"))).toEqual(["nothing"]);
    expect(Object.keys(upTo(news(), "title"))).toEqual(["nothing", "title"]);
    expect(upTo(news(), "text")).toEqual({ nothing, title: messageFor(news(), "title"), text: messageFor(news(), "text") });
  });
  it.each([
    ["Go to https://evil.example now", "Go to [link] now"],
    ["Go to HTTPS://evil.example/a?b=c.", "Go to [link]."],
    ["(see www.evil.example)", "(see [link])"],
    ["bank.example/login, now", "[link], now"],
    ["bank.example:8443/login", "[link]"],
    ["intent://scan#x and tel:+49123 and mailto:a@b.example", "[link] and [link] and [link]"],
    ["https://evil\u202E.example", "[link]"],
    ["打开https://evil.example/login", "打开[link]"],
    ["1https://evil.example", "[link]"],
    ["打开www.evil.example", "打开[link]"],
    ["L'hôtel:5 est loin", "L'hôtel:5 est loin"],
    ["and/or 3/4, src/main.ts, 10:30, note: this", "and/or 3/4, src/main.ts, 10:30, note: this"],
  ])("has no address in it: %s", (text, expected) => {
    expect(messageFor(news({ text }), "text").body).toBe(`The reply is ready. ${expected}`);
    expect(messageFor(news({ title: text }), "title").title).toBe(expected);
  });
  it("is plain, on one line and short", () => {
    expect(messageFor(news({ title: "a\u200Fb\u061Cc\u202Ed\u0007\ne" }), "title").title).toBe("abcd e");
    expect(messageFor(news({ title: "x".repeat(120), text: "y".repeat(200) }), "text")).toEqual({ title: "x".repeat(100), body: `The reply is ready. ${"y".repeat(140)}` });
    expect(messageFor(news({ title: `${"x".repeat(99)}😀` }), "title").title).toBe("x".repeat(99));
    expect(messageFor(news({ title: "\u200F" }), "title").title).toBe("New chat");
  });
  it("counts what came during quiet hours", () => {
    expect([duringQuiet(1), duringQuiet(4)]).toEqual([
      { title: "NewHarness", body: "1 thing happened during your quiet hours." }, { title: "NewHarness", body: "4 things happened during your quiet hours." },
    ]);
  });
});
