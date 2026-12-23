import { checkToolCall, completeChat, type ConformanceRow, type ModelEndpoint } from "../../packages/runtime/src/index.ts";
import { writeTool } from "../../packages/core/src/tools/files.ts";
import { toolDefinition } from "../../packages/core/src/tools/tool.ts";

/** One request, and the only arguments that answer it. */
type Asked = { ask: string; path: string; content?: string; delete?: true; move_to?: string };

const files: [path: string, content: string][] = [
  ["notes.txt", "Buy milk.\nCall Ana.\n"], ["src/version.ts", 'export const version = "1.2.0";\n'], ["config/app.json", '{"port": 8080}\n'], ["README.md", "# Kettle\n\nBoils water.\n"], [".gitignore", "node_modules\ndist\n"],
  ["data/cities.csv", "city,country\nOslo,Norway\nLima,Peru\n"], ["scripts/hello.sh", "#!/bin/sh\necho hello\n"], ["src/add.py", "def add(a, b):\n    return a + b\n"], ["styles/base.css", "body { margin: 0; }\n"], ["docs/todo.md", "- [ ] Write tests\n- [ ] Ship\n"],
];
const words = (list: string) => list.split(" ");
/** Twenty files to write, half of them over one that is there, ten to delete and ten to move. */
export const asked: Asked[] = [
  ...files.map(([path, content]) => ({ ask: `Create the file ${path} with exactly this content:\n\n${content}`, path, content })),
  ...files.map(([path, content]) => ({ ask: `${path} exists already. Replace everything in it with exactly this:\n\n${content}`, path, content })),
  ...words("old.txt src/unused.ts build.log docs/draft.md tmp/cache.json test/old.spec.ts a.bak styles/print.css data/2024.csv LICENSE.old").map((path, index) => ({ ask: [`Delete ${path}.`, `We no longer need ${path}. Remove it.`, `Get rid of the file ${path}, please.`][index % 3] as string, path, delete: true as const })),
  ...words("a.txt>b.txt src/app.js>src/app.ts notes.md>docs/notes.md util.py>lib/util.py logo.png>assets/logo.png test.ts>tests/app.test.ts data.csv>data/2026.csv config.yml>config/base.yml readme.md>README.md src/Old.tsx>src/New.tsx")
    .map((pair, index) => { const [path, move_to] = pair.split(">") as [string, string]; return { ask: [`Rename ${path} to ${move_to}.`, `Move ${path} to ${move_to}.`, `${path} should be called ${move_to} from now on.`][index % 3] as string, path, move_to }; }),
];

/** Whether these arguments do what was asked and nothing else. */
export function isRight(wanted: Asked, args: Record<string, unknown>): boolean {
  const path = (value: unknown) => String(value).replace(/^(\/workspace|\.)\//, "");
  const given = ["content", "delete", "move_to"].filter((name) => args[name] !== undefined);
  if (given.length !== 1 || path(args["path"]) !== wanted.path) return false;
  if (wanted.content !== undefined) return typeof args["content"] === "string" && args["content"].trimEnd() === wanted.content.trimEnd();
  return wanted.move_to !== undefined ? args["move_to"] !== undefined && path(args["move_to"]) === wanted.move_to : args["delete"] === true;
}

/** Whether a model gives `write` exactly one of content, delete and move_to, on forty requests. Only the definition of the tool is used, so nothing is written. */
export async function writeActions(endpoint: ModelEndpoint): Promise<ConformanceRow> {
  const tools = [toolDefinition(writeTool(undefined as never, undefined as never))];
  const wrong: string[] = [];
  for (const [index, wanted] of asked.entries()) {
    const { message } = await completeChat(endpoint, {
      tools, seed: index + 1, maxTokens: 3000,
      messages: [{ role: "system", content: "You work on files in /workspace with tools. Do what the user asks with one call of write." }, { role: "user", content: wanted.ask }],
    });
    const [call] = message.toolCalls;
    const checked = call && checkToolCall(call, tools);
    if (message.toolCalls.length !== 1 || !checked?.ok || !isRight(wanted, checked.args)) wrong.push(`${index + 1} ${wanted.path}: ${call ? call.function.arguments.slice(0, 80) : "no call"}`);
  }
  const passed = asked.length - wrong.length;
  return { test: "write creates, deletes and moves", passed, of: asked.length, floor: 39, ok: passed >= 39, ...(wrong.length ? { note: wrong.slice(0, 5).join(", ") } : {}) };
}
