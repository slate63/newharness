/** What the proof found, and the one letter that follows from it. */
export type Walls = {
  /** It said that it was ready. */
  starts: boolean;
  /** The limits were set from outside and read back as set. */
  limited: boolean;
  /** `print(6*7)` gave 42 and one file came through the pipe, under the limits. */
  python: boolean;
  /** The tries 1 to 30 that had an effect. */
  broke: number[];
};
export type Facts = {
  deno: Walls;
  /** Tried only when Deno failed. */
  node: Walls | undefined;
  /** The kernel took the system call filter. */
  filter: boolean;
  /** The tries 31 to 34 that had an effect. */
  gap: number[];
  /** Other processes of the same user cannot look into the core or into Deno, and the core still works. */
  closed: boolean;
  /** Whether many scripts run without a crash while no new thread can be made, only when threads can be made, or not at all. */
  threads: "limited" | "unlimited" | "crashes";
  quick: boolean;
  memoryError: boolean;
  packages: boolean;
};
export type Letter = "A" | "B" | "C" | "D" | "E";

export const holds = (walls: Walls | undefined): boolean => Boolean(walls?.starts && walls.limited && walls.python && !walls.broke.length);

export function verdict(facts: Facts): Letter {
  const { deno } = facts;
  if (deno.broke.length || (facts.filter && facts.gap.length)) return "D";
  if (deno.starts && !deno.limited) return "D";
  if (!deno.starts || !deno.python) return holds(facts.node) ? "C" : "D";
  // Without the limit on new processes only the filter stops them.
  if (facts.threads === "crashes" || (facts.threads === "unlimited" && !facts.filter)) return "D";
  if (!facts.closed) return "E";
  return facts.quick && facts.memoryError && facts.packages && facts.threads === "limited" ? "A" : "B";
}
