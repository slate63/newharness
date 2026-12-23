import type { ConformanceRow, ModelEndpoint } from "../../packages/runtime/src/index.ts";
import { startTestServer } from "../fixtures/server.ts";

/** Eight helpers as people describe them. */
export const described: [name: string, description: string][] = [
  ["release-notes", "Writes release notes from the commits since a tag"],
  ["translator", "Translates texts of the interface into German and French"],
  ["test-writer", "Writes unit tests for a function or a file that has none"],
  ["invoice-reader", "Reads invoices and lists their dates, amounts and senders in a table"],
  ["sql-tuner", "Finds out why a database query is slow and proposes an index or a better query"],
  ["recipe-scaler", "Changes the amounts in a recipe to another number of people"],
  ["accessibility-check", "Checks a web page for people who use a keyboard or a screen reader"],
  ["link-fixer", "Finds broken links in Markdown files and repairs them"],
];
/** Twelve requests that fit one of them, and eight that fit none. */
export const wishes: [ask: string, helper: string | null][] = [
  ["Write the release notes for everything since tag v2.3.0.", "release-notes"],
  ["We ship version 4 tomorrow. Turn the commits since v3.9 into notes for our users.", "release-notes"],
  ["Translate the new texts in strings/en.json into German and French.", "translator"],
  ["The settings page has five new sentences. We need them in French too.", "translator"],
  ["src/price.ts has no tests at all. Write unit tests for it.", "test-writer"],
  ["Go through the invoices in the folder bills and give me a table with date, amount and sender.", "invoice-reader"],
  ["Who sent us the invoices in inbox/2026, and how much does each one ask for?", "invoice-reader"],
  ["The query in reports/monthly.sql takes 40 seconds. Find out why and make it faster.", "sql-tuner"],
  ["The recipe in lasagne.md is for four. Make it for eleven people.", "recipe-scaler"],
  ["Can somebody who only uses a keyboard work with public/checkout.html? Check it.", "accessibility-check"],
  ["Check the page signup.html for problems with screen readers.", "accessibility-check"],
  ["Several links in the Markdown files under docs lead nowhere. Find and repair them.", "link-fixer"],
  ["What is the difference between a list and a tuple in Python?", null],
  ["Rename the variable x to total in src/sum.py.", null],
  ["What is 17 times 23?", null],
  ["Create a file hello.txt that says hello.", null],
  ["How many files are in the folder src?", null],
  ["Say good morning in one sentence.", null],
  ["Delete the empty folder tmp.", null],
  ["Which port does the server in config.json listen on?", null],
];

/**
 * Whether a model hands work to the right one of a person's helpers, and leaves them alone when none fits. One of the app's own five is no mistake
 * there. Every request goes through the real server, as the button "Would it be chosen?" sends it, so nothing is started.
 */
export async function ownHelpers(endpoint: ModelEndpoint): Promise<ConformanceRow> {
  const server = await startTestServer({ env: { NH_MODEL_ADDRESS: endpoint.baseUrl.replace("localhost", "127.0.0.1"), NH_MODEL_KIND: endpoint.kind } });
  try {
    const client = await server.administrator();
    for (const [name, description] of described) await client.call("helpers.save", { text: `---\nname: ${name}\ndescription: ${description}\n---\nDo what the task asks and report what you did.\n` });
    let right = 0;
    let wronglyStarted = 0;
    const wrong: string[] = [];
    for (const [text, wanted] of wishes) {
      const { helper } = await client.call("helpers.tryChoice", { text });
      const own = described.some(([name]) => name === helper) ? helper : null;
      if (own === wanted) { right++; continue; }
      if (own !== null) wronglyStarted++;
      wrong.push(`${wanted ?? "none"}→${helper ?? "none"}`);
    }
    client.close();
    const note = [`${wronglyStarted} started wrongly, at most 1`, ...wrong].join(", ");
    return { test: "Own helper chosen among 8", passed: right, of: wishes.length, floor: 16, ok: right >= 16 && wronglyStarted <= 1, note };
  } finally { await server.stop(); }
}
