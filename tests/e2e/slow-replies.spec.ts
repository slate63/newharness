import { expect, send, test } from "./helpers.ts";

/** Replies that repeat text which was written to keep a browser busy. */
const replies = {
  quotes: ">".repeat(20_000),
  "formulas in formulas": `$$${"x_{".repeat(1500)}x${"}".repeat(1500)}$$`,
  "opened formulas": "\\[\n".repeat(30_000),
  "a wide table": `${"|a".repeat(5000)}\n${"|-".repeat(5000)}\n${"|a\n".repeat(5000)}`,
};
for (const [name, text] of Object.entries(replies)) {
  test(`a reply with ${name} is shown, and the page goes on answering`, async ({ admin: page, script }) => {
    script((_request, index) => ({ text: index === 0 ? `Before.\n\n${text}\n\nThe end.` : "The next reply." }));
    await send(page, "repeat it");
    await expect(page.getByRole("article").getByText("Before.")).toBeVisible();
    await expect(page.getByRole("article").getByText("The end.")).toBeAttached();
    await send(page, "go on");
    await expect(page.getByRole("article").getByText("The next reply.")).toBeVisible();
  });
}

test("a growing reply that is slow to draw arrives whole", async ({ admin: page, script }) => {
  script(() => ({ text: `${"*a **b `c ".repeat(1500)}\n\n${"Word. ".repeat(200)}The end.`, delayMs: 1 }));
  await send(page, "write");
  await expect(page.getByRole("article").getByText("The end.")).toBeVisible({ timeout: 30_000 });
});
