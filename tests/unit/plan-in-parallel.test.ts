import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { SkillLibrary } from "../../packages/core/src/skills/library.ts";
import type { TestClient } from "../fixtures/client.ts";
import type { FakeRequest } from "../fixtures/fake-model.ts";
import { startTestServer, type TestServer } from "../fixtures/server.ts";

const name = "plan-in-parallel";
const folder = join(import.meta.dirname, "../../skills", name);
const file = (path: string) => readFileSync(join(folder, path), "utf8");

/** The agreed list form of `delegate`. Strict, so that an example cannot name a field the tool does not have. */
const Task = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/), helper: z.enum(["scout", "builder", "checker", "reviewer", "joiner"]), task: z.string().min(1),
  needs: z.array(z.string()).optional(), files: z.array(z.string()).optional(), check: z.string().optional(),
});
const Plan = z.strictObject({ tasks: z.array(Task).min(1).max(12) });
type Plan = z.infer<typeof Plan>;
const examples = (path: string): Plan[] => [...file(path).matchAll(/```json\n([\s\S]*?)```/g)].map((match) => Plan.parse(JSON.parse(match[1] as string)));

let server: TestServer;
let client: TestClient;
beforeAll(async () => { server = await startTestServer(); client = await server.administrator(); });
afterAll(async () => { client.close(); await server.stop(); });

const spaceOf = () => server.core.services.spaces.get(server.core.services.accounts.users()[0]?.id as string);
const agent = async (mode: "plan" | "auto-run") => {
  const workspace = await server.core.services.workspaceManager.createScratch(spaceOf(), "Parallel");
  // Auto-run asks for the password again.
  return client.confirmed("conversations.create", { kind: "agent", workspaceId: workspace.id, mode });
};
const results = (request: FakeRequest) => request.messages.filter((message) => message.role === "tool").map((message) => String(message.content));

describe("the skill for planning in parallel", () => {
  it("is read without warnings, ships switched on, and is short", () => {
    const space = spaceOf();
    const skill = new SkillLibrary(space.db, space.folder, join(folder, "..")).find(null, name);
    expect(skill).toMatchObject({ source: "bundled", enabled: true, modelMayActivate: true, userMayActivate: true, missingTools: [] });
    expect(skill?.parsed.warnings).toEqual([]);
    expect(skill?.tokens).toBeLessThan(600);
    // The list of skills shows the model 200 characters; what comes after them would be lost.
    expect(skill?.description.length).toBeLessThanOrEqual(200);
  });

  it.each([["SKILL.md", 2], ["examples/code.md", 4], ["examples/research.md", 5]])("%s shows a list that delegate can take", (path, count) => {
    const [plan, ...others] = examples(path);
    expect(others).toEqual([]);
    const tasks = plan?.tasks ?? [];
    expect(tasks).toHaveLength(count);
    // Every need names an earlier task, so there are no unknown names and no circles.
    tasks.forEach((task, index) => { for (const need of task.needs ?? []) expect(tasks.slice(0, index).map((each) => each.id)).toContain(need); });
    expect(new Set(tasks.map((task) => task.id)).size).toBe(count);
    for (const task of tasks) expect(Boolean(task.files), task.id).toBe(["builder", "joiner"].includes(task.helper));
    const files = tasks.flatMap((task) => task.files ?? []);
    expect(new Set(files).size).toBe(files.length);
    if (path !== "SKILL.md") expect(tasks.filter((task) => !task.needs?.length).length).toBeGreaterThan(1);
    // A brief must stand alone, so it names full paths, and a writer's brief names the file it may change.
    for (const task of tasks) { expect(task.task).toContain("/workspace/"); for (const path of task.files ?? []) expect(task.task).toContain(`/workspace/${path}`); }
  });

  describe("comes up for", () => {
    const near = async (text: string) => {
      const conversation = spaceOf().conversation((await client.call("conversations.create", { kind: "chat" })).id);
      return (await server.core.services.skills.hint(spaceOf(), conversation, text)).map((notice) => notice.text).join("");
    };
    it.each([
      "Do this in parallel: rename the config module and update the docs", "Use agents to go through the whole repository", "Use subagents for the login page, the API and the tests",
      "Build a booking app with a web page, a server, tests and docs", "Migrate the entire codebase from JavaScript to TypeScript", "Research ten heating options and compare them in a report",
      "Refactor all the services in this repository, add tests for each, and update the documentation", "Convert all 40 components to the new design system", "Can you parallelize this work?",
      "Work on these at the same time", "Research these eight companies and write a profile of each", "Make a full website for my bakery with five pages",
    ])("%s", async (text) => { expect(await near(text)).toContain(`: ${name}`); });
    it.each([
      "Fix the typo in the README title", "Rename this variable to total", "Why does this test fail?", "Run the tests again please", "Plan a birthday party for my son",
      "Write a cover letter for a job application", "Make a spreadsheet of my expenses", "Summarise this article in three lines",
      "Handle many requests in the server", "Help me migrate the server module", "How many pages does this book have in parts one and two?", "Split this large PDF into parts",
      "Help me research my family name", "Explain what a trivial request is", "Rename the server module", "Explain how pull requests work", "Give me a small job to do",
    ])("but not for: %s", async (text) => { expect(await near(text)).not.toContain(name); });
    it("a large request that was answered without it, as a suggestion", async () => {
      server.model.script = () => ({ text: "Hello." });
      const suggested = async (text: string) => { const { id } = await client.call("conversations.create", { kind: "chat" }); return (await client.say(id, text)).suggestedSkills; };
      expect(await suggested("Use agents to migrate the entire codebase in parallel")).toEqual([name]);
      // One matching word is at most a quiet reminder to the model, never something the person sees.
      for (const text of ["Explain what a parallel circuit is", "How do I split a large file into several parts?", "Find me a real estate agent in Leeds", "Help me start a large garden"]) expect(await suggested(text), text).toEqual([]);
    });
  });

  it("reaches an agent in plan mode whole, with its second example, and waits there for approval", async () => {
    const { id } = await agent("plan");
    server.model.script = (request) => {
      const done = results(request).length;
      if (done === 0) return { calls: [{ name: "activate_skill", args: { name } }] };
      if (done === 1) return { calls: [{ name: "read", args: { path: `/skills/${name}/examples/research.md` } }] };
      return { text: "| Task | Helper | Needs | Files |\n|---|---|---|---|\n| api | builder | nothing | api.js |" };
    };
    const view = await client.say(id, "Use agents to build the notes page and its server");
    const last = server.model.requests.at(-1) as FakeRequest;
    const [instructions = "", example = ""] = results(last);
    expect(JSON.stringify(last.messages)).toContain(`Skills that may fit this message: ${name}`);
    expect(instructions).toContain("In plan mode, stop here until the user approves");
    expect(instructions).toContain("examples/research.md");
    expect(example).toContain("heat-pump");
    expect(view.conversation.skills.map((skill) => skill.name)).toEqual([name]);
    expect(view.events.at(-1)).toMatchObject({ kind: "assistant", body: { text: expect.stringContaining("| api | builder |") } });
    server.model.script = () => ({ text: "Starting." });
    await client.call("conversations.approvePlan", { id, mode: "accept-edits" });
    expect((await client.settled(id)).conversation.mode).toBe("accept-edits");
  });

  it("in a chat is given the way to stop at a plan, because there is no delegate", async () => {
    server.model.script = () => ({ text: "Here is the map." });
    const { id } = await client.call("conversations.create", { kind: "chat" });
    await client.say(id, `/${name} a site with five pages`);
    const last = server.model.requests.at(-1) as FakeRequest;
    expect(last.tools?.map((tool) => tool.function.name)).not.toContain("delegate");
    expect(JSON.stringify(last.messages)).toMatch(/Make only the table, and offer to continue as agent work[\s\S]*Arguments: a site with five pages/);
  });

  // Needs the list form of delegate from the branch parallel-scheduler, and the five kinds from helper-kinds. Switch on when all three are merged.
  it.skip("hands on its example of code work, and gets one report per task in order [until delegate takes a list]", async () => {
    const { id } = await agent("auto-run");
    const plan = examples("examples/code.md")[0] as Plan;
    const briefOf = (request: FakeRequest) => plan.tasks.find((task) => !request.tools?.some((tool) => tool.function.name === "delegate") && request.messages.some((message) => message.role === "user" && String(message.content).includes(task.task)));
    server.model.script = (request) => {
      const task = briefOf(request);
      if (task) return { text: `Report of ${task.id}.` };
      const done = results(request).length;
      return done === 0 ? { calls: [{ name: "activate_skill", args: { name } }] } : done === 1 ? { calls: [{ name: "delegate", args: plan }] } : { text: "All four are done." };
    };
    const view = await client.say(id, "Use agents to build the notes page and its server");
    const report = results(server.model.requests.at(-1) as FakeRequest)[1] ?? "";
    const places = plan.tasks.map((task) => report.indexOf(`Report of ${task.id}.`));
    expect(places).not.toContain(-1);
    expect(places).toEqual([...places].sort((a, b) => a - b));
    expect(view.events.find((event) => event.kind === "tool" && event.body.name === "delegate")).toMatchObject({ body: { ok: true } });
  });
});
