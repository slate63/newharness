import type { ReactNode } from "react";

/** One part of a screen. `plain` leaves out the heading when the single control inside already says it. */
export function Part({ title, help, action, plain = false, children }: { title: string; plain?: boolean; help?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <section className={plain ? "part part-plain" : "part"} aria-label={title}>
      {!plain && <div className="part-head"><div><h2>{title}</h2>{help && <p className="help">{help}</p>}</div>{action}</div>}
      {children}
    </section>
  );
}
