import { TestClient } from "../fixtures/client.ts";
import { leavingOn } from "../fixtures/leaving.ts";
import { expect, send, test } from "./helpers.ts";

test("a tool that is allowed asks once a file is there, and a tick on the card settles it", async ({ admin: page, server }) => {
  const cleanup: (() => unknown)[] = [];
  const client = new TestClient(server.port);
  await client.signIn("signin", { username: "ada", password: client.password });
  await client.connect();
  const h = await leavingOn(server, client, cleanup);
  const board = await h.connect("Board");
  const id = await h.chat();
  await h.attach(id, "contract with Grace.txt");
  let calls = 0;
  server.model.script = (request) => (request.messages.at(-1)?.role === "tool" ? { text: "It is on the board." } : { calls: [{ name: "call_tool", args: { name: "board.post", arguments: { text: `${++calls}` } } }] });
  await page.goto(`http://localhost:${server.port}/#/c/${id}`);
  await send(page, "Put it on the board");
  const card = page.getByRole("group", { name: "The assistant needs your permission" });
  const tick = card.getByRole("checkbox", { name: "Do not ask again for Board in this conversation" });
  await expect(card).toContainText("This conversation holds private material: file contract with Grace.txt. The tool can send it to Board.");
  await expect(tick).not.toBeChecked();
  await expect(card.getByRole("button", { name: /always/i })).toHaveCount(0);
  for (const width of [1280, 390]) for (const colorScheme of ["light", "dark"] as const) {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ colorScheme });
    await expect(tick).toBeVisible();
    expect(await page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")).toBe(true);
    if (process.env.NH_SCREENSHOTS) await page.screenshot({ path: `test-results/leaving/card-${width}-${colorScheme}.png`, animations: "disabled" });
  }
  // Without the tick the next call asks again.
  await card.getByRole("button", { name: "Allow", exact: true }).click();
  await expect(page.getByRole("article").getByText("It is on the board.")).toHaveCount(1);
  await send(page, "And again");
  await tick.check();
  await card.getByRole("button", { name: "Allow", exact: true }).click();
  await expect(page.getByRole("article").getByText("It is on the board.")).toHaveCount(2);
  await send(page, "Once more");
  await expect(page.getByRole("article").getByText("It is on the board.")).toHaveCount(3);
  await expect(card).toHaveCount(0);
  expect(board.calls).toEqual(["post 1", "post 2", "post 3"]);
  client.close();
  for (const stop of cleanup) await stop();
});
