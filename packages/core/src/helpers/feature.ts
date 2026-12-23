import { markWebText } from "../conversation/web-text.ts";
import type { FeatureModule } from "../feature.ts";
import { placeOn } from "../jobs/jobs.ts";
import { privateSources } from "../permissions/private-material.ts";
import { memoryChanged } from "../server/knowledge-handlers.ts";
import type { Handlers, Services } from "../server/services.ts";
import type { UserSpace } from "../users/space.ts";
import { chooseModel } from "./choice.ts";
import { isServerNamed } from "./kinds.ts";
import { copyOf, helperPart, helperTokens, offeredHelpers } from "./offer.ts";
import { helpersOf, OwnHelpers, provideHelpers } from "./own.ts";
import { provideParts, provideSources, runOneOf } from "./run-one.ts";
import { tryChoice } from "./try-choice.ts";

const changed = (s: Services, space: UserSpace) => s.bus.toUser(space.id, { type: "helpers.changed" });
const handlers: Handlers = {
  "helpers.list": { run: async (place, { space }, s) => { await helpersOf(s).prepare(space, place); return helpersOf(s).list(space, place); } },
  "helpers.read": { run: ({ id }, { space }, s) => helpersOf(s).read(space, id) },
  "helpers.save": { run: (given, { space }, s) => { const helper = helpersOf(s).save(space, given); changed(s, space); return helper; } },
  "helpers.update": { run: (change, { space }, s) => { const helper = helpersOf(s).update(space, change); changed(s, space); return helper; } },
  "helpers.delete": { run: ({ id }, { space }, s) => { helpersOf(s).delete(space, id); changed(s, space); memoryChanged(s, space); return {}; } },
  "helpers.tryChoice": { run: (asked, { user, space }, s) => tryChoice(s, user, space, asked) },
};

export const helpersFeature: FeatureModule = {
  name: "helpers",
  create: (services) => {
    provideSources(services, (space, conversationId, without) => privateSources(services, space, conversationId, without));
    provideHelpers(services, new OwnHelpers(services));
    provideParts(services, {
      own: (space, conversation, name) => {
        const found = helpersOf(services).find(space, conversation, name);
        return found && copyOf(found);
      },
      prepare: (space, conversation) => helpersOf(services).prepare(space, conversation),
      names: (space, conversation) => helpersOf(services).usable(space, conversation).map(({ name }) => name),
      offered: (...asked) => offeredHelpers(services, ...asked).map(({ name }) => name),
      chooseModel: (userId, named) => chooseModel(services.connections, userId, named),
      place: placeOn(services.connections),
      loadSkills: (...asked) => services.skills.forHelper(...asked),
      absentServers: async (space, conversation) => {
        const tools = await services.connectors.tools(space.id, conversation.workspaceId);
        return (conversation.helper?.own?.servers ?? []).filter((name) => !tools.some((tool) => isServerNamed(name, tool)));
      },
    });
    services.skills.apart = runOneOf(services);
    services.skills.chooseModel = (userId, named) => chooseModel(services.connections, userId, named);
    services.skills.taken = (...asked) => helperTokens(services, ...asked);
    return {
      handlers,
      hooks: {
        prefixParts: (...asked) => helperPart(services, ...asked),
        // Notes that were written after reading the web can lead the helper as the page did.
        recorded: (space, id, event) => { if (event.kind === "user" && space.conversation(id).helper?.own?.notesFrom === "web") markWebText(services, space, id); },
      },
    };
  },
};
