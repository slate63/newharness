/** Of one preview. The one that was set first goes first. */
const mostCookies = 100;
const longestCookie = 4096;

type Cookie = { name: string; value: string; path: string; /** Null: for as long as the preview lasts. */ until: number | null };

/** Whether a cookie with this path is for a request to that one. */
const isFor = (path: string, asked: string): boolean => asked === path || (asked.startsWith(path) && (path.endsWith("/") || asked[path.length] === "/"));
/** Only the program itself is meant by these; any other name is not its own. */
const ownNames = new Set(["localhost", "127.0.0.1"]);

/**
 * The cookies that the program of one preview sets. They lie in the server's memory and go back to that program alone: the browser never gets one,
 * because it would keep it for the server's own name, where the person's session is.
 */
export class ProgramCookies {
  /** The oldest first. */
  #kept: Cookie[] = [];

  /** Reads the `Set-Cookie` lines of an answer to a request for `asked`, a path without its query. */
  take(lines: readonly string[] | undefined, asked: string): void {
    for (const line of lines ?? []) {
      if (line.length > longestCookie) continue;
      const [pair = "", ...parts] = line.split(";");
      const at = pair.indexOf("=");
      const name = pair.slice(0, Math.max(at, 0)).trim();
      if (!name) continue;
      const said = new Map(parts.map((part) => { const [key = "", ...rest] = part.split("="); return [key.trim().toLowerCase(), rest.join("=").trim()] as const; }));
      const domain = said.get("domain")?.replace(/^\./, "").toLowerCase();
      if (domain && !ownNames.has(domain)) continue;
      const age = said.get("max-age");
      const date = Date.parse(said.get("expires") ?? "");
      const until = age !== undefined && /^-?\d+$/.test(age) ? Date.now() + Number(age) * 1000 : Number.isNaN(date) ? null : date;
      const given = said.get("path");
      const path = given?.startsWith("/") ? given : asked.slice(0, Math.max(1, asked.lastIndexOf("/")));
      this.#kept = this.#kept.filter((each) => each.name !== name || each.path !== path);
      if (until === null || until > Date.now()) this.#kept.push({ name, value: pair.slice(at + 1).trim(), path, until });
    }
    this.#kept = this.#kept.slice(-mostCookies);
  }
  /** What the program gets with a request for this path, or nothing. The most exact path comes first, as browsers do it. */
  for(asked: string): string | undefined {
    const now = Date.now();
    const found = this.#kept.filter(({ path, until }) => (until === null || until > now) && isFor(path, asked)).sort((a, b) => b.path.length - a.path.length);
    return found.length ? found.map(({ name, value }) => `${name}=${value}`).join("; ") : undefined;
  }
}
