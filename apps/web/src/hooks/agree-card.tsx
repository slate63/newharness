import type { ReactNode } from "react";
import { strings } from "../strings.ts";
import { formatBytes } from "../ui/format.ts";
import { Notice } from "../ui/parts.tsx";

const words = strings.hooks;
type Shown = { definition: string; files: readonly { path: string; bytes: number; text: string | null }[] };

/** The host of an address, as it stands on the screen. */
export const hostOf = (address: string): string => URL.parse(address)?.host ?? address;

/** All that an agreement covers, whole. `sendsTo` is a host that gets the content too. */
export function AgreeCard({ point, definition, files, sendsTo, children }: Shown & { point?: string | undefined; sendsTo?: string | undefined; children?: ReactNode }) {
  return (
    <div className="agree-card">
      {sendsTo && <Notice tone="warn">{words.sendsContent(sendsTo)}</Notice>}
      {children}
      <section aria-label={words.definition}>
        <h3>{point ? `${words.definition}: ${point}` : words.definition}</h3>
        <pre className="subject" tabIndex={0}><code>{definition}</code></pre>
      </section>
      {files.length > 0 && (
        <section aria-label={words.files}>
          <h3>{words.files}</h3>
          {files.map(({ path, bytes, text }) => (
            <div key={path} className="agree-file">
              <h4>{path}</h4>
              {text === null ? <p className="help">{words.noText(formatBytes(bytes))}</p> : <pre className="subject" tabIndex={0}><code>{text}</code></pre>}
            </div>
          ))}
        </section>
      )}
      <p className="help">{words.notCovered}</p>
    </div>
  );
}
