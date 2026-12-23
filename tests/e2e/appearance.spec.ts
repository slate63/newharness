import type { Page } from "@playwright/test";
import { box, confirmPassword, expect, password, send, test } from "./helpers.ts";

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
const beforeTheApp = async (page: Page) => { await page.route(/\/assets\/(?!theme-)[^/]*\.js$/, () => undefined); await page.reload({ waitUntil: "commit" }); await expect.poll(() => page.evaluate("document.styleSheets.length > 0 && document.body !== null").catch(() => false)).toBe(true); };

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

test("a new account does not take over the theme of the last person here", async ({ admin: page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await openGeneral(page);
  await page.getByRole("radio", { name: "Dark", exact: true }).check();
  await expectTheme(page, "dark");
  await page.evaluate("location.hash = '#/settings/users'");
  await page.getByRole("button", { name: /invite/i }).first().click();
  await page.locator("dialog[open]").getByRole("button", { name: /make|create|invite/i }).last().click();
  await confirmPassword(page);
  const pattern = /[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}/;
  await expect(page.getByText(pattern).first()).toBeVisible();
  const code = pattern.exec(await page.locator("body").innerText())?.[0] ?? "";
  await page.context().clearCookies();
  await page.reload();
  await page.getByRole("button", { name: /invitation/i }).click();
  await expectTheme(page, "dark");
  await page.getByLabel(/invitation code|^code/i).fill(code);
  await page.getByLabel(/^username/i).fill("bob");
  for (const field of await page.locator("input[type=password]").all()) await field.fill(password);
  await page.keyboard.press("Enter");
  await expect(page.locator("input[type=password]")).toHaveCount(0);
  await openGeneral(page);
  await expect(page.getByRole("radio", { name: "Same as this device" })).toBeChecked();
  await expectTheme(page, "white");
});

/** Words too close to the shape painted under them, and legend swatches too close to each other or to the card. */
const measureDiagrams = `(() => {
  const light = (colour) => { const [r, g, b] = colour.match(/[\\d.]+/g).slice(0, 3).map((part) => part / 255).map((part) => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05; };
  const ratio = (one, two) => Math.max(light(one), light(two)) / Math.min(light(one), light(two));
  const fill = (element) => getComputedStyle(element).fill;
  const under = (word) => { const at = word.getBoundingClientRect(); return document.elementsFromPoint(at.x + at.width / 2, at.y + at.height / 2).find((element) => /^(rect|path|circle)$/.test(element.tagName) && fill(element) !== "none"); };
  const words = [...document.querySelectorAll(".diagram svg text")].filter((word) => !word.closest(".legend"));
  const swatches = [...document.querySelectorAll(".diagram .legend rect")].map(fill);
  let card = document.querySelector(".diagram .legend");
  while (getComputedStyle(card).backgroundColor === "rgba(0, 0, 0, 0)") card = card.parentElement;
  const greys = [...swatches, getComputedStyle(card).backgroundColor];
  return {
    words: words.length, swatches: swatches.length,
    hardToRead: words.filter((word) => !under(word) || ratio(fill(word), fill(under(word))) < 4.5).map((word) => word.textContent),
    alike: greys.flatMap((one, at) => greys.slice(at + 1).filter((two) => ratio(one, two) < 1.25).map((two) => one + " and " + two)),
  };
})()`;

test("words and slices in diagrams can be told apart in both themes", async ({ admin: page, script }) => {
  const sources = ["timeline\n 2002 : L\n 2004 : F\n 2005 : Y\n 2006 : Z", "mindmap\n  root((Plan))\n    First\n    Second\n    Third\n    Fourth", 'pie\n "Reading" : 40\n "Writing" : 30\n "Testing" : 20\n "Other" : 10'];
  script(() => ({ text: sources.map((source) => `\`\`\`mermaid\n${source}\n\`\`\``).join("\n\n") }));
  await page.setViewportSize({ width: 1280, height: 2400 });
  await page.emulateMedia({ colorScheme: "light" });
  await send(page, "draw");
  await expect(page.locator(".diagram svg")).toHaveCount(3);
  for (const theme of ["white", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme === "dark" ? "dark" : "light" });
    await expectTheme(page, theme);
    // The drawings are made again after the page itself has changed, so wait for their words to follow.
    await expect.poll(() => page.evaluate(measureDiagrams)).toEqual({ words: 17, hardToRead: [], swatches: 4, alike: [] });
  }
});
