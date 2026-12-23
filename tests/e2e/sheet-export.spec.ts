import { readFile } from "node:fs/promises";
import { TestClient } from "../fixtures/client.ts";
import { expect, test } from "./helpers.ts";

test("a sheet is saved as an Excel file or as CSV", async ({ admin: page, server }) => {
  const ada = new TestClient(server.port);
  await ada.signIn("signin", { username: "ada", password: ada.password });
  await ada.connect();
  const { id: conversationId } = await ada.call("conversations.create", { kind: "chat" });
  await ada.call("panel.create", { conversationId, type: "sheet", title: "Trip", content: "Item,Paid [number]\nHotel,3\nAll,=SUM(B2:B2)" });
  ada.close();
  await page.goto(`http://localhost:${server.port}/#/c/${conversationId}`);
  await page.getByRole("button", { name: "Side panel: 1 item", expanded: false }).click();

  const button = page.getByRole("button", { name: "Download", exact: true });
  for (const [name, file, start] of [["Excel", "Trip.xlsx", "PK"], ["CSV", "Trip.csv", "\uFEFFItem,Paid\r\nHotel,3\r\nAll,3"]] as const) {
    await button.click();
    const entry = page.getByRole("menuitem", { name, exact: true });
    for (const width of [1280, 390]) for (const colorScheme of ["light", "dark"] as const) {
      await page.setViewportSize({ width, height: 800 });
      await page.emulateMedia({ colorScheme });
      await expect(entry).toBeInViewport({ ratio: 1 });
      if (process.env.NH_SCREENSHOTS) await page.screenshot({ path: `test-results/sheet-export/${name}-${width}-${colorScheme}.png`, animations: "disabled" });
    }
    const download = page.waitForEvent("download");
    await entry.click();
    const saved = await download;
    expect(saved.suggestedFilename()).toBe(file);
    expect((await readFile(await saved.path())).toString().startsWith(start)).toBe(true);
  }
  await expect(page.getByText("The file holds the results of the formulas, not the formulas.", { exact: true })).toBeVisible();
  if (process.env.NH_SCREENSHOTS) await page.screenshot({ path: "test-results/sheet-export/done.png", animations: "disabled" });
});
