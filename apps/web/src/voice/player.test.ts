import { PROTOCOL_VERSION, type UserSettings } from "@newharness/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { preferences } from "../state/preferences.ts";
import { client, signOut } from "../state/session.ts";
import { back, following, goOn, next, pause, player, read, stop } from "./player.ts";

class Utterance {
  lang = ""; rate = 1; voice: SpeechSynthesisVoice | null = null;
  onstart: (() => void) | null = null; onend: (() => void) | null = null; onerror: ((event: { error: string }) => void) | null = null;
  constructor(readonly text: string) {}
}
/** A browser that says nothing by itself: a test ends each piece. */
class Synthesis extends EventTarget {
  voices: SpeechSynthesisVoice[] = [];
  queue: Utterance[] = [];
  said: Utterance[] = [];
  cancelled = 0;
  starts = true;
  /** As in Chromium: what is said right after a cancel is lost without a word. */
  #deaf = false;
  get speaking(): boolean { return this.queue.length > 0; }
  get pending(): boolean { return this.queue.length > 1; }
  getVoices = (): SpeechSynthesisVoice[] => this.voices;
  speak = (utterance: Utterance): void => {
    if (this.#deaf) return;
    this.queue.push(utterance);
    this.said.push(utterance);
    if (this.starts) utterance.onstart?.();
  };
  cancel = (): void => {
    this.cancelled++;
    this.#deaf = true;
    setTimeout(() => { this.#deaf = false; });
    for (const utterance of this.queue.splice(0)) utterance.onerror?.({ error: "canceled" });
  };
  async end(): Promise<void> {
    this.queue.shift()?.onend?.();
    await vi.advanceTimersByTimeAsync(0);
  }
  come(...voices: SpeechSynthesisVoice[]): void {
    this.voices = voices;
    this.dispatchEvent(new Event("voiceschanged"));
  }
}
const voice = (name: string, lang: string, localService = true, more: Partial<SpeechSynthesisVoice> = {}): SpeechSynthesisVoice => ({ name, lang, localService, voiceURI: name, default: false, ...more });
const anna = voice("Anna", "de-DE"), online = voice("Google Deutsch", "de-DE", false), samantha = voice("Samantha", "en-US");
const german = "Das ist nicht der Weg, den wir gehen. Wir sind noch nicht da. Es ist auch nicht weit.";
const settings = { language: null, readWith: "device", dictateWith: "auto", voice: "", speed: 1, pause: 900, interrupt: false } as const;
const choose = (change: Partial<UserSettings["voice"]> = {}) => preferences.set({ settings: { voice: { ...settings, ...change } } as UserSettings });

let device: Synthesis;
/** Each test begins long after the one before it, whose last cancel no longer counts. */
let clock = Date.now();
/** After something was cut off, the next piece begins a moment later. */
const moment = () => vi.advanceTimersByTimeAsync(100);
const texts = () => device.said.map(({ text }) => text);
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(clock += 3_600_000);
  device = new Synthesis();
  device.voices = [online, anna, samantha];
  vi.stubGlobal("speechSynthesis", device);
  vi.stubGlobal("SpeechSynthesisUtterance", Utterance);
  vi.stubGlobal("document", { documentElement: { lang: "en" } });
  choose();
});
afterEach(() => {
  stop();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("the voice", () => {
  it("is never one that sends the text away, although it is the first and the default", () => {
    device.voices = [voice("Google Deutsch", "de-DE", false, { default: true }), anna];
    read([{ eventId: "a", text: german }]);
    expect(device.said[0]).toMatchObject({ voice: anna, lang: "de-DE" });
  });
  it("is missing when the only one for the language sends the text away", async () => {
    device.voices = [online, samantha];
    read([{ eventId: "a", text: german }]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(device.said).toEqual([]);
    expect(player.get()).toEqual({ eventId: null, block: 0, state: "off", problem: "This device has no voice for German. Add one in its settings." });
  });
  it("is not one that sends the text away even when the settings name it", () => {
    choose({ voice: "Google Deutsch" });
    read([{ eventId: "a", text: german }]);
    expect(device.said[0]?.voice).toBe(anna);
  });
  it("may arrive up to two seconds late", async () => {
    device.voices = [];
    read([{ eventId: "a", text: german }]);
    await vi.advanceTimersByTimeAsync(1500);
    expect(device.said).toEqual([]);
    device.come(online);
    expect(device.said).toEqual([]);
    device.come(online, anna);
    expect(device.said[0]?.voice).toBe(anna);
    await vi.advanceTimersByTimeAsync(3000);
    expect(player.get().state).toBe("reading");
  });
  it("does not begin when reading was stopped before it arrived", async () => {
    device.voices = [];
    read([{ eventId: "a", text: german }]);
    stop();
    device.come(anna);
    await vi.advanceTimersByTimeAsync(3000);
    expect(device.said).toEqual([]);
    expect(player.get().problem).toBe("");
  });
  it("is the chosen one where it speaks the language, at the chosen speed", async () => {
    const petra = voice("Petra", "de_DE");
    device.voices = [anna, petra, samantha];
    choose({ voice: "Petra", speed: 1.25 });
    read([{ eventId: "a", text: german }]);
    expect(device.said[0]).toMatchObject({ voice: petra, rate: 1.25 });
    read([{ eventId: "b", text: "This is the way that we have to go." }]);
    await moment();
    expect(device.said[1]?.voice).toBe(samantha);
  });
  it("is not a joke voice of the system while there is another", () => {
    device.voices = [voice("Albert", "en-US"), voice("Bad News", "en-US"), samantha];
    read([{ eventId: "a", text: "This is the way that we have to go." }]);
    expect(device.said[0]?.voice).toBe(samantha);
  });
  it("speaks the language of the settings, or that of the page when the reply does not show one", async () => {
    read([{ eventId: "a", text: "OK" }]);
    expect(device.said[0]?.voice).toBe(samantha);
    choose({ language: "de" });
    read([{ eventId: "a", text: "OK" }]);
    await moment();
    expect(device.said[1]?.voice).toBe(anna);
  });
});

describe("reading", () => {
  const four = "One is here. Two is here.\n\nThree is here.\n\n```\ncode\n```";
  it("begins in the press itself, goes through the pieces one at a time and ends", async () => {
    read([{ eventId: "a", text: four }, { eventId: "b", text: "Five is here." }]);
    expect(texts()).toEqual(["One is here."]);
    expect(player.get()).toEqual({ eventId: "a", block: 0, state: "reading", problem: "" });
    await device.end();
    await device.end();
    expect(device.queue).toHaveLength(1);
    expect(player.get()).toMatchObject({ eventId: "a", block: 1 });
    await device.end();
    expect(texts().at(-1)).toBe("Code, 1 line.");
    await device.end();
    expect(player.get()).toMatchObject({ eventId: "b", block: 0 });
    await device.end();
    expect(texts()).toHaveLength(5);
    expect(player.get()).toEqual({ eventId: null, block: 0, state: "off", problem: "" });
  });
  it("says the third piece again after a pause", async () => {
    read([{ eventId: "a", text: four }]);
    await device.end();
    await device.end();
    pause();
    expect(device.queue).toEqual([]);
    expect(player.get()).toMatchObject({ block: 1, state: "paused" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(texts()).toHaveLength(3);
    goOn();
    await moment();
    expect(texts().slice(2)).toEqual(["Three is here.", "Three is here."]);
    expect(player.get().state).toBe("reading");
  });
  it("leaves one piece in the queue after Next in the middle of one", async () => {
    read([{ eventId: "a", text: four }]);
    next();
    await moment();
    expect(device.queue.map(({ text }) => text)).toEqual(["Two is here."]);
    back();
    back();
    await moment();
    expect(device.queue.map(({ text }) => text)).toEqual(["One is here."]);
  });
  it("moves on in a pause without a sound, and ends after the last piece", () => {
    read([{ eventId: "a", text: four }]);
    pause();
    next();
    next();
    expect(texts()).toHaveLength(1);
    expect(player.get()).toMatchObject({ block: 1, state: "paused" });
    next();
    next();
    expect(player.get().state).toBe("off");
  });
  it("stops the first reply when a second one begins", async () => {
    read([{ eventId: "a", text: four }]);
    read([{ eventId: "b", text: "Another one is here." }]);
    await moment();
    expect(device.cancelled).toBe(1);
    expect(device.queue.map(({ text }) => text)).toEqual(["Another one is here."]);
    expect(player.get()).toMatchObject({ eventId: "b", state: "reading" });
  });
  it("leaves nothing in the queue after Stop and after signing out", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ state: "signed-out", protocolVersion: PROTOCOL_VERSION }));
    vi.spyOn(client, "close").mockImplementation(() => undefined);
    for (const leave of [stop, signOut]) {
      choose();
      read([{ eventId: "a", text: four }]);
      await leave();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(device.queue).toEqual([]);
      expect(player.get()).toEqual({ eventId: null, block: 0, state: "off", problem: "" });
    }
    expect(texts()).toHaveLength(2);
  });
  it("goes on at once when Pause and Go on are pressed quickly, and Stop still ends it in that moment", async () => {
    read([{ eventId: "a", text: four }]);
    pause();
    goOn();
    await moment();
    expect(device.queue.map(({ text }) => text)).toEqual(["One is here."]);
    next();
    stop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(device.queue).toEqual([]);
  });
  it("lets the page follow again with each start and each step", () => {
    read([{ eventId: "a", text: four }]);
    for (const act of [next, back, () => read([{ eventId: "b", text: four }])]) {
      following.set({ on: false });
      act();
      expect(following.get().on).toBe(true);
    }
  });
});

describe("a browser that stays silent", () => {
  it("is named after five seconds, and nothing is left in the queue", async () => {
    device.starts = false;
    read([{ eventId: "a", text: german }]);
    await vi.advanceTimersByTimeAsync(4900);
    expect(player.get().state).toBe("reading");
    await vi.advanceTimersByTimeAsync(100);
    expect(player.get()).toMatchObject({ state: "off", problem: "This browser does not start to speak. Tap Read aloud once more." });
    expect(device.queue).toEqual([]);
  });
  it("is asked once more when it had spoken before, and reading goes on with the same piece", async () => {
    read([{ eventId: "a", text: german }]);
    device.starts = false;
    await device.end();
    expect(texts()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(2000);
    device.starts = true;
    await moment();
    expect(texts().slice(1)).toEqual(["Wir sind noch nicht da.", "Wir sind noch nicht da."]);
    expect(device.queue).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(player.get()).toMatchObject({ state: "reading", problem: "" });
    await device.end();
    expect(texts().at(-1)).toBe("Es ist auch nicht weit.");
  });
  it("is named when asking once more does not help, and Stop ends the waiting", async () => {
    read([{ eventId: "a", text: german }]);
    device.starts = false;
    await device.end();
    await vi.advanceTimersByTimeAsync(4900);
    expect(player.get().state).toBe("reading");
    await vi.advanceTimersByTimeAsync(100);
    expect(player.get()).toMatchObject({ state: "off", problem: "This browser does not start to speak. Tap Read aloud once more." });
    expect(texts()).toHaveLength(3);
    device.starts = true;
    read([{ eventId: "a", text: german }]);
    await moment();
    device.starts = false;
    await device.end();
    await vi.advanceTimersByTimeAsync(2000);
    stop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(texts()).toHaveLength(5);
    expect(device.queue).toEqual([]);
  });
  it("is not named when a piece takes longer than that", async () => {
    read([{ eventId: "a", text: german }]);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(player.get().state).toBe("reading");
  });
  it("is named when it refuses, or stops in the middle", async () => {
    read([{ eventId: "a", text: german }]);
    device.queue.shift()?.onerror?.({ error: "not-allowed" });
    await vi.advanceTimersByTimeAsync(0);
    expect(player.get().problem).toBe("This browser does not start to speak. Tap Read aloud once more.");
    read([{ eventId: "a", text: german }]);
    expect(player.get().problem).toBe("");
    device.queue.shift()?.onerror?.({ error: "synthesis-failed" });
    await vi.advanceTimersByTimeAsync(0);
    expect(player.get().problem).toBe("This browser stopped speaking. Tap Read aloud once more.");
  });
});
