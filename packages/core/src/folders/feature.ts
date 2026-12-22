import { notFound } from "../errors.ts";
import type { FeatureModule } from "../feature.ts";
import type { Handlers } from "../server/services.ts";
import { OfferedFolders } from "./offered.ts";

export const foldersFeature: FeatureModule = {
  name: "folders",
  create: ({ accounts, bus, config, db }) => {
    const offered = new OfferedFolders({ db, root: config.offeredDir, ownPlaces: config.ownPlaces });
    /** Members hear of it only when it concerns them. */
    const changed = (people: readonly string[]) => {
      const administrators = accounts.users().filter((user) => user.role === "administrator").map((user) => user.id);
      for (const userId of new Set([...administrators, ...people])) bus.toUser(userId, { type: "folders.changed" });
    };
    const handlers: Handlers = {
      "folders.list": { administrator: true, run: () => ({ place: config.offeredDir, ...offered.list() }) },
      "folders.save": {
        administrator: true, sensitive: true,
        run: (input, { user }) => {
          for (const id of input.people) if (!accounts.user(id)) throw notFound("account");
          const before = offered.people(input.name);
          const saved = offered.save(input);
          if (saved.people.length) accounts.audit(user.username, "offered a folder", `${saved.name}, ${saved.writable ? "may change" : "read only"}, ${saved.people.length} people`);
          else if (before.length) accounts.audit(user.username, "stopped offering a folder", saved.name);
          if (before.length || saved.people.length) changed([...before, ...saved.people]);
          return saved;
        },
      },
      "folders.mine": { run: (_params, { user }) => offered.mine(user.id).map(({ name, writable, problem }) => ({ name, writable, problem, workspaceId: null })) },
    };
    return {
      handlers,
      start: () => { for (const name of offered.stopOwn()) config.log(`Offered folder ${name}: switched off, because it overlaps the server's own data`); },
      remove: (userId) => { if (offered.removePerson(userId)) changed([]); },
    };
  },
};
