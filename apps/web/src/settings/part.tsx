import { createContext, use, type ReactNode } from "react";

/** The heading level of a part: 2 straight under a page's title, 3 inside a settings section, which has a title of its own. */
export const PartLevel = createContext<2 | 3>(2);

/** One part of a screen. `plain` leaves out the heading when the single control inside already says it. */
export function Part({ title, help, action, plain = false, children }: { title: string; plain?: boolean; help?: ReactNode; action?: ReactNode; children: ReactNode }) {
  const Heading = use(PartLevel) === 2 ? "h2" : "h3";
  return (
    <section className={plain ? "part part-plain" : "part"} aria-label={title}>
      {!plain && <div className="part-head"><div><Heading>{title}</Heading>{help && <p className="help">{help}</p>}</div>{action}</div>}
      {children}
    </section>
  );
}
