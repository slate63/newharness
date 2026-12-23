import type { PermissionMode } from "@newharness/protocol";
import patterns from "./destructive.json" with { type: "json" };

export type Action =
  | { kind: "look" }
  | { kind: "change-file"; path: string }
  | { kind: "remove-file"; path: string; /** What it holds is kept, so that the person can have it back. */ undoable: boolean }
  | { kind: "command"; command: string; /** It only looks at files, see `looksOnly`. */ looks?: boolean }
  | { kind: "connector"; name: string; setting: "ask" | "allow" | "block" }
  | { kind: "propose-memory" }
  | { kind: "new-host"; host: string }
  | { kind: "delegate" };
export type Verdict = "allow" | "ask" | "block";

const compiled = patterns.patterns.map((entry) => ({ name: entry.name, expression: new RegExp(entry.pattern, "i") }));
/** The reason a command counts as destructive, if it does. A guard rail for the person, not a boundary: the sandbox is that. */
export function destructiveReason(command: string): string | undefined {
  const text = command.replace(/\\\n/g, " ");
  return compiled.find((entry) => text.split("\n").some((line) => entry.expression.test(line)))?.name;
}

/** The permission matrix for agent work, cell for cell as in the spec. The roots and the sandbox are enforced elsewhere and cannot be approved away. */
export function decide(action: Action, mode: PermissionMode): Verdict {
  const plan = mode === "plan";
  switch (action.kind) {
    case "look": return "allow";
    case "change-file": return plan ? "block" : mode === "ask" ? "ask" : "allow";
    case "remove-file": return plan ? "block" : mode === "ask" || !action.undoable ? "ask" : "allow";
    case "command":
      if (plan) return "block";
      if (action.looks) return "allow";
      if (destructiveReason(action.command)) return "ask";
      return mode === "auto-run" ? "allow" : "ask";
    case "connector": return plan || action.setting === "block" ? "block" : action.setting;
    case "propose-memory": case "delegate": return plan ? "block" : "allow";
    case "new-host": return plan ? "block" : "ask";
  }
}

/** The rule offered for "always allow": the program and its subcommand, never the whole of a shell. */
export function ruleFor(command: string): string | null {
  const line = command.trim();
  if (/[;&|<>`$(){}\n\\]/.test(line) || destructiveReason(line)) return null;
  const words = line.split(/\s+/);
  const program = words[0] ?? "";
  if (!/^[\w./-]+$/.test(program) || /^(sudo|env|sh|bash|zsh|eval|exec|xargs|nohup|time|python3?|node|ruby|perl|npx|uvx)$/.test(program)) return null;
  const sub = words[1];
  return sub && /^[a-z][\w:-]*$/i.test(sub) ? `${program} ${sub}` : program;
}
export function ruleAllows(rules: readonly string[], command: string): boolean {
  const rule = ruleFor(command);
  return rule !== null && rules.includes(rule);
}
