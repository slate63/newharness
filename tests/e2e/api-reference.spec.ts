import type { Page } from "@playwright/test";
import { confirmPassword, expect, test } from "./helpers.ts";

/** Makes a key in Settings and gives it back, as the one time it is shown. */
const makeKey = async (page: Page, name: string, access: "Reading only" | "Reading and changing"): Promise<string> => {
  await page.getByRole("button", { name: "Make a key" }).click();
  const form = page.getByRole("dialog", { name: "Make a key" });
  await form.getByLabel("Name").fill(name);
  await form.getByLabel("What it may do").selectOption({ label: access });
  await form.getByLabel("Name").press("Enter");
  const shown = page.getByRole("dialog", { name: `Your key for ${name}` });
  const asked = page.locator("dialog input[type=password]");
  await expect(shown.or(asked).first()).toBeVisible();
  if (!(await shown.isVisible())) await confirmPassword(page);
  const key = (await shown.locator("code").textContent()) as string;
  await shown.getByRole("button", { name: "I have it" }).click();
  return key;
};

test("the API is read and tried from Settings with a pasted key", async ({ admin: page, server }) => {
  await page.goto(`http://localhost:${server.port}/#/settings/api`);
  const readKey = await makeKey(page, "Reader", "Reading only");
  const changeKey = await makeKey(page, "Writer", "Reading and changing");

  const reference = page.getByRole("region", { name: "API reference" });
  const filter = reference.getByLabel("Filter methods");
  const keyField = reference.getByLabel("Key to try with");
  const method = (name: string) => reference.locator("details.api-method").filter({ has: page.locator("summary code", { hasText: new RegExp(`^${name.replace(".", "\\.")}$`) }) });
  const open = async (name: string) => { await filter.fill(name); if ((await method(name).getAttribute("open")) === null) await method(name).locator("summary").click(); return method(name); };

  // Reading: every area is there, and the filter narrows it.
  await expect(reference.locator("details.api-group > summary").filter({ hasText: "projects" })).toBeVisible();
  await filter.fill("projects.cre");
  await expect(method("projects.create")).toBeVisible();
  await expect(method("projects.list")).toBeHidden();
  await filter.fill("zzz");
  await expect(reference.getByText("No method matches.")).toBeVisible();

  // Nothing is sent without a key.
  const list = await open("projects.list");
  await expect(list.getByText("Works with every key.")).toBeVisible();
  await expect(list.getByText("It takes no values.")).toBeVisible();
  const sendList = list.getByRole("button", { name: "Send" });
  await expect(sendList).toHaveAttribute("aria-disabled", "true");
  await expect(sendList).toHaveAttribute("title", "Paste a key first.");

  // A key pasted with a space after it still works, and a reading request goes at once.
  await keyField.fill(`${readKey} `);
  const [asked] = await Promise.all([page.waitForRequest((request) => request.url().endsWith("/api/v1/projects.list")), sendList.click()]);
  // As a program would: the key, and nothing of the session.
  const headers = await asked.allHeaders();
  expect([headers.authorization, headers.cookie]).toEqual([`Bearer ${readKey}`, undefined]);
  await expect(list.getByText(/^200 · \d+ ms$/)).toBeVisible();
  await expect(list.locator("pre.api-answer")).toContainText('"result"');

  // A changing request asks first, and a key for reading is refused by the server itself.
  const create = await open("projects.create");
  await expect(create.getByRole("region", { name: "Values" }).getByRole("cell", { name: "name", exact: true })).toBeVisible();
  await expect(create.getByLabel("Request")).toHaveValue(/"name": ""/);
  await create.getByLabel("Request").fill('{"params":{"name":"Garden"}}');
  await create.getByRole("button", { name: "Send" }).click();
  const ask = page.getByRole("dialog", { name: "Send projects.create for real?" });
  await ask.getByRole("button", { name: "Cancel" }).click();
  await expect(create.locator("pre.api-answer")).toHaveCount(0);
  await create.getByRole("button", { name: "Send" }).click();
  await ask.getByRole("button", { name: "Send it" }).click();
  await expect(create.getByText(/^403 · \d+ ms$/)).toBeVisible();
  await expect(create.locator("pre.api-answer")).toContainText("refused");

  // What was written and what came back are still there after looking elsewhere.
  await filter.fill("jobs.");
  await expect(create).toBeHidden();
  await filter.fill("projects.create");
  await expect(create.getByLabel("Request")).toHaveValue('{"params":{"name":"Garden"}}');
  await expect(create.locator("pre.api-answer")).toContainText("refused");

  // A request that is not JSON is not sent.
  await create.getByLabel("Request").fill("{");
  await expect(create.getByText("The request is not JSON.")).toBeVisible();
  await expect(create.getByRole("button", { name: "Send" })).toHaveAttribute("aria-disabled", "true");

  // The key is kept nowhere.
  await reference.getByRole("button", { name: "Forget the key" }).click();
  await expect(keyField).toHaveValue("");
  expect(await page.evaluate<string>("JSON.stringify([{ ...localStorage }, { ...sessionStorage }, location.href, document.cookie])")).not.toContain(readKey);
  await expect(page.locator("body")).not.toContainText(readKey);

  // With a key that may change things, it is done.
  await keyField.fill(changeKey);
  await create.getByLabel("Request").fill('{"params":{"name":"Garden"}}');
  await create.getByRole("button", { name: "Send" }).click();
  await ask.getByRole("button", { name: "Send it" }).click();
  await expect(create.getByText(/^200 · \d+ ms$/)).toBeVisible();
  const again = await open("projects.list");
  await again.getByRole("button", { name: "Send" }).click();
  await expect(again.locator("pre.api-answer")).toContainText("Garden");

  // The line for the terminal names the key and does not hold it.
  await expect(again.getByRole("button", { name: "Copy as curl" })).toBeVisible();
  await expect(page.locator("body")).not.toContainText(changeKey);

  // Files are described, not sent.
  const upload = await open("files.upload");
  await expect(upload.locator("summary")).toContainText("Not sent from here");
  await expect(upload.getByText("In the address: conversation, name")).toBeVisible();
  await expect(upload.getByRole("button", { name: "Send" })).toHaveCount(0);

  // Leaving the section forgets the key.
  await page.goto(`http://localhost:${server.port}/#/settings/general`);
  await page.goto(`http://localhost:${server.port}/#/settings/api`);
  await expect(page.getByRole("region", { name: "API reference" }).getByLabel("Key to try with")).toHaveValue("");
});

test("a description that cannot be read says so and can be tried again", async ({ admin: page, server }) => {
  let broken = true;
  await page.route("**/api/v1/openapi.json", (route) => (broken ? route.fulfill({ status: 503, body: "down" }) : route.continue()));
  await page.goto(`http://localhost:${server.port}/#/settings/api`);
  const reference = page.getByRole("region", { name: "API reference" });
  await expect(reference.getByText("The API description could not be read.")).toBeVisible();
  broken = false;
  await reference.getByRole("button", { name: "Try again" }).click();
  await expect(reference.locator("details.api-group").first()).toBeVisible();
});

test("the reference fits a narrow window", async ({ admin: page, server }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto(`http://localhost:${server.port}/#/settings/api`);
  const reference = page.getByRole("region", { name: "API reference" });
  await reference.getByLabel("Filter methods").fill("conversations.send");
  await reference.locator("li:not([hidden]) > details.api-method > summary").first().click();
  await expect(reference.getByLabel("Request")).toBeVisible();
  expect(await page.evaluate<boolean>("document.scrollingElement.scrollWidth <= document.scrollingElement.clientWidth")).toBe(true);
});
