import { markWebText } from "../conversation/web-text.ts";
import type { FeatureModule } from "../feature.ts";
import { placeOn } from "../jobs/jobs.ts";
import { privateSources } from "../permissions/private-material.ts";
import { memoryChanged } from "../server/knowledge-handlers.ts";
import type { Handlers, Services } from "../server/services.ts";
import type { UserSpace } from "../users/space.ts";
import { chooseModel } from "./choice.ts";
import { isServerNamed } from "./kinds.ts";
import { helpersOf, OwnHelpers, provideHelpers } from "./own.ts";
import { provideParts, provideSources, runOneOf } from "./run-one.ts";

const changed = (s: Services, space: UserSpace) => s.bus.toUser(space.id, { type: "helpers.changed" });
const handlers: Handlers = {
  "helpers.list": { run: async (place, { space }, s) => { await helpersOf(s).prepare(space, place); return helpersOf(s).list(space, place); } },
  "helpers.read": { run: ({ id }, { space }, s) => helpersOf(s).read(space, id) },
  "helpers.save": { run: (given, { space }, s) => { const helper = helpersOf(s).save(space, given); changed(s, space); return helper; } },
  "helpers.update": { run: (change, { space }, s) => { const helper = helpersOf(s).update(space, change); changed(s, space); return helper; } },
  "helpers.delete": { run: ({ id }, { space }, s) => { helpersOf(s).delete(space, id); changed(s, space); memoryChanged(s, space); return {}; } },
};

export const helpersFeature: FeatureModule = {
  name: "helpers",
  create: (services) => {
    provideSources(services, (space, conversationId, without) => privateSources(services, space, conversationId, without));
    provideHelpers(services, new OwnHelpers(services));
    provideParts(services, {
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
    return {
      handlers,
      // Notes that were written after reading the web can lead the helper as the page did.
      hooks: { recorded: (space, id, event) => { if (event.kind === "user" && space.conversation(id).helper?.own?.notesFrom === "web") markWebText(services, space, id); } },
    };
  },
};
