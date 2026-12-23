import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addressOf } from "../../packages/core/src/address/address.ts";
import { writeAddress } from "../../packages/core/src/address/store.ts";
import { SERVER_OWNER } from "../../packages/core/src/storage/secrets.ts";
import { box, expect, password, send, test } from "./helpers.ts";

test("a browser that is signed in without encryption stays so, and signs in once more at the safe address", async ({ admin, server, playwright, browserName }) => {
  test.skip(browserName !== "chromium", "Only Chromium can be told where a name leads.");
  const { services } = server.core;
  const folder = mkdtempSync(join(tmpdir(), "nh-safe-"));
  const [key, certificate] = [join(folder, "key"), join(folder, "pem")];
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=ada", "-addext", "subjectAltName=DNS:ada.duckdns.org", "-keyout", key, "-out", certificate], { stdio: "ignore" });
  services.secrets.set(SERVER_OWNER, "address-key", readFileSync(key, "utf8"));
  const url = `https://ada.duckdns.org:${server.port}`;
  writeAddress(services.db, { current: { url, way: "name", certificate: readFileSync(certificate, "utf8") } });
  await addressOf(services).apply();
  rmSync(folder, { recursive: true, force: true });
  await admin.reload();
  await expect(box(admin)).toBeVisible();

  const browser = await playwright.chromium.launch({ args: ["--host-resolver-rules=MAP ada.duckdns.org 127.0.0.1"] });
  try {
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    const page = await context.newPage();
    for (const [address, name, path] of [[`http://ada.duckdns.org:${server.port}`, "nh_session", "/api"], [url, "__Host-nh_session", "/"]] as const) {
      await page.goto(`${address}/`);
      await page.getByLabel(/^username/i).fill("ada");
      await page.locator("input[type=password]").first().fill(password);
      await page.keyboard.press("Enter");
      await expect(box(page)).toBeVisible();
      expect((await context.cookies(`${address}/api/`)).find((cookie) => cookie.name === name)).toMatchObject({ domain: "ada.duckdns.org", path, httpOnly: true, sameSite: "Strict", secure: address === url });
    }
    // Live updates come over the encrypted connection.
    await send(page, "Hello");
    await expect(page.getByRole("article").getByText("Hello from the model.")).toBeVisible();
    await page.reload();
    await expect(page.getByRole("article").getByText("Hello from the model.")).toBeVisible();
    await page.goto(`http://ada.duckdns.org:${server.port}/`);
    await expect(box(page)).toBeVisible();
  } finally { await browser.close(); }
});
