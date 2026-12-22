/** How a state looks. Each shape is different, so that colour is never the only sign. */
export type StateShape = "ready" | "failed" | "off" | "busy" | "waiting";

export function StateMark({ shape, label }: { shape: StateShape; label: string }) {
  return <span className={`state-mark state-${shape}`}><span aria-hidden="true" />{label}</span>;
}
