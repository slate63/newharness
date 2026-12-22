import { networkInterfaces } from "node:os";
import { expect, test } from "@playwright/test";
import { startTestServer } from "../fixtures/server.ts";
import { box, password, send } from "./helpers.ts";

const address = Object.values(networkInterfaces()).flat().find((each) => each && !each.internal && each.family === "IPv4")?.address;

/** What a person does with a new server on their NAS: open its address from another machine, without https. */
test("is set up and used at the machine's own address", async ({ page }) => {
  test.skip(!address, "this machine has no network");
  const server = await startTestServer({ env: { NH_BIND: "0.0.0.0" }, script: (request) => request.messages.at(-1)?.role === "tool" ? { text: "Hello from the model." }
    : { calls: [{ name: "panel", args: { action: "create", title: "Notes", type: "markdown", content: "# From the panel" } }] } });
  try {
    const problems: string[] = [];
    page.on("pageerror", (error) => problems.push(error.message));
    page.on("console", (message) => { if (/content security policy|refused to/i.test(message.text())) problems.push(message.text()); });
    await page.goto(`http://${address}:${server.port}/`);
    expect(await page.evaluate("window.isSecureContext")).toBe(false);
    await page.getByLabel(/setup code/i).fill(server.setupCode());
    await page.getByLabel(/^username/i).fill("ada");
    const fields = page.locator("input[type=password]");
    for (let i = 0; i < (await fields.count()); i++) await fields.nth(i).fill(password);
    await page.keyboard.press("Enter");
    await expect(box(page)).toBeVisible();
    await page.reload();
    await send(page, "hi");
    await expect(page.getByRole("article").getByText("Hello from the model.")).toBeVisible();
    await expect(page.frameLocator("iframe").getByRole("heading", { name: "From the panel" })).toBeVisible();
    // Copying works without the clipboard that browsers keep for https.
    await page.evaluate("document.addEventListener('copy', () => { document.title = 'copied ' + document.activeElement.value; })");
    await page.getByRole("button", { name: /^Copy/ }).last().click();
    await expect(page).toHaveTitle(/^copied ./);
    expect(problems).toEqual([]);
  } finally { await server.stop(); }
});
