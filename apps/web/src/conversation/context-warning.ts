import type { ContextUse } from "@newharness/protocol";
import { strings } from "../strings.ts";

/** How close to the limit the person is told. */
const near = 0.1;
const nearManual = 0.3;

/** What to say about the room left, or null while there is plenty. */
export function warning({ window, used, compactAt, automatic, compacting }: ContextUse): string | null {
  if (window <= 0 || compacting) return null;
  if (!automatic) { const left = 1 - used / window; return left <= nearManual ? strings.context.leftManual(Math.max(0, Math.round(left * 100))) : null; }
  const left = (compactAt - used) / window;
  return left <= near ? strings.context.left(Math.max(0, Math.ceil(left * 100))) : null;
}
