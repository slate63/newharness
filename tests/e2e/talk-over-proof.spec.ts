import type { Page } from "@playwright/test";
import { TestClient } from "../fixtures/client.ts";
import type { TestServer } from "../fixtures/server.ts";
import { expect, password, send, test } from "./helpers.ts";

/** A proof for one change, taken out again before the merge. The microphone and the voice are pretended; everything between them is real. */
async function pretend(page: Page): Promise<void> {
  await page.addInitScript({ content: `(() => {
    const state = window;
    state.mic = 0;
    state.saying = 0;
    navigator.mediaDevices.getUserMedia = async () => {
      const context = new AudioContext();
      const noise = context.createBuffer(1, context.sampleRate * 2, context.sampleRate);
      const data = noise.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      const source = new AudioBufferSourceNode(context, { buffer: noise, loop: true });
      const gain = context.createGain();
      const out = context.createMediaStreamDestination();
      source.connect(gain).connect(out);
      source.start();
      setInterval(() => { gain.gain.value = state.mic; }, 10);
      await context.resume();
      return out.stream;
    };
    class Said { voice = null; lang = ""; rate = 1; volume = 1; onstart = null; onend = null; onerror = null; constructor(text) { this.text = text; } }
    Object.defineProperty(window, "SpeechSynthesisUtterance", { value: Said });
    Object.defineProperty(window, "speechSynthesis", { value: {
      speaking: false, pending: false, addEventListener() {}, removeEventListener() {},
      getVoices: () => [{ localService: true, default: true, lang: "en-US", name: "Test", voiceURI: "test" }],
      speak(said) { this.speaking = true; if (said.volume > 0) { state.saying++; setTimeout(() => said.onstart?.(), 50); } },
      cancel() { this.speaking = false; },
    } });
  })();` });
}
const mic = (page: Page, level: number) => page.evaluate(`window.mic = ${level}`);
const seconds = (body: Buffer) => (body.length - 400) / 2 / 16_000;

async function toSpeaking(page: Page, server: TestServer, interrupt: boolean): Promise<TestClient> {
  const ada = new TestClient(server.port);
  await ada.signIn("signin", { username: "ada", password });
  await ada.connect();
  const [connection] = (await ada.call("models.connections", {})).filter((each) => each.models.length > 0);
  await ada.confirmed("models.setRoles", { transcription: { connectionId: connection!.id, model: connection!.models[0]!.id } });
  const settings = await ada.call("settings.get", {});
  await ada.call("settings.update", { voice: { ...settings.voice, interrupt } });
  await page.reload();
  await send(page, "hello");
  await page.getByRole("button", { name: "Talk", exact: true }).click();
  const view = page.locator("dialog.talk");
  await expect(view).toHaveAttribute("data-state", "listening");
  await page.waitForTimeout(500);
  await mic(page, 0.3);
  await page.waitForTimeout(1000);
  await mic(page, 0.001);
  await expect(view).toHaveAttribute("data-state", "speaking");
  await expect(view).toContainText(interrupt ? "Speak, or tap, to stop it" : "Tap to stop it and speak");
  // The microphone hears the voice of the assistant.
  await mic(page, 0.05);
  await page.waitForTimeout(3000);
  await expect(view).toHaveAttribute("data-state", "speaking");
  return ada;
}

test("whoever chose it can talk over the voice, and the first word counts", async ({ page, admin, server }) => {
  await pretend(admin);
  const before = server.model.heard.length;
  await toSpeaking(admin, server, true);
  const view = page.locator("dialog.talk");
  await mic(page, 0.4);
  await page.waitForTimeout(150);
  await mic(page, 0.05);
  await page.waitForTimeout(600);
  await expect(view).toHaveAttribute("data-state", "speaking");
  await mic(page, 0.4);
  await expect(view).toHaveAttribute("data-state", "listening", { timeout: 900 });
  await page.waitForTimeout(700);
  await mic(page, 0.001);
  await expect.poll(() => server.model.heard.length).toBe(before + 2);
  console.log("length of the turn that talked over it:", seconds(server.model.heard.at(-1)!));
  expect(seconds(server.model.heard.at(-1)!)).toBeGreaterThan(1.6);
});

test("without that choice nothing said over the voice is heard", async ({ page, admin, server }) => {
  await pretend(admin);
  await toSpeaking(admin, server, false);
  const heard = server.model.heard.length;
  await mic(page, 0.5);
  await page.waitForTimeout(2000);
  await expect(page.locator("dialog.talk")).toHaveAttribute("data-state", "speaking");
  expect(server.model.heard.length).toBe(heard);
});

test("the switch is there, off at first, and is kept", async ({ page, admin }) => {
  await admin.goto(`${new URL(admin.url()).origin}/#/settings/general`);
  const choice = page.getByRole("switch", { name: "Talk over the voice" });
  await expect(choice).toHaveAttribute("aria-checked", "false");
  await choice.click();
  await expect(choice).toHaveAttribute("aria-checked", "true");
  await page.reload();
  await expect(choice).toHaveAttribute("aria-checked", "true");
});
