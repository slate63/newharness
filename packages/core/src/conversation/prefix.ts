import type { CommandStatus } from "@newharness/protocol";
import type { ReasoningEffort, ToolDefinition } from "@newharness/runtime";
import { kindOf, limitsServers, writableFiles, writesBlocks } from "../helpers/kinds.ts";
import { type ResolvedModel, windowSizes } from "../models/connections.ts";
import { helpersPart } from "../helpers/offer.ts";
import { placeOf } from "../workspace/engines/engine.ts";
import { sha256 } from "../storage/ids.ts";
import type { Tool } from "../tools/tool.ts";
import { toolDefinition } from "../tools/tool.ts";
import type { UserSpace } from "../users/space.ts";
import { baseInstructions, shellProtocol, type WebUse } from "./instructions.ts";
import type { PrefixBody, StoredConversation } from "./store.ts";
import { estimateTokens } from "./tokens.ts";

/** A named part of the prefix or of the background message, contributed by one feature. `outside` says that it holds text the person did not write. */
export type PrefixPart = { name: string; text: string; outside?: boolean; /** What it lists, each with its own piece of the text. */ items?: { name: string; text: string }[]; /** The project whose files it holds. */ projectId?: string };
export type PrefixInput = {
  space: UserSpace; conversation: StoredConversation; /** The message it is built for. */ firstMessage: string; model: ResolvedModel; window: number; userInstructions: string; outsideInstructions: boolean; tools: Tool[];
  /** Instruction files, skill catalogue and the like, in order. */
  parts: PrefixPart[];
  background: PrefixPart[];
  protocol: "tools" | "shell";
  /** Where its commands run. */
  commands: CommandStatus;
};

/** Parts that list what happens to be available. A change in them waits for the next prefix. */
const serverParts = ["Connector schemas", "Connected services", "MCP servers of this workspace"];
const availability = new Set(["Skill catalogue", helpersPart, ...serverParts]);

/** Whether definitions say how to open web pages. */
export const offersWeb = (definitions: readonly ToolDefinition[]): boolean => definitions.some(({ function: { name, description } }) => name === "read" && description.includes("/web/3"));
function webUse(definitions: readonly ToolDefinition[]): WebUse {
  const find = definitions.find((definition) => definition.function.name === "find")?.function.parameters as { properties?: { kind?: { enum?: string[] } } } | undefined;
  return find?.properties?.kind?.enum?.includes("web") ? "search" : offersWeb(definitions) ? "pages" : "none";
}

/** Which instructions a prefix was built from. */
export const instructionsHash = (conversation: StoredConversation, userInstructions: string, parts: readonly PrefixPart[] = []): string =>
  sha256(JSON.stringify([userInstructions, conversation.instructions, parts.filter((part) => !availability.has(part.name)).map((part) => part.text)]));

export function buildPrefix(input: PrefixInput): PrefixBody {
  const { conversation, model, tools } = input;
  const shell = input.protocol === "shell";
  const definitions = shell ? [] : tools.map((tool) => toolDefinition(tool, conversation, input.space, input.firstMessage));
  // Without tool calls a helper has only commands, so it is not told of edit and the rest.
  const helperTools = conversation.helper ? (shell ? ["run"] : (kindOf(conversation.helper)?.tools ?? [])) : undefined;
  // The instructions of a helper that reaches only some MCP servers name those. The others are not there for it.
  const parts = limitsServers(conversation) ? input.parts.filter((part) => !serverParts.includes(part.name)) : input.parts;
  const sections: PrefixPart[] = [
    { name: "Base instructions", text: baseInstructions(conversation.kind, helperTools, webUse(definitions), input.commands.engine) },
    ...(input.userInstructions.trim() ? [{ name: "Your instructions", text: `# The user's standing instructions\n\n${input.userInstructions.trim()}` }] : []),
    ...(conversation.instructions.trim() ? [{ name: "Conversation instructions", text: `# Instructions for this conversation\n\n${conversation.instructions.trim()}` }] : []),
    // Without tool calls a skill cannot be activated by name, so its catalogue would only take up room.
    ...parts.filter((part) => (!shell || part.name !== "Skill catalogue") && (definitions.length > 0 || part.name !== helpersPart)),
    ...(shell ? [{ name: "Command protocol", text: shellProtocol(writesBlocks(conversation) ? "block" : writableFiles(conversation) ? "none" : "commands") }] : []),
  ];
  const size = (text: string) => estimateTokens(text, model.ref.model);
  const measure = ({ name, text, items, projectId }: PrefixPart) => ({ name, tokens: size(text), ...(projectId ? { projectId } : {}), ...(items ? { items: items.map((item) => ({ name: item.name, tokens: size(item.text) })) } : {}) });
  const background = input.background.map((part) => part.text).join("\n\n");
  return {
    system: sections.map((section) => section.text).join("\n\n"), tools: definitions, background,
    sampling: model.info.sampling, resendReasoning: model.resendReasoning, window: input.window, askedWindow: windowSizes[conversation.window], effort: conversation.effort as ReasoningEffort,
    instructionsHash: instructionsHash(conversation, input.userInstructions, input.parts), vision: model.info.vision, commandsFrom: placeOf(input.commands),
    ...(!shell && model.info.tools === false ? { describeCalls: true } : {}),
    parts: [
      ...sections.map(measure),
      { name: "Tool definitions", tokens: definitions.length ? estimateTokens(JSON.stringify(definitions), model.ref.model) : 0 },
      ...input.background.map(measure),
    ].filter((part) => part.tokens > 0),
    ...(input.outsideInstructions || [...parts, ...input.background].some((part) => part.outside) ? { outside: true } : {}),
  };
}
