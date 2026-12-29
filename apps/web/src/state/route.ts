import { whenSettled } from "./layers.ts";
import { askToLeave, whenLeft } from "./leaving.ts";
import { createStore } from "./store.ts";

export type SettingsSection = "helpers" | "hooks" | "plugins" | "general" | "phone" | "models" | "permissions" | "git-hosts" | "account" | "privacy" | "storage" | "computers" | "users" | "server" | "address" | "audit" | "api";
export type Route = { screen: "new"; projectId?: string } | { screen: "pull"; id: string } | { screen: "preview"; id: string } | { screen: "terminal"; /** The workspace. */ id: string } | { screen: "review"; id: string } | { screen: "conversation"; id: string; /** Opens the chat at this message. */ eventId?: string } | { screen: "skills"; id: string | null; projectId?: string } | { screen: "project"; id: string } | { screen: "connectors"; id: string | null } | { screen: "memory" } | { screen: "library"; /** The item beside the list. */ id: string | null } | { screen: "shared"; /** The share, somebody else's or one's own. */ id: string } | { screen: "agent"; workspaceId?: string; projectId?: string } | { screen: "jobs" } | { screen: "factory" } | { screen: "order"; id: string } | { screen: "workspaces"; id: string | null } | { screen: "settings"; section: SettingsSection | null } | { screen: "address-check"; token: string };
const sections: readonly string[] = ["helpers", "hooks", "plugins", "general", "phone", "models", "permissions", "git-hosts", "account", "privacy", "storage", "computers", "users", "server", "address", "audit", "api"];

/** Holds the place of a part that is left out. */
const nothing = "-";

export function parseRoute(hash: string): Route {
  const [first, second, third] = hash.replace(/^#\/?/, "").split("/");
  if (first === "c" && second) return { screen: "conversation", id: decodeURIComponent(second), ...(third && { eventId: decodeURIComponent(third) }) };
  if (first === "skills") return { screen: "skills", id: second ? decodeURIComponent(second) : null, ...(third && { projectId: decodeURIComponent(third) }) };
  // The second is the older address, which bookmarks and saved links may still hold.
  if (first === "mcp" || first === "connectors") return { screen: "connectors", id: second ? decodeURIComponent(second) : null };
  if (first === "project" && second) return { screen: "project", id: decodeURIComponent(second) };
  if (first === "agent") return { screen: "agent", ...(second && second !== nothing && { workspaceId: decodeURIComponent(second) }), ...(third && { projectId: decodeURIComponent(third) }) };
  if (first === "jobs") return { screen: "jobs" };
  if (first === "factory") return second ? { screen: "order", id: decodeURIComponent(second) } : { screen: "factory" };
  if (first === "workspaces") return { screen: "workspaces", id: second ? decodeURIComponent(second) : null };
  if (first === "pull" && second) return { screen: "pull", id: decodeURIComponent(second) };
  if (first === "review" && second) return { screen: "review", id: decodeURIComponent(second) };
  if (first === "preview" && second) return { screen: "preview", id: decodeURIComponent(second) };
  if (first === "terminal" && second) return { screen: "terminal", id: decodeURIComponent(second) };
  if (first === "library") return { screen: "library", id: second ? decodeURIComponent(second) : null };
  if (first === "shared" && second) return { screen: "shared", id: decodeURIComponent(second) };
  if (first === "memory") return { screen: "memory" };
  if (first === "address-check" && second) return { screen: "address-check", token: decodeURIComponent(second) };
  if (first === "new" && second) return { screen: "new", projectId: decodeURIComponent(second) };
  // Without a section it is the menu itself, which a wide screen shows beside the first section.
  if (first === "settings") return { screen: "settings", section: second ? ((sections.includes(second) ? second : "general") as SettingsSection) : null };
  return { screen: "new" };
}

export function routeAddress(route: Route): string {
  const parts = ((): (string | null | undefined)[] => {
    switch (route.screen) {
      case "new": return ["new", route.projectId];
      case "conversation": return ["c", route.id, route.eventId];
      case "project": return ["project", route.id];
      case "skills": return ["skills", route.id, route.projectId];
      case "connectors": return ["mcp", route.id];
      case "settings": return ["settings", route.section];
      case "memory": return ["memory"];
      case "library": return ["library", route.id];
      case "shared": return ["shared", route.id];
      case "agent": return ["agent", route.workspaceId ?? (route.projectId === undefined ? undefined : nothing), route.projectId];
      case "jobs": return ["jobs"];
      case "factory": return ["factory"];
      case "order": return ["factory", route.id];
      case "workspaces": return ["workspaces", route.id];
      case "pull": return ["pull", route.id];
      case "review": return ["review", route.id];
      case "preview": return ["preview", route.id];
      case "terminal": return ["terminal", route.id];
      case "address-check": return ["address-check", route.token];
    }
  })();
  return `#/${parts.filter((part) => typeof part === "string").map(encodeURIComponent).join("/")}`;
}

export const route = createStore<Route>({ screen: "new" });

export function followAddress(): void {
  const read = (): void => {
    const next = parseRoute(location.hash);
    const asked = askToLeave(next);
    if (!asked) return route.set(next);
    // The browser is there already. Until the person has answered, this entry of its history shows the address they are still at.
    history.replaceState(history.state, "", routeAddress(route.get()));
    void asked.then((yes) => { if (yes) goInstead(next); });
  };
  read();
  addEventListener("hashchange", read);
  // A link to where the page is already changes no address, but the reader may have moved away from the message it leads to.
  addEventListener("click", ({ target }) => { if (target instanceof Element && target.closest("a[href^='#/']")?.getAttribute("href") === location.hash) read(); });
}

export function go(next: Route): void {
  if (routeAddress(next) === location.hash) route.set(next);
  else whenLeft(askToLeave(next), () => whenSettled(() => { location.hash = routeAddress(next); }));
}

/** Like `go`, but the address left behind is not one to step back to. */
export const goInstead = (next: Route): void => whenLeft(askToLeave(next), () => whenSettled(() => location.replace(routeAddress(next))));
