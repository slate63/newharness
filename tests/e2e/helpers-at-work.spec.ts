import type { FakeReply, FakeRequest } from "../fixtures/fake-model.ts";
import { box, expect, send, test } from "./helpers.ts";

const tasks = [
  { id: "find-pages", helper: "scout", task: "Find every page that shows the opening hours, and say how each one writes them." },
  { id: "header", helper: "builder", task: "Put the opening hours in the header.", needs: ["find-pages"], files: ["site/header.html"], check: "The header shows the hours." },
  { id: "footer", helper: "builder", task: "Put the opening hours in the footer.", needs: ["find-pages"], files: ["site/footer.html"] },
  { id: "review", helper: "reviewer", task: "Check that the header and the footer say the same.", needs: ["header", "footer"] },
];
const reports: Record<string, string> = {
  "find-pages": "Two places show the hours:\n\n- `site/header.html`, as **9 to 5**\n- `site/footer.html`, as **09:00-17:00**\n\n" + "More about it. ".repeat(1500),
  header: "I wrote `site/header.html`. It says 9 to 5.", footer: "I wrote `site/footer.html`. It says 9 to 5.",
};
/** Known by the text of the first message; the reviewer's model breaks. */
const siteScript = (request: FakeRequest): FakeReply => {
  const opening = JSON.stringify(request.messages.find((message) => message.role === "user")?.content);
  const turn = request.messages.filter((message) => message.role === "assistant").length;
  const task = tasks.find((entry) => opening.includes(entry.task));
  if (!task) return turn === 0 ? { text: "I will split this up.", calls: [{ name: "delegate", args: { tasks } }] } : { text: "The hours are in both places. The review did not work, so look at it once more." };
  if (task.id === "review") return { error: { status: 400, message: "the model stopped working" } };
  if (task.files && turn === 0) return { calls: [{ name: "write", args: { path: task.files[0], content: "<p>Open 9 to 5</p>\n" } }] };
  return { text: reports[task.id] as string };
};

test("several helpers: each is shown as it works, says when it asks, and reports", async ({ admin: page, server, script }) => {
  await page.goto(`http://localhost:${server.port}/#/agent`);
  await expect(box(page)).toBeVisible();
  script(siteScript);
  await send(page, "Show the opening hours everywhere");
  const cards = page.getByRole("region", { name: "Waiting for you" });
  await expect(cards.getByText("For the helper header (Builder)")).toBeVisible();
  await expect(cards.getByText("For the helper footer (Builder)")).toBeVisible();
  const helpers = page.getByRole("article").getByRole("list").filter({ hasText: "find-pages" }).first();
  await expect(helpers.getByRole("listitem").filter({ hasText: "header.html" })).toContainText("Waiting for you");
  // Someone who opens the conversation only now sees the same.
  await page.reload();
  await expect(helpers.getByText("Not started yet")).toBeVisible();
  await expect(helpers.getByText("Done", { exact: true })).toBeVisible();
  // What a helper was asked can be read before anything is allowed.
  const header = helpers.getByRole("listitem").filter({ hasText: "May change site/header.html" });
  await header.getByText("What it was asked").click();
  await expect(header.getByText("Put the opening hours in the header.")).toBeVisible();
  await expect(header.getByText("Done when: The header shows the hours.")).toBeVisible();
  await expect(page.getByText("Hand off work")).toBeVisible();

  // By name alone, as a screen reader has it, each request can be told from the other.
  await expect(cards.getByRole("group", { name: "For the helper header (Builder)" })).toHaveCount(1);
  await cards.getByRole("button", { name: /^allow.*For the helper footer \(Builder\)$/i }).first().click();
  await expect(cards.getByText("For the helper footer (Builder)")).toHaveCount(0);
  await cards.getByRole("button", { name: /^allow/i }).first().click();
  await expect(page.getByRole("article").getByText("The review did not work")).toBeVisible();
  await page.getByText("3 of 4 done").click();
  await expect(helpers.getByText("It says 9 to 5.").first()).toBeVisible();
  await expect(helpers.getByText("the model stopped working")).toBeVisible();
  await expect(helpers.getByText("too long to show in full")).toHaveCount(1);
});
