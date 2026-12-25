import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { BaseSequencer, type TestSpecification } from "vitest/node";

/** Seconds that each file took on GitHub, from one second on. `node scripts/test-report.ts times <report>...` prints the list anew. A slow file that is not in it counts as an average one. */
const seconds = JSON.parse(readFileSync(new URL("./times.json", import.meta.url), "utf8")) as Record<string, number>;
const known = Object.values(seconds), average = known.reduce((sum, each) => sum + each, 0) / known.length;
/** A file that is only read, because all of its tests are left out. */
const onlyRead = 0.2;

/** Vitest gives each shard the same number of files. This gives each about the same work: the longest file first, always to the shard that has the least. */
export class ShardsByTime extends BaseSequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { shard, root, tagsFilter = [] } = this.ctx.config;
    if (!shard) return files;
    const weigh = (file: string, name: string): number => {
      const isSlow = /^ \* @module-tag slow$/m.test(readFileSync(file, "utf8"));
      // The filters are those of package.json: "!slow and ..." or "slow and ...".
      if (tagsFilter.some((filter) => (filter.startsWith("!slow") ? isSlow : filter.startsWith("slow") && !isSlow))) return onlyRead;
      return seconds[name] ?? (isSlow ? average : 1);
    };
    const weighed = files.map((file) => { const name = relative(root, file.moduleId).replaceAll("\\", "/"); return { file, name, weight: weigh(file.moduleId, name) }; });
    // By name where they weigh the same, so that every shard comes to the same result.
    weighed.sort((a, b) => b.weight - a.weight || (a.name < b.name ? -1 : 1));
    const shards = Array.from({ length: shard.count }, () => ({ weight: 0, files: [] as TestSpecification[] }));
    for (const { file, weight } of weighed) {
      const least = shards.reduce((a, b) => (b.weight < a.weight ? b : a));
      least.weight += weight;
      least.files.push(file);
    }
    return shards[shard.index - 1]?.files ?? [];
  }
}
