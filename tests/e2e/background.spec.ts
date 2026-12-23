import { madeUpBackground } from "../fixtures/background.ts";
import { TestClient } from "../fixtures/client.ts";
import { expect, password, send, test } from "./helpers.ts";
import { fits } from "./making.ts";

test("the output of a background command can be opened, while it runs and once it has ended", async ({ admin: page, server }) => {
  const commands = madeUpBackground(server);
  const ada = new TestClient(server.port);
  await ada.signIn("signin", { username: "ada", password });
  await ada.connect();
  const { id: workspaceId } = await ada.call("workspaces.create", { name: "Garden", kind: "scratch" });
  const { id } = await ada.confirmed("conversations.create", { kind: "agent", workspaceId, mode: "auto-run" });
  const serve = "python3 -m http.server 8000 --directory build/site --bind 127.0.0.1";
  const begin = (command: string) => ({ name: "run", args: { command, background: true } });
  server.model.script = (request) => (request.messages.at(-1)?.role === "tool" ? { text: "Both have started." } : { calls: [begin(serve), begin("make test")] });
  await page.goto(`http://localhost:${server.port}/#/c/${id}`);
  await send(page, "Start them");
  await expect(page.getByRole("article").getByText("Both have started.")).toBeVisible();
  const strip = page.locator(".work-strip");
  await strip.getByText("2 commands running").click();

  await strip.getByRole("button", { name: `Output of ${serve}`, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Output of a background command" });
  await expect(dialog).toContainText("It has printed nothing yet.");
  // What a command prints is only ever text.
  commands.print(serve, `${Array.from({ length: 80 }, (_, line) => `GET /page-${line} 200`).join("\n")}\n<img src=x onerror=alert(1)>`);
  await dialog.getByRole("button", { name: "Refresh", exact: true }).click();
  const output = dialog.getByRole("region", { name: "Output", exact: true });
  await expect(output).toContainText("GET /page-79 200\n<img src=x onerror=alert(1)>");
  expect(await output.evaluate((element) => element.scrollTop + element.clientHeight >= element.scrollHeight - 2)).toBe(true);
  const pictures = async (name: string) => {
    for (const width of [1280, 390]) for (const colorScheme of ["light", "dark"] as const) {
      await page.setViewportSize({ width, height: 800 });
      await page.emulateMedia({ colorScheme });
      await fits(page);
      if (process.env.NH_SCREENSHOTS) await page.screenshot({ path: `test-results/background/${name}-${width}-${colorScheme}.png`, animations: "disabled" });
    }
  };
  await pictures("output");
  // The end of the command brings the rest of what it printed.
  commands.end(serve, 1, 180, "Address already in use\n");
  await expect(output).toHaveText("Address already in use\n");
  await expect(dialog.getByRole("button", { name: "Refresh", exact: true })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Close", exact: true }).click();

  await expect(strip).toContainText("1 command running");
  await expect(strip.getByRole("listitem").filter({ hasText: serve })).toContainText("Ended, exit code 1");
  await pictures("strip");
  await strip.getByRole("button", { name: "Stop make test", exact: true }).click();
  await expect(strip).toContainText("1 command ended");
  await expect(strip.getByRole("listitem")).toHaveCount(1);

  server.model.script = () => ({ text: "The port is taken." });
  await send(page, "And now?");
  await expect(page.getByRole("article").getByText("The port is taken.")).toBeVisible();
  await page.getByText("News of background command bg1").click();
  await expect(page.getByText("Background command bg1 ended with exit code 1 after 3 minutes.")).toBeVisible();
  await page.getByText("News of background command bg2").click();
  await expect(page.getByText("The user stopped background command bg2.")).toBeVisible();
  await pictures("news");
  ada.close();
});
