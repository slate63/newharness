import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { zipSync } from "../../packages/core/node_modules/fflate/esm/browser.js";

/** 15 public skills, pinned. Fetched once into `.data`, never committed. */
const commit = "c82f95bc9d46711013adb11f692bcd915f559ce0";
export const publicSkills = ["algorithmic-art", "canvas-design", "claude-api", "doc-coauthoring", "docx", "frontend-design", "internal-comms", "mcp-builder", "pdf", "pptx", "skill-creator", "slack-gif-creator", "theme-factory", "webapp-testing", "xlsx"];
export const fixtureSkills = ["word-count", "release-label", "csv-tidy", "read-only-audit", "fresh-facts"];

export function zipFolder(folder: string, name: string): Buffer {
  const files: Record<string, Uint8Array> = {};
  for (const entry of readdirSync(folder, { recursive: true }) as string[]) {
    const path = join(folder, entry);
    try {
      files[`${name}/${relative(folder, path)}`] = new Uint8Array(readFileSync(path));
    } catch (error) {
      // The listing includes folders, which have no contents of their own.
      if ((error as NodeJS.ErrnoException).code !== "EISDIR") throw error;
    }
  }
  return Buffer.from(zipSync(files));
}
export function skillArchive(name: string): Buffer {
  const root = join(import.meta.dirname, "../..");
  if (fixtureSkills.includes(name)) return zipFolder(join(import.meta.dirname, "skills", name), name);
  const cache = join(root, ".data/skill-corpus");
  const unpacked = join(cache, `skills-${commit}`);
  if (!existsSync(unpacked)) {
    mkdirSync(cache, { recursive: true });
    execFileSync("curl", ["-fsSL", `https://codeload.github.com/anthropics/skills/zip/${commit}`, "-o", join(cache, "corpus.zip")]);
    execFileSync("unzip", ["-qo", "corpus.zip"], { cwd: cache });
  }
  return zipFolder(join(unpacked, "skills", name), name);
}
