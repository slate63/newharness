/**
 * Fetches what the built-in shell runs with, when the image is built: `node fetch-runtime.ts <folder>`. Deno goes to `<folder>/bin`, Pyodide
 * and the Python packages to `<folder>/engine`. Everything has its hash here or in wheels.json, and nothing is kept that differs.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

type Pinned = { url: string; sha256: string };
const denoAt = "https://github.com/denoland/deno/releases/download/v2.9.10";
const deno: Partial<Record<NodeJS.Architecture, Pinned>> = {
  x64: { url: `${denoAt}/deno-x86_64-unknown-linux-gnu.zip`, sha256: "8ce63c0f2940d01c56d01c24669876398f2308ace98791f0648e882e09cb2b63" },
  arm64: { url: `${denoAt}/deno-aarch64-unknown-linux-gnu.zip`, sha256: "1bd35139f9c0834e9b79d251584109cbe645954262f6378de313dae527d98e2c" },
};
const pyodide: Pinned = { url: "https://github.com/pyodide/pyodide/releases/download/314.0.8/pyodide-core-314.0.8.tar.bz2", sha256: "ff3e5f9d9bc8e98ff30b99515535fc24d375994f47a978c61975d653e162ca37" };

/** The file at an address, if it is the one it should be. A connection that breaks is tried again; a file that differs is not. */
export async function fetchPinned({ url, sha256 }: Pinned, tries = 3): Promise<Buffer> {
  let bytes: Buffer;
  try {
    const answer = await fetch(url, { signal: AbortSignal.timeout(180_000) });
    if (!answer.ok) throw new Error(`it answers ${answer.status}`);
    bytes = Buffer.from(await answer.arrayBuffer());
  } catch (error) {
    if (tries > 1) return fetchPinned({ url, sha256 }, tries - 1);
    throw new Error(`${url} cannot be fetched: ${(error as Error).message}`, { cause: error });
  }
  const found = createHash("sha256").update(bytes).digest("hex");
  if (found !== sha256) throw new Error(`${url} is not the file it should be: its hash is ${found}.`);
  return bytes;
}

async function fetchRuntime(folder: string): Promise<void> {
  const program = deno[process.arch];
  if (!program) throw new Error(`There is no Deno for ${process.arch}.`);
  const list = join(import.meta.dirname, "wheels.json");
  const wheels = Object.values(JSON.parse(readFileSync(list, "utf8")) as Record<string, Pinned>);
  for (const made of ["bin", "engine/wheels"]) mkdirSync(join(folder, made), { recursive: true });
  const packed = mkdtempSync(join(tmpdir(), "runtime-"));
  const unpack = async (pinned: Pinned, tool: string, args: (file: string) => string[]) => {
    const file = join(packed, basename(pinned.url));
    writeFileSync(file, await fetchPinned(pinned));
    if (spawnSync(tool, args(file), { stdio: "inherit" }).status !== 0) throw new Error(`${file} cannot be unpacked.`);
  };
  await Promise.all([
    unpack(program, "unzip", (file) => ["-q", file, "-d", join(folder, "bin")]),
    unpack(pyodide, "tar", (file) => ["-xjf", file, "--no-same-owner", "-C", join(folder, "engine")]),
    ...wheels.map(async (wheel) => { writeFileSync(join(folder, "engine/wheels", basename(wheel.url)), await fetchPinned(wheel)); }),
  ]);
  copyFileSync(list, join(folder, "engine/wheels.json"));
  rmSync(packed, { recursive: true });
}

if (import.meta.main) {
  const [folder] = process.argv.slice(2);
  if (!folder) throw new Error("Say into which folder.");
  await fetchRuntime(folder);
}
