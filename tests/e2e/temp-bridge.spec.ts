import { expect, test } from "./helpers.ts";

// TEMPORARY: the page in a plain browser, and with something in the bridge's place that is not what it expects.
const location = async (page: import("@playwright/test").Page) => {
  await page.getByRole("button", { name: /Location/ }).click();
  const text = await page.getByRole("menuitemradio", { name: /This computer/ }).innerText();
  await page.keyboard.press("Escape");
  return text;
};
const browser = "Open the desktop app on this computer to work in its folders.";

test("a browser has no bridge, and says what to do", async ({ admin: page }) => {
  expect(await page.evaluate(() => "newharnessDesktop" in globalThis)).toBe(false);
  expect(await location(page)).toContain(browser);
  await expect(page.getByRole("menuitemradio", { name: /This computer/ })).toHaveCount(0);
  await page.evaluate(() => { (globalThis as unknown as { location: { hash: string } }).location.hash = "#/agent"; });
  expect(await location(page)).toContain(browser);
  await page.evaluate(() => { (globalThis as unknown as { location: { hash: string } }).location.hash = "#/workspaces"; });
  await expect(page.getByRole("button", { name: "Folders on this computer" })).toHaveCount(0);
});

test("wrong things in the bridge's place are no bridge, and wrong answers are not taken", async ({ admin: page }) => {
  const wrongs = ["1", "null", "[]", "{}", "{version:2,platform:'darwin',has:['link-folder'],call(){},on(){}}", "{version:1,platform:'beos',has:['link-folder'],call(){},on(){}}", "{version:1,platform:'linux',has:'link-folder',call(){},on(){}}", "{version:1,platform:'linux',has:['link-folder'],call:1,on(){}}", "{version:1,platform:'linux',has:['link-folder']}"];
  for (const wrong of wrongs) {
    await page.addInitScript(`Object.defineProperty(globalThis, "newharnessDesktop", { configurable: true, value: ${wrong} })`);
    await page.reload();
    expect(await location(page), wrong).toContain(browser);
  }
  await page.addInitScript(`Object.defineProperty(globalThis, "newharnessDesktop", { configurable: true, value: { version: 1, platform: "linux", has: ["link-folder", "made-up", 7, {}],
    on(name, act) { setTimeout(() => { for (const value of [undefined, 1, {}, { conversationId: "../../settings" }, { conversationId: 5 }, { connected: "yes", folders: [] }, { connected: true, folders: [{ id: "<img>", name: 1 }] }]) try { act(value); } catch {} }, 100); return 5; },
    async call(name) { globalThis.asked = [...(globalThis.asked ?? []), name]; if (name === "state") return { connected: 1, folders: "x" }; if (name === "chooseFolder") return { workspaceId: "../x" }; throw new Error("<img src=x> /Users/somebody/secret"); } } })`);
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();
  await page.waitForTimeout(500);
  expect(page.url()).not.toContain("settings");
  await page.evaluate(() => { (globalThis as unknown as { location: { hash: string } }).location.hash = "#/agent"; });
  await page.getByRole("button", { name: /Location/ }).click();
  await page.getByRole("menuitemradio", { name: /This computer/ }).click();
  await expect(page.getByText("The app could not do that.")).toBeVisible();
  await page.evaluate(() => { (globalThis as unknown as { location: { hash: string } }).location.hash = "#/workspaces"; });
  await page.getByRole("button", { name: "Folders on this computer" }).click();
  await expect(page.getByText("The app could not do that.").first()).toBeVisible();
  await expect(page.getByText("somebody")).toHaveCount(0);
  expect(await page.evaluate(() => (globalThis as unknown as { asked: string[] }).asked)).toEqual(["state", "take", "chooseFolder", "openFolders"]);
});
