/** What MCP servers are called in the names of their tools and prompts. Used by the core and by the interface, so that both say the same. */

export const serverSlug = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

export type NamedServer = { id: string; name: string; /** The workspace whose file named it, if one did. */ workspaceId?: string | null | undefined; /** The plugin that brought it, if one did. */ plugin?: { id: string } | undefined };
/** Whether a conversation of this workspace, or of none, has this server. */
export const isServerOf = ({ workspaceId }: Pick<NamedServer, "workspaceId">, conversationWorkspaceId: string | null | undefined): boolean => !workspaceId || workspaceId === conversationWorkspaceId;

/**
 * The servers that a conversation of this workspace has, each with what its tools and prompts begin with. One of the workspace gives way to
 * one of the person that has its name: it is called `<name>-project`, or `<name>-project-2` when that is taken as well. One of a plugin gives
 * way in the same manner, as `<name>-plugin`.
 */
export function serverNames(servers: readonly NamedServer[], workspaceId: string | null | undefined): Map<string, string> {
  const names = new Map<string, string>();
  const taken = new Set<string>();
  const give = (id: string, name: string) => { names.set(id, name); taken.add(name); };
  for (const { id, name, workspaceId: from, plugin } of servers) if (!from && !plugin) give(id, serverSlug(name));
  const giveFree = (id: string, name: string, ending: string) => {
    let free = `${name}-${ending}`;
    for (let count = 2; taken.has(free); count++) free = `${name}-${ending}-${count}`;
    give(id, free);
  };
  for (const { id, name: written, plugin } of servers) {
    if (!plugin) continue;
    const name = serverSlug(written);
    if (taken.has(name)) giveFree(id, name, "plugin"); else give(id, name);
  }
  const later: { id: string; name: string }[] = [];
  for (const server of servers) {
    if (!server.workspaceId || !isServerOf(server, workspaceId)) continue;
    const name = serverSlug(server.name);
    if (taken.has(name)) later.push({ id: server.id, name }); else give(server.id, name);
  }
  for (const { id, name } of later) giveFree(id, name, "project");
  return names;
}
