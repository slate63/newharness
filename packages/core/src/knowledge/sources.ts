import type { ConversationEvent } from "@newharness/protocol";
import { asSource, plainName } from "../conversation/source.ts";
import type { Memories } from "../memory/memories.ts";
import { reliedOnMemory } from "../memory/memories.ts";
import type { Projects } from "../projects/projects.ts";
import type { FindSource } from "../tools/find.ts";
import type { UserSpaces } from "../users/space.ts";

export const knowledgeSource = (spaces: UserSpaces, projects: Projects): FindSource => ({
  kind: "knowledge", describe: "this project's reference files.",
  search: async (query, { userId, conversation, outputCap }) => {
    if (!conversation.projectId) return { ok: false, text: "This conversation is not in a project, so there are no reference files.", summary: "no project" };
    const passages = await projects.search(spaces.get(userId), conversation.projectId, query);
    let room = outputCap / 0.29 - 200;
    const shown = passages.map(({ file, heading, text }) => ({ file, text: asSource(file, `${heading ? `${heading}\n` : ""}${text}`) }))
      .filter((passage) => { room -= passage.text.length + passage.file.length + 2; return room > 0; });
    if (!shown.length) return { text: "Nothing in the reference files matches that. Try other words.", summary: `found nothing for "${query.slice(0, 60)}"` };
    return {
      text: shown.map((passage) => passage.text).join("\n\n"),
      summary: `found ${shown.length} passages for "${query.slice(0, 60)}" in ${[...new Set(shown.map((passage) => plainName(passage.file)))].join(", ")}`, detail: { sources: [...new Set(shown.map((passage) => passage.file))], projectId: conversation.projectId },
    };
  },
});
export const memorySource = (spaces: UserSpaces, memories: Memories): FindSource => ({
  kind: "memory", describe: "things remembered about the user from earlier conversations.",
  search: async (query, { userId, conversation }) => {
    const space = spaces.get(userId);
    if (!memories.enabled(space, conversation.projectId, conversation.incognito)) return { ok: false, text: "Memory is off here.", summary: "memory is off" };
    const found = await memories.search(space, query, 8);
    return { text: found.length ? found.map((memory) => `- ${memory.text} (${memory.createdAt.slice(0, 10)})`).join("\n") : "Nothing remembered matches that.", summary: `found ${found.length} memories for "${query.slice(0, 60)}"`, detail: { memory: found.length > 0 } };
  },
});

/** Which reference files a reply used: the ones it names, else the ones its searches in this turn returned. */
export function describeReply(fileNames: readonly string[], reply: { text: string; background: string; path: ConversationEvent[] }): { usedMemory?: boolean; sources?: string[] } {
  const since = reply.path.findLastIndex((event) => event.kind === "user");
  const asked = reply.path[since];
  const results = reply.path.slice(since).flatMap((event) => (event.kind === "tool" ? [event.body.detail as { sources?: string[]; memory?: boolean } | undefined] : []));
  const found = [...new Set(results.flatMap((detail) => detail?.sources ?? []))];
  const text = reply.text.toLowerCase();
  const named = fileNames.filter((name) => text.includes(plainName(name).toLowerCase()));
  const sources = named.length ? named : found.slice(0, 3);
  const usedMemory = results.some((detail) => detail?.memory) || reliedOnMemory(reply.background, asked?.kind === "user" ? asked.body.text : "", reply.text);
  return { ...(sources.length ? { sources } : {}), ...(usedMemory ? { usedMemory } : {}) };
}
