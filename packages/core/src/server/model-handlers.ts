import { isPrivateAddress } from "@newharness/nethelper";
import { type Connection, type ConnectionModel, ServerSettings } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import { hostPort, normaliseAddress } from "../models/connections.ts";
import { readServerSettings, writeServerSettings } from "../storage/settings.ts";
import type { Caller, Handlers, Services } from "./services.ts";

const own = (s: Services, caller: Caller, id: string) => {
  const connection = s.connections.get(caller.user.id, id);
  if (connection.scope === "shared" && caller.user.role !== "administrator") throw new UserError("refused", "Only an administrator can change a shared connection.");
  return connection;
};
/** A name that is plainly local: an address, a single word, or a home-network suffix. Others are checked when they resolve. */
export const looksPrivate = (hostname: string) => /^[\d.]+$|:/.test(hostname) ? isPrivateAddress(hostname.replace(/^\[|\]$/g, "")) : !hostname.includes(".") || /\.(local|internal|lan|home|localhost)$/i.test(hostname);

const changed = (s: Services, caller: Caller, shared: boolean) => {
  if (shared) s.bus.toEveryone({ type: "models.changed" }); else s.bus.toUser(caller.user.id, { type: "models.changed" });
};

/** What a model with this role has to do. */
export const purposeOfRole = (role: string): ConnectionModel["purpose"] => (role === "embedding" || role === "transcription" || role === "speech" ? role : "chat");
const kindsOfModel: Record<ConnectionModel["purpose"], [is: string, needs: string]> = {
  chat: ["is a chat model", "one that can chat"], embedding: ["is an embedding model", "an embedding model"], transcription: ["turns speech into text", "one that turns speech into text"], speech: ["reads text aloud", "one that reads text aloud"],
};
/** Why a model cannot be used for this, to follow its name. Nothing when it can, or when it is not on the connection's list. */
export function unfit(connection: Connection, model: string, purpose: ConnectionModel["purpose"]): string | undefined {
  const known = connection.models.find((each) => each.id === model);
  if (known && known.purpose !== purpose) return `${kindsOfModel[known.purpose][0]}, and this needs ${kindsOfModel[purpose][1]}`;
  return connection.enabled ? undefined : `is on the connection "${connection.name}", which is switched off`;
}

/** Whether a member may use this address for a model connection of their own. */
export const memberMayUse = ({ allowedPrivate, hostList }: ServerSettings, url: URL): boolean => [url.hostname, hostPort(url)].some((entry) => allowedPrivate.includes(entry))
  || (!looksPrivate(url.hostname) && hostList.some((entry) => entry === url.hostname || entry === hostPort(url) || (entry.startsWith("*.") && url.hostname.endsWith(entry.slice(1)))));

export const modelHandlers: Handlers = {
  "models.connections": { run: (_p, { user }, s) => s.connections.list(user.id) },
  "models.saveConnection": {
    sensitive: true,
    run: async (input, caller, s) => {
      const { user } = caller;
      if (input.scope === "shared" && user.role !== "administrator") throw new UserError("refused", "Only an administrator can add a shared connection.");
      if (input.scope === "personal" && !s.features.has("personal-connections")) throw new UserError("unavailable", "Personal connections are not available yet.");
      if (input.id) own(s, caller, input.id);
      // The program's own address, where one is named, is reached like the connection's, so the same rules hold for it.
      const program = input.custom?.programAddress?.trim();
      const urls = [normaliseAddress(input.address), ...(program ? [normaliseAddress(program)] : [])];
      const settings = readServerSettings(s.db);
      const opens = urls.filter((url) => looksPrivate(url.hostname) && ![url.hostname, hostPort(url)].some((entry) => settings.allowedPrivate.includes(entry)));
      const allowedPrivate = [...new Set([...settings.allowedPrivate, ...opens.map(hostPort)])];
      for (const url of urls) {
        if (opens.includes(url)) {
          if (user.role !== "administrator") throw new UserError("refused", `${url.hostname} is on this server's private network. Ask the administrator to list it as allowed.`);
          if (!input.allowPrivate) throw new UserError("refused", `${url.hostname} is a private address. Tick "allow this private address" to let the server reach it.`);
        } else if (input.scope === "personal" && !memberMayUse(settings, url)) {
          throw new UserError("refused", `${url.hostname} is not on the administrator's list of hosts. Ask them to add it.`);
        }
      }
      // Looked at before the save, so that a connection is never saved without its address.
      if (opens.length && !ServerSettings.shape.allowedPrivate.safeParse(allowedPrivate).success) throw new UserError("invalid", "The list of allowed private addresses is full, or this address is too long for it. Remove one you no longer need first.");
      const saved = s.connections.save(user.id, input.scope, input);
      // Only now, because a connection that cannot be saved must not leave its address open.
      if (opens.length) {
        writeServerSettings(s.db, { allowedPrivate });
        for (const url of opens) s.accounts.audit(user.username, "allowed a private address", hostPort(url));
      }
      if (input.scope === "shared") s.accounts.audit(user.username, input.id ? "changed a model connection" : "added a model connection", saved.name);
      await s.network.apply();
      const refreshed = saved.enabled ? await s.connections.refresh(user.id, saved.id) : saved;
      // The first model that can chat becomes the main one, so a new server is usable at once.
      if (input.scope === "shared" && !s.connections.roles().main) {
        const first = refreshed.models.find((model) => model.purpose === "chat");
        if (first) s.connections.setRoles({ main: { connectionId: refreshed.id, model: first.id } });
      }
      changed(s, caller, input.scope === "shared");
      return refreshed;
    },
  },
  "models.deleteConnection": {
    sensitive: true,
    run: async ({ id }, caller, s) => {
      const connection = own(s, caller, id);
      s.connections.delete(caller.user.id, id);
      await s.network.apply();
      if (connection.scope === "shared") s.accounts.audit(caller.user.username, "removed a model connection", connection.name);
      changed(s, caller, connection.scope === "shared");
      return {};
    },
  },
  "models.refresh": { run: async ({ id }, caller, s) => { const result = await s.connections.refresh(caller.user.id, id); changed(s, caller, false); return result; } },
  "models.checkLengths": {
    run: async ({ id, model, now }, { user, space, open }, s) => {
      const statesNothing = await s.connections.checkLengths(user.id, id, model, now);
      for (const conversationId of open) if (space.has(conversationId)) s.engine.sendContext(space, conversationId);
      return { statesNothing };
    },
  },
  "models.probe": {
    run: async (ref, caller, s) => {
      // The result is stored on the connection, which for a shared one is everybody's.
      const { scope } = own(s, caller, ref.connectionId);
      const signal = AbortSignal.timeout(300_000);
      const result = await s.connections.probe(caller.user.id, ref, (model, work) => s.engine.withModel(model, caller.space, signal, work), signal);
      changed(s, caller, scope === "shared");
      return result;
    },
  },
  "models.updateModel": {
    run: ({ ref, hidden, vision, sampling, contextByHand }, caller, s) => {
      const { models } = own(s, caller, ref.connectionId);
      const updated = s.connections.updateModel(caller.user.id, ref, { ...(hidden === undefined ? {} : { hidden }), ...(vision === undefined ? {} : { vision, visionSet: true }), ...(sampling === undefined ? {} : { sampling }) });
      // Only a change, so that saving the rest of the form does not have the program asked anew.
      const result = contextByHand === undefined || contextByHand === (models.find((model) => model.id === ref.model)?.contextByHand ?? null) ? updated : s.connections.setLength(caller.user.id, ref, contextByHand);
      changed(s, caller, true);
      return result;
    },
  },
  "models.roles": { run: (_p, _c, s) => s.connections.roles() },
  "models.setRoles": {
    administrator: true,
    run: (change, caller, s) => {
      for (const [role, ref] of Object.entries(change)) {
        if (!ref) continue;
        const connection = s.connections.get(caller.user.id, ref.connectionId);
        if (connection.scope !== "shared") throw new UserError("invalid", "Roles are for everyone, so they need a shared connection.");
        // What a model is for is guessed from its name, so a program that uses the API may give the other roles to one with an unusual name.
        const problem = purposeOfRole(role) === "chat" ? unfit(connection, ref.model, "chat") : undefined;
        if (problem) throw new UserError("invalid", `"${ref.model}" ${problem}.`);
      }
      const roles = s.connections.setRoles(change);
      s.accounts.audit(caller.user.username, "changed model roles");
      changed(s, caller, true);
      return roles;
    },
  },
};
