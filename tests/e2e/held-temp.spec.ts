import { FakeHolder, folderOf } from "../fixtures/holder-temp.ts";
import { box, expect, send, test } from "./helpers.ts";

// Temporary: shows once how a folder on a computer looks in the page. It goes away again before the change is finished.
test("a folder on a computer is chosen, worked in, and says when the computer is away", async ({ admin: page, server, script }) => {
  const user = server.core.services.accounts.users()[0]!;
  const mac = new FakeHolder(server, user.id, "device-of-ada");
  mac.files.set("/workspace/a.txt", "one\n");
  mac.folders = [folderOf("folder-1")];
  await mac.connect();
  await page.goto(`http://localhost:${server.port}/#/workspaces`);
  await expect(page.getByRole("heading", { name: /Papers/ })).toBeVisible();
  await expect(page.getByText("Connected", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: /Papers/ }).first().click();
  await expect(page.getByText("Files are changed on MacBook itself. It decides what is allowed, and asks there.").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Rename" })).toHaveCount(0);
  await page.goto(`http://localhost:${server.port}/#/agent`);
  await page.getByRole("button", { name: /Location/ }).click();
  await page.getByRole("menuitemradio", { name: /Papers/ }).or(page.getByRole("menuitem", { name: /Papers/ })).first().click();
  await expect(page.getByText("Files are changed on MacBook itself.").first()).toBeVisible();
  script((_request, index) => (index === 0 ? { calls: [{ name: "write", args: { path: "b.txt", content: "two" } }] } : { text: "Written there." }));
  await send(page, "write it");
  await expect(page.getByRole("article").getByText("Written there.")).toBeVisible();
  expect(mac.files.get("/workspace/b.txt")).toBe("two");
  await mac.leave();
  await send(page, "go on");
  await expect(page.getByText("MacBook is not connected. Open the app there, then send it again.").first()).toBeVisible();
  await expect(box(page)).toHaveValue("go on");
  await page.goto(`http://localhost:${server.port}/#/workspaces`);
  await expect(page.getByText("Not connected", { exact: true })).toBeVisible();
});
