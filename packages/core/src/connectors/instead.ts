import type { ConnectorDraft } from "@newharness/protocol";
import type { PackageRun } from "./config.ts";
import { services } from "./services.ts";

type Instead = NonNullable<ConnectorDraft["instead"]>;

/** Programs whose work an entry of the list of services does. */
const byService: Record<string, string> = {
  "@modelcontextprotocol/server-github": "github", "@modelcontextprotocol/server-gitlab": "gitlab", "@modelcontextprotocol/server-slack": "slack", "@modelcontextprotocol/server-gdrive": "google-drive",
  "@notionhq/notion-mcp-server": "notion", "@sentry/mcp-server": "sentry", "@upstash/context7-mcp": "context7",
};
const web = "NewHarness can open and search web pages itself. Ask the administrator to switch it on.";
const notNeeded = "This is not needed here.";
const elsewhere = "It can run on another computer and be added here by its address.";
const bySentence: Record<string, string> = {
  "@modelcontextprotocol/server-filesystem": "Use a workspace for files on the server, or connect an account with files.",
  "mcp-server-fetch": web, "@modelcontextprotocol/server-brave-search": web,
  "mcp-server-git": "Agent work can use git in a workspace.", "@modelcontextprotocol/server-memory": "NewHarness has a memory of its own.",
  "mcp-server-time": notNeeded, "@modelcontextprotocol/server-sequential-thinking": notNeeded,
  "@playwright/mcp": elsewhere, "chrome-devtools-mcp": elsewhere, "@modelcontextprotocol/server-postgres": elsewhere,
};

/** The name of a package without the version or the extras that can follow it. */
export const packageName = (name: string): string => name.replace(/(?<=.)[@=<>~!^[].*$/, "");

/** What does the work of a known program without running one. The names are compared as they are, so a wrong one only means that nothing is said. */
export function insteadOf(run: Pick<PackageRun, "name">): Instead | null {
  const name = packageName(run.name);
  const service = Object.hasOwn(byService, name) && services.find(({ id }) => id === byService[name]);
  if (service) return { serviceId: service.id, text: `${service.name} can be connected without a program.` };
  return Object.hasOwn(bySentence, name) ? { serviceId: null, text: bySentence[name] as string } : null;
}
