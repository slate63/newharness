import { notFound, UserError } from "../errors.ts";
import type { FeatureModule } from "../feature.ts";
import { devicesOf } from "../devices/devices.ts";
import { rootOf } from "../online/root.ts";
import type { Handlers } from "../server/services.ts";
import type { UserSpace } from "../users/space.ts";
import { enginesOf } from "../workspace/engines/engines.ts";
import { provideHeld } from "./held.ts";
import { OfferedFolders } from "./offered.ts";
import { TemporaryNotes } from "./temporary.ts";
import { FolderTurns } from "./turns.ts";

/** What the model is told of such a folder, once, at the beginning. */
const aboutFolder = "The workspace is a folder the user also uses with other programs. Files can change between your calls. Change only what was asked for.";

export const foldersFeature: FeatureModule = {
  name: "folders",
  create: (services) => {
    const { accounts, bus, config, db, engine, spaces, workspaceManager, workspaces } = services;
    const offered = new OfferedFolders({ db, root: config.offeredDir, ownPlaces: config.ownPlaces });
    const notes = new TemporaryNotes(config.dataDir, config.offeredDir);
    workspaceManager.offered = offered;
    workspaceManager.temporaryIn = (folder, path, there) => notes.note(folder, path, there);
    const isOffered = (space: UserSpace, id: string | null): id is string => id !== null && workspaceManager.has(space, id) && workspaceManager.offeredName(space, id) !== undefined;
    const isHeld = (space: UserSpace, id: string | null): id is string => id !== null && workspaceManager.heldOf(space, id) !== undefined;
    workspaces.agentRoot = (space, { workspaceId }) => (isOffered(space, workspaceId) ? workspaceManager.rootFor(space, workspaceId) : isHeld(space, workspaceId) ? null : undefined);
    // Folders on people's own computers.
    const held = provideHeld(services);
    const devices = devicesOf(services);
    workspaceManager.held = held;
    workspaces.held = (space, conversation, own) => held.forConversation(space, conversation, own);
    enginesOf(services).set("held", held.source());
    devices.onFolders((deviceId, folders) => {
      const owner = devices.ownerOf(deviceId);
      if (owner !== undefined && accounts.user(owner)) held.update(spaces.get(owner), deviceId, folders);
    });
    devices.onMoved((deviceId) => { const owner = devices.ownerOf(deviceId); if (owner !== undefined && accounts.user(owner)) held.tell(spaces.get(owner), deviceId); });
    devices.onPerson((deviceId) => { held.questions.personMoved(deviceId); });
    // It has no owner any more, so whoever has a folder on it is looked for.
    devices.onGone((deviceId) => { for (const { id } of accounts.users()) held.tell(spaces.get(id), deviceId); });
    workspaceManager.onDelete(async (space, id) => { held.removed(space, id); });
    spaces.onDeleted.push((_space, conversationId) => { held.forget(conversationId); });
    // Each run of a conversation counts its steps in an object of its own, which tells it from the next.
    const turns = new FolderTurns((id) => engine.turnsOf(id));
    workspaces.takeTurn = async (space, { id, workspaceId }, signal, say) => {
      const name = isOffered(space, workspaceId) ? workspaceManager.offeredName(space, workspaceId) : undefined;
      if (name === undefined) return;
      const came = await turns.take(name, rootOf(space, id), signal, () => say("Other work is changing files here. This waits until it has finished."));
      if (!came) throw new UserError("unavailable", "Other work is still changing files in this folder, so nothing was changed. Tell the user, and try again later.");
    };
    /** Ends what a person's conversations still have running in a folder, or in all of them. */
    const endWork = async (userId: string, name?: string): Promise<void> => {
      if (!accounts.user(userId)) return;
      const space = spaces.get(userId);
      const theirs = [...space.conversations.all(), ...space.incognitoConversations()].filter(({ workspaceId }) => isOffered(space, workspaceId) && (name === undefined || workspaceManager.offeredName(space, workspaceId) === name));
      await Promise.all(theirs.map(({ id }) => workspaces.close(id)));
    };
    /** Members hear of it only when it concerns them. */
    const changed = (people: readonly string[]) => {
      const administrators = accounts.users().filter((user) => user.role === "administrator").map((user) => user.id);
      for (const userId of new Set([...administrators, ...people])) bus.toUser(userId, { type: "folders.changed" });
    };
    const handlers: Handlers = {
      "folders.list": { administrator: true, run: () => ({ place: config.offeredDir, ...offered.list() }) },
      "folders.save": {
        administrator: true, sensitive: true,
        run: async (input, { user }) => {
          for (const id of input.people) if (!accounts.user(id)) throw notFound("account");
          const before = offered.people(input.name);
          const saved = offered.save(input);
          if (saved.people.length) accounts.audit(user.username, "offered a folder", `${saved.name}, ${saved.writable ? "may change" : "read only"}, ${saved.people.length} people`);
          else if (before.length) accounts.audit(user.username, "stopped offering a folder", saved.name);
          if (before.length || saved.people.length) changed([...before, ...saved.people]);
          await Promise.all(before.filter((id) => !saved.people.includes(id)).map((id) => endWork(id, saved.name)));
          return saved;
        },
      },
      "folders.mine": { run: (_params, { user, space }) => offered.mine(user.id).map(({ name, writable, problem }) => ({ name, writable, problem, workspaceId: workspaceManager.offeredId(space, name) ?? null })) },
    };
    return {
      handlers,
      hooks: { prefixParts: async (space, { workspaceId }) => (isOffered(space, workspaceId) || isHeld(space, workspaceId) ? [{ name: "Folder", text: aboutFolder }] : []) },
      start: () => {
        for (const name of offered.stopOwn()) config.log(`Offered folder ${name}: switched off, because it overlaps the server's own data`);
        notes.clear();
      },
      remove: async (userId) => {
        await endWork(userId);
        if (offered.removePerson(userId)) changed([]);
      },
    };
  },
};
