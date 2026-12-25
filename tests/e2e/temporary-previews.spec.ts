import { expect, test } from "./helpers.ts";

const page1 = (colour: string) => `<!doctype html><meta name="viewport" content="width=device-width"><title>Shop</title><link rel="stylesheet" href="/look.css"><body><h1>Our shop</h1><p id="p">without script</p><a href="second.html">The second page</a><script src="/app.js"></script><!--${colour}-->`;
for (const width of [390, 1280]) for (const colorScheme of ["light", "dark"] as const) test(`previews ${width} ${colorScheme}`, async ({ admin: page, server, script }) => {
  test.setTimeout(120_000);
  const shot = async (name: string) => { await page.waitForTimeout(500); await page.screenshot({ path: `test-results/pictures/preview-${name}-${width}-${colorScheme}.png` }); };
  await page.setViewportSize({ width, height: 900 });
  await page.emulateMedia({ colorScheme });
  const files: [string, string][] = [["site/index.html", page1("a")], ["site/second.html", "<!doctype html><h1>Second</h1>"], ["site/look.css", "h1 { color: rgb(10, 90, 200) }"], ["site/app.js", 'document.getElementById("p").textContent = "with script"; console.error("The price is missing"); setTimeout(() => { for (let i = 0; i < 500; i++) parent.postMessage({ nh: "preview", path: "/flood" + i, entries: [{ level: "warning", text: "flood " + i }] }, "*"); null.x; }, 1500);']];
  let next = 0;
  script(() => { const file = files[next++]; return file ? { calls: [{ name: "write", args: { path: file[0], content: file[1] } }] } : { text: "The page is written." }; });
  await page.goto(`http://localhost:${server.port}/#/agent`);
  await page.waitForTimeout(500);
  await shot("before");
  await page.getByRole("textbox").last().fill("Write the page");
  await page.keyboard.press("ControlOrMeta+Enter");
  await page.waitForTimeout(500);
  if (await page.getByRole("button", { name: /^start/i }).count()) await page.getByRole("button", { name: /^start/i }).first().click();
  for (let i = 0; i < 6; i++) { const allow = page.getByRole("button", { name: /^allow/i }).first(); if (await allow.isVisible({ timeout: 1500 }).catch(() => false)) await allow.click(); await page.waitForTimeout(400); }
  await expect(page.getByText("The page is written.")).toBeVisible({ timeout: 20_000 });
  await shot("reply");
  await page.getByRole("button", { name: "Preview index.html" }).click();
  const frame = page.frameLocator("iframe.preview-frame");
  await expect(frame.getByText("with script")).toBeVisible();
  await expect(frame.getByRole("heading")).toHaveCSS("color", "rgb(10, 90, 200)");
  await page.waitForTimeout(2500);
  const began = Date.now();
  await page.getByRole("button", { name: "Show", exact: true }).click();
  await expect(page.getByRole("list", { name: "What the page reported" })).toBeVisible();
  console.log(`answered after ${Date.now() - began} ms, ${await page.locator(".preview-entry").count()} entries`);
  expect(await page.locator(".preview-entry").count()).toBeLessThanOrEqual(56);
  await shot("panel");
  await page.getByRole("button", { name: "Hide" }).click();
  if (width > 800) { await page.getByRole("button", { name: "Phone" }).click(); await shot("phone"); await page.getByRole("button", { name: "Full width" }).click(); }
  await frame.getByRole("link").click();
  await expect(frame.getByText("Second")).toBeVisible();
  await page.waitForTimeout(600);
  await expect(page.locator(".preview-path")).toHaveText("/second.html");
  await page.getByRole("button", { name: "Full window" }).click();
  await expect(frame.getByText("with script")).toBeVisible();
  await shot("window");
  const src = await page.locator("iframe.preview-frame").getAttribute("src");
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(page.getByText("This preview has ended.")).toBeVisible();
  await shot("ended");
  expect((await page.request.get(src ?? "", { headers: { "sec-fetch-dest": "iframe" } })).status()).toBe(404);
});
