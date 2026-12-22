import type { Page } from "@playwright/test";
import { box, expect, password, test } from "./helpers.ts";

const colours = { white: "rgb(255, 255, 255)", dark: "rgb(22, 22, 22)" };
const background = (page: Page) => page.evaluate<string>("getComputedStyle(document.body).backgroundColor");
const expectTheme = async (page: Page, theme: keyof typeof colours) => {
  await expect.poll(() => background(page)).toBe(colours[theme]);
  // The browser's bars: exactly one of the two colours applies, and it is the page's.
  expect(await page.evaluate(`[...document.querySelectorAll('meta[name="theme-color"]')].filter((bar) => matchMedia(bar.media).matches).map((bar) => bar.content)`))
    .toEqual([theme === "dark" ? "#161616" : "#ffffff"]);
};
const openGeneral = async (page: Page) => { await page.evaluate("location.hash = '#/settings/general'"); await expect(page.getByRole("radiogroup", { name: "Appearance" })).toBeVisible(); };
/** Holds back the app's own script, so what is on screen is what shows before it runs. */
const beforeTheApp = async (page: Page) => { await page.route("**/assets/*.js", () => undefined); await page.reload({ waitUntil: "commit" }); await expect.poll(() => page.evaluate("document.styleSheets.length > 0 && document.body !== null").catch(() => false)).toBe(true); };

test("the page follows the device until something else is chosen, and keeps the choice", async ({ admin: page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await expectTheme(page, "white");
  await page.emulateMedia({ colorScheme: "dark" });
  await expectTheme(page, "dark");
  await openGeneral(page);
  await expect(page.getByRole("radio", { name: "Same as this device" })).toBeChecked();
  await expect(page.getByText("Dark at the moment")).toBeVisible();
  await page.getByRole("radio", { name: "White", exact: true }).check();
  await expectTheme(page, "white");
  await page.evaluate("localStorage.removeItem('newharness.theme')");
  await page.reload();
  await expect(page.getByRole("radio", { name: "White", exact: true })).toBeChecked();
  await expectTheme(page, "white");
  await page.getByRole("radio", { name: "Same as this device" }).check();
  await expectTheme(page, "dark");
});

test("the remembered theme is there before the app starts", async ({ admin: page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await openGeneral(page);
  await page.getByRole("radio", { name: "Dark", exact: true }).check();
  await expect.poll(() => page.evaluate("localStorage.getItem('newharness.theme')")).toBe("dark");
  await beforeTheApp(page);
  expect(await page.locator("#root").innerHTML()).toBe("");
  await expectTheme(page, "dark");
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("a choice made while setting up stays with the new account, and the saved one wins at the next sign-in", async ({ page, server }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto(`http://localhost:${server.port}/`);
  await page.getByRole("radio", { name: "Dark", exact: true }).check();
  await expectTheme(page, "dark");
  await page.reload();
  await expect(page.getByRole("radio", { name: "Dark", exact: true })).toBeChecked();
  await page.getByLabel(/setup code/i).fill(server.setupCode());
  await page.getByLabel(/^username/i).fill("ada");
  for (const field of await page.locator("input[type=password]").all()) await field.fill(password);
  await page.keyboard.press("Enter");
  await expect(box(page)).toBeVisible();
  await openGeneral(page);
  await expect(page.getByRole("radio", { name: "Dark", exact: true })).toBeChecked();
  await page.context().clearCookies();
  await page.reload();
  await page.getByRole("radio", { name: "White", exact: true }).check();
  await expectTheme(page, "white");
  await page.getByLabel(/^username/i).fill("ada");
  await page.locator("input[type=password]").fill(password);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("radiogroup", { name: "Appearance" })).toBeVisible();
  await expectTheme(page, "dark");
});
