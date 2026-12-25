import type { IncomingMessage } from "node:http";
import type { CoreConfig } from "../config.ts";
import { originsOf } from "../web/origin.ts";
import { isOpenable } from "../workspace/ports.ts";

/** With a second host name, only that one has previews. */
export function isAtOtherHost(config: CoreConfig, request: IncomingMessage): boolean {
  const { origin, panelOrigin } = originsOf(config, request);
  return panelOrigin !== origin && request.headers.host !== new URL(panelOrigin).host;
}

/**
 * What an address below `/preview/` names: the token, and the path below it as the program of a preview is asked for it. `/preview/<token>/~<port>/…` leads to
 * another port of the same program; `prefix` is then the address up to there.
 */
export function wantedOf(url: URL): { token: string; prefix: string; path: string; port: number | undefined } {
  const [token = "", ...steps] = url.pathname.slice("/preview/".length).split("/");
  const named = /^~([1-9]\d{3,4})$/.exec(steps[0] ?? "")?.[1];
  const port = named !== undefined && isOpenable(Number(named)) ? Number(named) : undefined;
  const below = port === undefined ? steps : steps.slice(1);
  return { token, prefix: `/preview/${token}${port === undefined ? "" : `/~${port}`}`, path: `/${below.join("/")}${url.search}`, port };
}
