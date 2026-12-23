import type { Page, TestInfo } from "@playwright/test";
import { writeServerSettings } from "../../packages/core/src/storage/settings.ts";
import { FakeGitHost } from "../fixtures/git-host.ts";
import { expect, password, test as base } from "./helpers.ts";

const token = "kingfisher-one", second = "kingfisher-two";
const test = base.extend<{ host: FakeGitHost }>({
  host: async ({ server }, use) => {
    const host = await new FakeGitHost("github").listen();
    Object.assign(host, { tokens: [token], account: { login: "ada-at-host", scopes: "repo, workflow" } });
    const { services } = server.core;
    writeServerSettings(services.db, { allowedPrivate: [...services.settings().allowedPrivate, "127.0.0.1"] });
    await services.network.apply();
    await use(host);
    host.close();
  },
});
const part = (page: Page) => page.getByRole("region", { name: "Git hosts", exact: true });
/** The token field is a password field too, so the right one is named. */
const confirmPassword = async (page: Page) => { await page.getByRole("dialog", { name: "Enter your password" }).getByLabel("Password").fill(password); await page.keyboard.press("Enter"); };
const dialog = (page: Page) => page.getByRole("dialog", { name: "Add a git host" });

/** At both widths and in both colours. Nothing may stick out at the side. */
async function pictures(page: Page, info: TestInfo, name: string): Promise<void> {
  for (const width of [390, 1280]) for (const colorScheme of ["light", "dark"] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme });
    // The side menu slides away when the window becomes narrow.
    if (name === "list" && width === 390) await expect(page.getByRole("button", { name: "Close the menu" })).toBeHidden();
    expect(await page.evaluate("document.documentElement.scrollWidth <= innerWidth")).toBe(true);
    await page.screenshot({ path: info.outputPath(`${name}-${width}-${colorScheme}.png`), animations: "disabled" });
  }
}

test("a git host is saved with a token that never comes back, tested, changed and removed", async ({ admin: page, server, host }, info) => {
  await page.goto(`http://localhost:${server.port}/#/settings/git-hosts`);
  await expect(part(page).getByText("No git host is saved yet.")).toBeVisible();
  await part(page).getByRole("button", { name: "Add a git host" }).click();
  await dialog(page).getByLabel("Address of the host").fill(host.address);
  await expect(dialog(page).getByText("This address has no https")).toBeVisible();
  await dialog(page).getByText("What the token needs").click();
  await expect(dialog(page).getByText("GitHub, fine-grained")).toBeVisible();
  await dialog(page).getByLabel("Access token").fill("wrong-one");
  await pictures(page, info, "dialog");
  await dialog(page).getByRole("button", { name: "Save" }).click();
  await confirmPassword(page);
  // Said in the dialog, where it can be put right.
  await expect(dialog(page).getByRole("alert")).toHaveText("The git host refused the token. It may have ended. Enter a new one.");
  await dialog(page).getByLabel("Access token").fill(token);
  await dialog(page).getByRole("button", { name: "Save" }).click();
  await confirmPassword(page);

  const row = part(page).getByRole("listitem");
  await expect(row).toContainText("Signed in as ada-at-host");
  await expect(row).toContainText("May: repo, workflow");
  await expect(row.getByText("GitHub", { exact: true })).toBeVisible();

  host.tokens = [second];
  await row.getByRole("button", { name: `Test ${host.address}` }).click();
  await expect(row).toContainText("The git host refused the token.");
  await pictures(page, info, "list");

  await row.getByRole("button", { name: `Change ${host.address}` }).click();
  const change = page.getByRole("dialog", { name: "Change a git host" });
  await expect(change.getByLabel("Access token")).toHaveValue("");
  await expect(change.getByText("Leave empty to keep the saved token.")).toBeVisible();
  await change.getByLabel("Address of the host").fill("https://git.example");
  await expect(change.getByText("Enter the token for the new address.")).toBeVisible();
  await change.getByLabel("Address of the host").fill(host.address);
  await change.getByLabel("Access token").fill(second);
  await change.getByRole("button", { name: "Save" }).click();
  await confirmPassword(page);
  await expect(change).toHaveCount(0);
  await expect(row).not.toContainText("refused");
  await page.reload();
  await expect(row).toContainText("ada-at-host");
  expect(await page.content()).not.toContain("kingfisher");

  await row.getByRole("button", { name: `Remove ${host.address}` }).click();
  await page.getByRole("dialog", { name: `Remove ${host.address}?` }).getByRole("button", { name: "Remove" }).click();
  await confirmPassword(page);
  await expect(part(page).getByText("No git host is saved yet.")).toBeVisible();
  await expect(part(page).getByRole("button", { name: "Add a git host" })).toBeFocused();
});
