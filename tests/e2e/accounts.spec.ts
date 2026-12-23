import type { Page } from "@playwright/test";
import { writeServerSettings } from "../../packages/core/src/storage/settings.ts";
import { startMailServer } from "../fixtures/mail-server.ts";
import { makeCertificate } from "../fixtures/sealed.ts";
import { stepsOf } from "../fixtures/leaving.ts";
import { confirmPassword, expect, send, test } from "./helpers.ts";
import { fits } from "./making.ts";

/** The dialog underneath has a password field too, so the one that asks has to be there first. */
const confirm = async (page: Page) => { await expect(page.getByRole("heading", { name: "Enter your password" })).toBeVisible(); await confirmPassword(page); };
/** Four pictures of the page as it is now. Nothing may stick out at the side. */
async function shots(page: Page, name: string): Promise<void> {
  const before = page.viewportSize();
  for (const width of [1280, 390]) for (const colorScheme of ["light", "dark"] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme });
    // On a narrow window the menu slides away first.
    await page.waitForTimeout(400);
    await fits(page);
    await page.screenshot({ path: `test-results/${name}-${width}-${colorScheme}.png`, animations: "disabled" });
  }
  if (before) await page.setViewportSize(before);
}

test("an account is agreed to with its servers, gets another password, and has no Edit", async ({ admin: page, server }) => {
  const { connectors, accounts } = server.core.services;
  const userId = accounts.users()[0]?.id as string;
  const dav = { url: "https://dav.example.com/" };
  const { id } = await connectors.save(userId, { name: "Mail at home", scope: "personal", serviceId: "test", transport: { type: "account", provider: "test", user: "ada@example.com", mail: { imap: "imap.example.com:993", smtp: "smtp.example.com:587", smtpSecurity: "starttls", from: "ada@example.com" }, calendar: dav, contacts: dav, files: null, certificate: null } });
  await page.goto(`http://localhost:${server.port}/#/mcp/${id}`);
  const dialog = page.locator("dialog[open]");
  await page.getByRole("button", { name: "Enter the password again" }).click();
  await expect(dialog.getByRole("heading", { name: "Password for Mail at home" })).toBeVisible();
  await shots(page, "account-password");
  await dialog.getByLabel("Password", { exact: true }).fill("first");
  await dialog.getByRole("button", { name: "Save the password" }).click();
  await confirm(page);
  await expect(dialog).toHaveCount(0);

  await connectors.enable(userId, id, true);
  await page.getByRole("button", { name: "Review and agree" }).click();
  await expect(dialog.getByText("smtp.example.com:587")).toBeVisible();
  await expect(dialog.getByText("The password goes to these servers and nowhere else.")).toBeVisible();
  await shots(page, "account-consent");
  await dialog.getByRole("button", { name: "Agree" }).click();
  await confirm(page);
  await expect(dialog).toHaveCount(0);

  await expect(page.getByText("Ready", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Use this account", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Edit", exact: true })).toHaveCount(0);
  await shots(page, "account-page");

  await page.getByRole("button", { name: "Enter the password again" }).click();
  // The field is there at once, and empty.
  await expect(dialog.getByLabel("Password", { exact: true })).toHaveValue("");
  await dialog.getByLabel("Password", { exact: true }).fill("second");
  await dialog.getByRole("button", { name: "Save the password" }).click();
  await confirm(page);
  await expect(dialog).toHaveCount(0);
  expect(connectors.account(userId, id).password).toBe("second");
});

test("a mail is shown whole before it goes out, and goes out once", async ({ admin: page, server, script }) => {
  const certificate = makeCertificate("DNS:mail.test,IP:127.0.0.1");
  const mail = await startMailServer({ certificate, security: "tls" });
  try {
    const { connectors, accounts } = server.core.services;
    const userId = accounts.users()[0]?.id as string;
    const hosts = [`127.0.0.1:${mail.imap}`, `127.0.0.1:${mail.smtp}`] as const;
    const { id } = await connectors.save(userId, { name: "Mail", scope: "personal", serviceId: "test", values: { password: "secret" }, transport: { type: "account", provider: "test", user: "ada", mail: { imap: hosts[0], smtp: hosts[1], smtpSecurity: "tls", from: "ada@example.com" }, calendar: null, contacts: null, files: null, certificate: certificate.fingerprint } });
    writeServerSettings(server.core.services.db, { allowedPrivate: [...server.core.services.settings().allowedPrivate, ...hosts] });
    await connectors.enable(userId, id, true);
    await connectors.consent(userId, id, connectors.describe(userId, id).consent as string);
    await expect.poll(() => connectors.describe(userId, id).state).toBe("ready");
    connectors.setTool(userId, id, "draft_mail", "allow");
    const words = `Hello Grace,\n\nFriday works. ${"I will bring the plan and we can go through each part of it. ".repeat(8)}\n\nAda`;
    script((request) => {
      const call = (name: string, args: object) => ({ calls: [{ name: "call_tool", args: { name: `mail.${name}`, arguments: args } }] });
      if (stepsOf(request) === 0) return call("draft_mail", { to: ["Grace Hopper <grace@example.com>"], cc: ["bob@example.org"], subject: "Friday", text: words });
      if (stepsOf(request) === 1) return call("send_mail", { draft: /^id: (\S+)$/m.exec(String(request.messages.at(-1)?.content))?.[1] });
      return { text: "I sent it." };
    });
    await page.goto(`http://localhost:${server.port}/#/`);
    await send(page, "Tell Grace that Friday works");
    const card = page.getByRole("group").filter({ hasText: "Send this mail from ada@example.com?" });
    await expect(card).toContainText("To: grace@example.com (Grace Hopper)");
    await expect(card).toContainText("Friday works.");
    await expect(card.getByRole("checkbox")).toHaveCount(0);
    await shots(page, "send-mail");
    expect(mail.sent).toEqual([]);
    await card.getByRole("button", { name: /^Allow/ }).click();
    await expect(page.getByRole("article").getByText("I sent it.")).toBeVisible();
    expect(mail.sent.map(({ to }) => to)).toEqual([["grace@example.com", "bob@example.org"]]);
  } finally { await mail.close(); }
});
