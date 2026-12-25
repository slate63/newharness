import { type Connector, type Conversation, isServerOf, serverNames, type OwnHelper, type Skill } from "@newharness/protocol";
import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { argumentHint, promptCommand } from "../connectors/form.ts";
import { useCommandsProblem } from "../skills/facts.tsx";
import { chosenSkill, slashQuery, startable } from "../skills/slash.ts";
import { call } from "../state/calls.ts";
import { connectors, useResources, type Resource } from "../state/connectors.ts";
import { conversations, loadArchive } from "../state/conversations.ts";
import { addSources, changeDraft } from "../state/drafts.ts";
import { useSkillList } from "../state/skills.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { formatWhen } from "../ui/format.ts";
import { chatCommand, chatCommands, type ChatCommand } from "./chat-command.ts";
import { chatsNamed, mentionAt, rankByName, replaceMention, withoutMention } from "./composer-tokens.ts";
import { firstGoal } from "./goal-command.ts";
import { chatLink } from "./past-chats.tsx";

const noSkills: Skill[] = [];
const noConnectors: Connector[] = [];
const noResources: Resource[] = [];
const noFiles: string[] = [];
const noChats: Conversation[] = [];
const noHelpers: OwnHelper[] = [];

/** One line of the menu. `mark` is what was typed to open it. */
type Entry = { key: string; name: string; description: string; hint: string; choose: () => void };
export type ComposerMenu = { open: boolean; mark: "/" | "@"; found: Entry[]; index: number; empty: string; onKey: (event: KeyboardEvent) => boolean; pickedHint: string; command: ChatCommand | null; /** The condition that a new conversation begins with. */ goal: string | null; /** Why what is typed cannot be sent. */ refusal: string | null };

/**
 * The list above the message box: `/` at the start of a message for skills, prompts and helpers, `@` anywhere for workspace files, things connectors offer and earlier chats.
 * The focus stays in the message box, which announces the highlighted line.
 */
export function useComposerMenu({ draftId, incognito, projectId, workspaceId, text, caret, mayAttach, agent = false, inConversation = false }: { /** Agent work, also while its workspace is still to be made. */ agent?: boolean; inConversation?: boolean; draftId: string; incognito: boolean; projectId: string | null; workspaceId: string | null; text: string; caret: number; mayAttach: boolean }): ComposerMenu {
  const skills = useSkillList(projectId) ?? noSkills;
  const list = useStore(connectors, (state) => state.list) ?? noConnectors;
  // The server says what a conversation has, so this shows no more and under the same names.
  const ready = useMemo(() => list.filter((each) => each.enabled && each.state === "ready" && isServerOf(each, workspaceId)), [list, workspaceId]);
  const names = useMemo(() => serverNames(list, workspaceId), [list, workspaceId]);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [position, setPosition] = useState({ token: "", index: 0 });

  const command = slashQuery(text);
  const offersResources = mayAttach && ready.length > 0;
  const mention = command === null ? mentionAt(text, caret) : null;
  const resources = useResources(mention !== null && offersResources);
  const attachable = offersResources ? (resources ?? noResources).filter(({ connectorId }) => ready.some(({ id }) => id === connectorId)) : noResources;
  const files = useWorkspaceFiles(workspaceId, mention?.query ?? null);
  const chats = useChats(mention?.query ?? null, { draftId, incognito, projectId });
  const known = useHelpers(agent && command !== null, projectId, workspaceId);
  const helpers = agent ? known : noHelpers;
  const mark = mention ? "@" : "/";
  const token = `${mark}${command ?? mention?.query ?? ""}`;

  const commands = useMemo((): Entry[] => {
    const write = (name: string) => (): void => changeDraft(draftId, (draft) => ({ ...draft, text: `/${name} ` }));
    const offered = [
      ...startable(skills).map((skill) => ({ key: skill.id, name: skill.name, description: skill.description, hint: skill.argumentHint, choose: write(skill.name) })),
      ...ready.flatMap((connector) => connector.prompts.map((prompt) => {
        const name = promptCommand((connector.workspaceId && names.get(connector.id)) || connector.name, prompt.name);
        return { key: `${connector.id}:${prompt.name}`, name, description: prompt.description || strings.connectors.promptMenu(connector.name), hint: argumentHint(prompt.arguments), choose: write(name) };
      })),
      ...helpers.map(({ id, name, description }) => ({ key: `helper ${id}`, name: `helper:${name}`, description, hint: strings.agent.helperTask, choose: write(`helper:${name}`) })),
    ];
    // Not a command about the conversation: it is sent as a message, and the server reads it.
    if (!offered.some((entry) => entry.name === "swarm")) offered.push({ key: "swarm", name: "swarm", description: strings.agent.swarmCommand, hint: strings.agent.swarmHint, choose: write("swarm") });
    const about = { compact: { description: strings.context.command, hint: strings.context.commandHint }, context: { description: strings.context.show, hint: "" }, goal: { description: strings.goal.command, hint: inConversation ? strings.goal.commandHint : strings.goal.newHint }, review: { description: strings.reviews.command, hint: strings.reviews.commandHint } };
    // A review is for agent work, so a chat does not offer it. Typed there all the same, it is answered and not sent.
    return [...offered, ...chatCommands.filter((name) => (inConversation || name === "goal") && (agent || name !== "review") && !offered.some((entry) => entry.name === name)).map((name) => ({ key: `chat ${name}`, name, ...about[name], choose: write(name) }))];
  }, [skills, ready, names, helpers, draftId, inConversation, agent]);

  let found: Entry[] = [];
  if (command !== null) found = rankByName(commands, command);
  else if (mention) {
    const paths = files.map((path) => ({
      key: `file ${path}`, name: path, hint: "", description: strings.agent.workspaceFile,
      // A path is enough: the assistant reads the file itself when it needs it.
      choose: () => changeDraft(draftId, (draft) => ({ ...draft, text: replaceMention(draft.text, mention, path) })),
    }));
    found = [...paths, ...rankByName(attachable, mention.query).slice(0, 50).map((resource) => ({
      key: `${resource.connectorId} ${resource.uri}`, name: resource.name || resource.uri, hint: resource.connector, description: resource.description || resource.uri,
      choose: () => {
        changeDraft(draftId, (draft) => ({ ...draft, text: withoutMention(draft.text, mention) }));
        addSources(draftId, [{ name: resource.name || resource.uri, source: { type: "resource", connectorId: resource.connectorId, uri: resource.uri } }]);
      },
    })), ...chats.map((chat) => ({
      key: `chat ${chat.id}`, name: chat.title || strings.menu.untitled, hint: "", description: strings.chats.earlier(formatWhen(chat.updatedAt)),
      // The server gives its text along with the message.
      choose: () => changeDraft(draftId, (draft) => ({ ...draft, text: replaceMention(draft.text, mention, chatLink(chat.id, chat.title)) })),
    }))];
  }
  // Where there is nothing else to choose from, a word that begins with `@` is just a word.
  const open = (command !== null ? commands.length > 0 : mention !== null && (offersResources || workspaceId !== null || found.length > 0)) && dismissed !== text;
  // Typing another letter starts again from the best match.
  const index = position.token === token ? Math.min(position.index, Math.max(0, found.length - 1)) : 0;

  /** Returns true when the key was for the menu. */
  const onKey = (event: KeyboardEvent): boolean => {
    if (!open || event.nativeEvent.isComposing) return false;
    const move = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    const chosen = found[index];
    // A command about the conversation that is typed in full runs at once.
    if (event.key === "Enter" && !event.shiftKey && chosen?.key === `chat ${command}`) return false;
    if (move !== 0 && found.length > 0) setPosition({ token, index: (index + move + found.length) % found.length });
    else if (event.key === "Escape") setDismissed(text);
    else if (chosen && !event.shiftKey && (event.key === "Enter" || event.key === "Tab")) chosen.choose();
    else return false;
    event.preventDefault();
    return true;
  };
  const typed = chatCommand(text, commands.filter((entry) => !entry.key.startsWith("chat ")).map((entry) => entry.name));
  const words = strings.connectors;
  const empty = mark === "/" ? strings.skills.noMatch : !offersResources ? strings.agent.noFile : resources === null ? words.resourcesLoading : attachable.length === 0 ? words.noResources : words.noResourceHits;
  return { open, mark, found, index, empty, onKey, pickedHint: hintFor(text, skills, commands), command: inConversation ? typed : null, ...firstGoal(inConversation ? null : typed) };
}

/** Files of the workspace whose path fits what is being typed. The last answer stays until the next one is there. */
function useWorkspaceFiles(workspaceId: string | null, query: string | null): string[] {
  const [found, setFound] = useState<string[]>([]);
  useEffect(() => {
    if (workspaceId === null || query === null) return;
    let wanted = true;
    const timer = setTimeout(() => {
      call("workspaces.findFiles", { id: workspaceId, query }).then((paths) => wanted && setFound(paths.slice(0, 50)), () => wanted && setFound([]));
    }, 120);
    return () => {
      wanted = false;
      clearTimeout(timer);
    };
  }, [workspaceId, query]);
  return workspaceId === null ? noFiles : found;
}

/** The helpers that agent work here can use, asked for each time the menu opens. The last answer stays until the next one is there. */
function useHelpers(open: boolean, projectId: string | null, workspaceId: string | null): OwnHelper[] {
  const [found, setFound] = useState<{ place: string; helpers: OwnHelper[] }>({ place: "", helpers: noHelpers });
  const place = `${projectId ?? ""} ${workspaceId ?? ""}`;
  useEffect(() => {
    if (!open) return;
    let wanted = true;
    const take = (helpers: OwnHelper[]) => { if (wanted) setFound({ place, helpers }); };
    call("helpers.list", { projectId, workspaceId }).then((all) => take(all.filter((helper) => helper.enabled && helper.shadowedBy === null)), () => take(noHelpers));
    return () => { wanted = false; };
  }, [open, projectId, workspaceId, place]);
  return found.place === place ? found.helpers : noHelpers;
}

/** The person's chats whose title fits what is being typed. The server decides in the end which one may be given. */
function useChats(query: string | null, { draftId, incognito, projectId }: { draftId: string; incognito: boolean; projectId: string | null }): Conversation[] {
  const { byId, archiveLoaded } = useStore(conversations);
  const wanted = query !== null && !incognito;
  useEffect(() => { if (wanted && !archiveLoaded) loadArchive().catch(() => undefined /* the others are still there */); }, [wanted, archiveLoaded]);
  return useMemo(() => (query === null || !wanted ? noChats : chatsNamed(Object.values(byId).filter((chat) => chat.id !== draftId && !chat.incognito && chat.projectId === projectId), query)), [byId, wanted, query, draftId, projectId]);
}

/** What a chosen command still takes, shown until something is typed after its name. */
function hintFor(text: string, skills: Skill[], commands: Entry[]): string {
  const picked = chosenSkill(skills, text);
  if (picked) return picked.bare ? picked.skill.argumentHint : "";
  const name = /^\/([\w:-]+)\s+$/.exec(text)?.[1];
  return commands.find((entry) => entry.name === name)?.hint ?? "";
}

const optionId = (id: string, index: number): string => `${id}-${index}`;

export function menuAttributes(id: string, { open, found, index }: ComposerMenu) {
  return open ? { "aria-haspopup": "listbox" as const, "aria-autocomplete": "list" as const, "aria-controls": id, "aria-activedescendant": found.length > 0 ? optionId(id, index) : undefined } : {};
}

export function ComposerMenuList({ id, menu }: { id: string; menu: ComposerMenu }) {
  const noCommands = useCommandsProblem();
  const { open, mark, found, index, empty, pickedHint } = menu;
  if (!open) return pickedHint ? <p className="slash-hint">{strings.skills.argumentHint}: <code>{pickedHint}</code></p> : null;
  return (
    <div className="slash">
      <ul id={id} role="listbox" aria-label={mark === "/" ? strings.skills.menu : strings.agent.mentionMenu}>
        {found.map((entry, at) => (
          <li
            key={entry.key} id={optionId(id, at)} role="option" aria-selected={at === index} ref={(element) => { if (at === index) element?.scrollIntoView({ block: "nearest" }); }}
            // Pressing must not take the focus from the message box.
            onMouseDown={(event) => event.preventDefault()} onClick={entry.choose}
          >
            <span className="slash-name">{mark === "/" && "/"}{entry.name}{entry.hint && <code>{entry.hint}</code>}</span>
            <small>{entry.description}</small>
          </li>
        ))}
      </ul>
      {found.length === 0 && <p className="empty" role="status">{empty}</p>}
      {mark === "/" && noCommands && <p className="slash-note">{noCommands}</p>}
    </div>
  );
}
