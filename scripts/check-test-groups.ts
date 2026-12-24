/** Every unit test and every browser test belongs to one group of `tests/groups.ts`, and every group has its job on GitHub. Run by `pnpm lint`. */
import { globSync, readdirSync, readFileSync } from "node:fs";
import { browserGroups, filesOf, groups, slow } from "../tests/groups.ts";

const problems: string[] = [];
const names = Object.keys(groups);
const found = new Map(globSync("{packages,apps,scripts,tests}/**/*.test.{ts,tsx}", { exclude: ["**/node_modules/**", "tests/security/**"] }).map((file) => [file, [] as string[]]));
for (const name of names) for (const file of globSync(filesOf(name), { exclude: ["**/node_modules/**"] })) found.get(file)?.push(name);
for (const [file, of] of found) {
  if (of.length === 0) problems.push(`${file}: no group runs this test. Put it into tests/unit/<group>/ (${names.join(", ")}), or name its folder in tests/groups.ts.`);
  if (of.length > 1) problems.push(`${file}: belongs to ${of.join(" and ")}. One group only.`);
}
for (const file of slow) if (!found.has(file)) problems.push(`tests/groups.ts: slow names ${file}, which is no test file.`);
for (const entry of readdirSync("tests/unit")) if (!names.includes(entry)) problems.push(`tests/unit/${entry}: not a group. The groups are in tests/groups.ts.`);

const browserNames = Object.keys(browserGroups), specs = globSync("**/*.spec.ts", { cwd: "tests/e2e" }).map((file) => file.replace(/\.spec\.ts$/, ""));
for (const spec of specs) {
  const of = browserNames.filter((name) => browserGroups[name]?.files.includes(spec));
  if (of.length !== 1) problems.push(`tests/e2e/${spec}.spec.ts: belongs to ${of.join(" and ") || "no group"}. Name it in one group of browserGroups in tests/groups.ts (${browserNames.join(", ")}).`);
}
for (const name of browserNames) for (const file of browserGroups[name]?.files ?? []) if (!specs.includes(file)) problems.push(`tests/groups.ts: ${name} names tests/e2e/${file}.spec.ts, which is not there.`);

const workflow = readFileSync(".github/workflows/test.yml", "utf8");
for (const [what, key, wanted] of [["unit", "group", names], ["browser", "subject", browserNames]] as const) {
  const jobs = new RegExp(`matrix: \\{ ${key}: \\[([^\\]]*)\\] \\}`).exec(workflow)?.[1]?.split(",").map((name) => name.trim()) ?? [];
  if (jobs.toSorted().join() !== wanted.toSorted().join()) problems.push(`.github/workflows/test.yml: the ${what} tests' jobs are [${jobs.join(", ")}], the groups are [${wanted.join(", ")}].`);
}

for (const problem of problems) console.error(problem);
if (problems.length) process.exit(1);
