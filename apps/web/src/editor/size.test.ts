import { expect, it } from "vitest";
import { build, type Rollup } from "vite";

const packed = async (text: string): Promise<number> => (await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer()).byteLength;

/** Builds the editor as the interface is built, and gives its files by name. */
async function chunks(): Promise<Map<string, Rollup.OutputChunk>> {
  const built = await build({
    configFile: false, logLevel: "silent",
    build: { write: false, target: "es2022", rollupOptions: { input: new URL("./text-editor.tsx", import.meta.url).pathname, preserveEntrySignatures: "strict" } },
  });
  const outputs = (Array.isArray(built) ? built : [built]) as Rollup.RollupOutput[];
  return new Map(outputs.flatMap(({ output }) => output).filter((file) => file.type === "chunk").map((file) => [file.fileName, file]));
}

it("loads with at most 200 KB, only when text is edited, and each language by itself", { timeout: 120_000 }, async () => {
  const files = await chunks();
  /** A file and all it cannot do without. */
  const needed = (name: string, seen = new Set<string>()): Set<string> => {
    if (!seen.has(name)) { seen.add(name); files.get(name)?.imports.forEach((other) => needed(other, seen)); }
    return seen;
  };
  const from = (names: Set<string>, part: string) => [...names].some((name) => Object.keys(files.get(name)?.modules ?? {}).some((module) => module.includes(part)));
  const first = needed([...files.values()].find((file) => file.isEntry)!.fileName);
  expect(from(first, "@codemirror"), "a page that only names the editor has none of it").toBe(false);

  const editor = needed([...files.values()].find((file) => file.facadeModuleId?.endsWith("/editor/editor.ts"))!.fileName);
  expect(from(editor, "@codemirror/view")).toBe(true);
  expect(from(editor, "@lezer/python")).toBe(false);
  const markdown = needed([...files.values()].find((file) => file.facadeModuleId?.includes("/lang-markdown/"))!.fileName);
  const size = (await Promise.all([...new Set([...editor, ...markdown])].filter((name) => !first.has(name)).map((name) => packed(files.get(name)!.code)))).reduce((sum, each) => sum + each, 0);
  expect(size, "the editor with Markdown, compressed").toBeGreaterThan(50_000);
  expect(size, "the editor with Markdown, compressed").toBeLessThanOrEqual(200_000);
});
