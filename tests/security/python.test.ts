import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readConfig } from "../../apps/server/src/config.ts";
import { builtInSource } from "../../packages/core/src/workspace/engines/built-in.ts";
import type { EnginePlace } from "../../packages/core/src/workspace/engines/engine.ts";

const read = readConfig({ NH_ENGINE_TRIAL: "1" });
const config = (read.ok && read.config.core.engine) || { deno: "", folder: "", start: "" };
const source = builtInSource({ config, mayRun: () => true, whyNoSandbox: () => "A test.", log: () => undefined, atOnce: 2, keepsPython: true });
const [host, temporary] = [mkdtempSync("/data/python-"), mkdtempSync("/data/python-")];
const engine = source.open({
  userId: "ann", conversationId: "c", workspaceId: "w", folder: "/workspace", files: null, spillFolder: host, egressSocket: async () => undefined, refusedHosts: () => [], hosts: () => [],
  roots: () => [{ inside: "/workspace", host, writable: true }, { inside: "/tmp", host: temporary, writable: true, temporary: true }],
} as EnginePlace);
const run = (command: string, more: { timeoutMs?: number; onOutput?: (text: string) => void } = {}) => engine.run(command, { signal: new AbortController().signal, ...more });
/** Runs a script without any trouble with quotes, and gives what it prints. */
async function python(script: string): Promise<string> {
  writeFileSync(join(host, "script.py"), script);
  const { output, exitCode } = await run("python3 script.py");
  expect(exitCode, output).toBe(0);
  return output;
}
beforeAll(async () => { await source.check(); expect(source.status(null, null)?.engine).toBe("built-in"); }, 90_000);
afterAll(() => source.close());

describe("Python in the built-in shell", () => {
  it("has all its packages, and draws a chart without leaving anything else behind", { timeout: 120_000 }, async () => {
    expect(await python("import numpy, pandas, matplotlib, openpyxl, docx, pptx, pypdf, reportlab, xlsxwriter, lxml.etree, PIL.Image\nprint('all')")).toBe("all\n");
    writeFileSync(join(host, "t.csv"), "a,b\n1,2\n3,4\n");
    expect(await python("import pandas\npandas.read_csv('t.csv').plot(title='Größe').figure.savefig('chart.png')\nprint('drawn')")).toBe("drawn\n");
    expect(readFileSync(join(host, "chart.png")).subarray(1, 4).toString()).toBe("PNG");
    expect(readdirSync(host).sort()).toEqual(["chart.png", "script.py", "t.csv"]);
    expect(readdirSync(temporary)).toEqual([]);
    expect(await python("from PIL import ImageFont\nprint(ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', 12).getname()[0])")).toBe("DejaVu Sans\n");
  });
  it("starts each program anew, with the files as they are then", async () => {
    const { output } = await run("echo 'value = 1' > helper.py; python3 -c 'import helper; left = 1; print(helper.value)'; echo 'value = 2' > helper.py; python3 -c 'import helper; print(helper.value, \"left\" in globals())'");
    expect(output).toBe("1\n2 False\n");
  });
  it("ends at the limit of time, and the next command works", async () => {
    const said: string[] = [];
    expect(await run("python3 -c 'print(\"begun\")\nwhile True: pass'", { timeoutMs: 15_000, onOutput: (text) => said.push(text) })).toMatchObject({ timedOut: true, output: "begun\n" });
    expect(said).toEqual(["begun\n"]);
    expect((await run("python3 -c 'print(6*7)'")).output).toBe("42\n");
  });
  it("cannot take all the memory", async () => {
    const { output, exitCode } = await run("python3 -c 'print(len(bytearray(1_288_490_188)))'");
    expect(exitCode).toBe(1);
    expect(output).toMatch(/MemoryError|more than 1 GB of memory/);
    expect((await run("echo here")).output).toBe("here\n");
  });
  it("says what is not there", async () => {
    expect((await run("python3 -c 'import requests'")).output).toContain("No module named 'requests'. Nothing can be installed here and there is no network.");
    expect((await run("python3 -m pip install requests")).output).toContain("Nothing can be installed here and there is no network.");
    expect((await run("python3 -c 'open(\"/etc/passwd\")'")).output).toContain("No such file or directory: '/etc/passwd'");
    expect((await run("python3 -c 'import os; print(sorted(os.listdir(\"/\")))'")).output).not.toContain("data");
  });
  it("cannot change what is closed to the other tools, nor write a file that is too large", async () => {
    const closed = await run("mkdir -p sub; python3 -c 'import os; os.makedirs(\".git/hooks\")'; python3 -c 'open(\".git/config\", \"w\")'");
    expect(closed.output).toMatch(/\[\/workspace\/\.git[^\]]* is protected and cannot be changed\.\]/);
    const large = await run("python3 -c 'open(\"large\", \"wb\").write(bytes(201 * 1024 * 1024))'");
    expect(large).toMatchObject({ exitCode: 1, output: expect.stringContaining("A file can hold at most 200 MB.") as string });
    expect(statSync(join(host, "large")).size).toBe(0);
  });
  it("changes files as Python programs do", async () => {
    expect(await python(`import os, pathlib, shutil, tempfile
os.makedirs("m/n"); path = pathlib.Path("m/n/a"); path.write_text("one")
with open(path, "a") as file: file.write("two")
with open(path, "r+") as file: file.seek(1); file.write("X")
print(path.read_text(), path.stat().st_size)
pathlib.Path("m/b").write_text("old"); os.replace(path, "m/b"); print(open("m/b").read(), sorted(os.listdir("m")))
shutil.move("m/b", "/tmp/moved"); print(os.path.exists("m/b"), open("/tmp/moved").read()); os.remove("/tmp/moved")
with tempfile.TemporaryFile() as file: file.write(b"kept"); file.seek(0); print(file.read())
os.symlink("m", "link"); print(os.readlink("link"), os.listdir("link")); os.remove("link")
os.chmod("script.py", 0o755); print(oct(os.stat("script.py").st_mode)); shutil.rmtree("m"); print(os.path.exists("m"))
left = open("left", "w"); left.write("open")`)).toBe("oXetwo 6\noXetwo ['b', 'n']\nFalse oXetwo\nb'kept'\nm ['n']\n0o100755\nFalse\n");
    expect(readFileSync(join(host, "left"), "utf8")).toBe("open");
    expect(statSync(join(host, "script.py")).mode & 0o111).toBe(0o111);
    expect(readdirSync(temporary)).toEqual([]);
  });
  it("brings small forms of sqlite3, tar, zip and unzip", async () => {
    expect((await run(`sqlite3 d.db "create table t(a, b); insert into t values (1, 'x;y'), (2, null)"; sqlite3 -header -csv d.db "select * from t"; sqlite3 -json d.db "select a from t"; echo .tables | sqlite3 d.db`)).output).toBe('a,b\n1,x;y\n2,\n[{"a": 1}, {"a": 2}]\nt\n');
    const packed = await run("mkdir -p q/w o; echo 1 > q/w/f; tar -czf q.tgz q; tar -tf q.tgz; tar -xzf q.tgz -C o; cat o/q/w/f; zip -rq q.zip q; unzip -oq q.zip -d p; cat p/q/w/f; tar -c q | tar -t");
    expect(packed.output).toBe("q/\nq/w/\nq/w/f\n1\n1\nq/\nq/w/\nq/w/f\n");
    expect((await run("printf 'x' > no.zip; unzip no.zip")).output).toContain("not a zip file");
  });
  it("tells whether a file parses, with a process that waited", async () => {
    const parses = (path: string, text: string) => engine.parses?.(path, text, new AbortController().signal);
    await expect.poll(() => parses("/workspace/a.py", "def f(:\n"), { timeout: 30_000, interval: 500 }).toContain("SyntaxError");
    expect(await parses("/workspace/a.sh", "if true; then\n")).toContain("syntax error");
    expect(await parses("/workspace/a.sh", "touch /workspace/made; ls\n")).toBeUndefined();
    expect(readdirSync(host)).not.toContain("made");
  });
});
