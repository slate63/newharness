/** Every unit test belongs to one group of `tests/groups.ts`, and every group has its job on GitHub. Run by `pnpm lint`. */
import { globSync, readdirSync, readFileSync } from "node:fs";
import { filesOf, groups } from "../tests/groups.ts";

const problems: string[] = [];
const names = Object.keys(groups);
const found = new Map(globSync("{packages,apps,scripts,tests}/**/*.test.{ts,tsx}", { exclude: ["**/node_modules/**", "tests/security/**"] }).map((file) => [file, [] as string[]]));
for (const name of names) for (const file of globSync(filesOf(name), { exclude: ["**/node_modules/**"] })) found.get(file)?.push(name);
for (const [file, of] of found) {
  if (of.length === 0) problems.push(`${file}: no group runs this test. Put it into tests/unit/<group>/ (${names.join(", ")}), or name its folder in tests/groups.ts.`);
  if (of.length > 1) problems.push(`${file}: belongs to ${of.join(" and ")}. One group only.`);
}
for (const entry of readdirSync("tests/unit")) if (!names.includes(entry)) problems.push(`tests/unit/${entry}: not a group. The groups are in tests/groups.ts.`);

const jobs = /matrix: \{ group: \[([^\]]*)\] \}/.exec(readFileSync(".github/workflows/test.yml", "utf8"))?.[1]?.split(",").map((name) => name.trim()) ?? [];
if (jobs.toSorted().join() !== names.toSorted().join()) problems.push(`.github/workflows/test.yml: the unit tests' jobs are [${jobs.join(", ")}], the groups are [${names.join(", ")}].`);

for (const problem of problems) console.error(problem);
if (problems.length) process.exit(1);
