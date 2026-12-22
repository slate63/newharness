import { isPrivateAddress } from "@newharness/nethelper";
import type { ServerSettings } from "@newharness/protocol";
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
      if (input.kind !== "bundled") {
        const url = normaliseAddress(input.address);
        const settings = readServerSettings(s.db);
        const listed = [url.hostname, hostPort(url)].some((entry) => settings.allowedPrivate.includes(entry));
        if (looksPrivate(url.hostname) && !listed) {
          if (user.role !== "administrator") throw new UserError("refused", `${url.hostname} is on this server's private network. Ask the administrator to list it as allowed.`);
          if (!input.allowPrivate) throw new UserError("refused", `${url.hostname} is a private address. Tick "allow this private address" to let the server reach it.`);
          writeServerSettings(s.db, { allowedPrivate: [...settings.allowedPrivate, hostPort(url)] });
          s.accounts.audit(user.username, "allowed a private address", hostPort(url));
        } else if (input.scope === "personal" && !memberMayUse(settings, url)) {
          throw new UserError("refused", `${url.hostname} is not on the administrator's list of hosts. Ask them to add it.`);
        }
      }
      const saved = s.connections.save(user.id, input.scope, input);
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
    run: ({ ref, hidden, vision, sampling }, caller, s) => {
      own(s, caller, ref.connectionId);
      const result = s.connections.updateModel(caller.user.id, ref, { ...(hidden === undefined ? {} : { hidden }), ...(vision === undefined ? {} : { vision }), ...(sampling === undefined ? {} : { sampling }) });
      changed(s, caller, true);
      return result;
    },
  },
  "models.roles": { run: (_p, _c, s) => s.connections.roles() },
  "models.setRoles": {
    administrator: true,
    run: (change, caller, s) => {
      for (const ref of Object.values(change)) if (ref && s.connections.get(caller.user.id, ref.connectionId).scope !== "shared") throw new UserError("invalid", "Roles are for everyone, so they need a shared connection.");
      const roles = s.connections.setRoles(change);
      s.accounts.audit(caller.user.username, "changed model roles");
      changed(s, caller, true);
      return roles;
    },
  },
  "models.catalogue": {
    run: (_p, _c, s) => {
      const installed = new Set(s.bundled.files().map((file) => file.name));
      return s.catalogue.map((entry) => ({
        id: entry.id, name: entry.name, publisher: entry.publisher, repository: entry.repository, file: entry.file, bytes: entry.bytes, quantisation: entry.quantisation, licence: entry.licence, roles: entry.roles,
        chatTier: entry.conformance.some((run) => run.tier === "chat" && run.pass), agentTier: entry.conformance.some((run) => run.tier === "agent" && run.pass), fit: s.connections.fitFor(entry), installed: installed.has(entry.file),
      }));
    },
  },
  "models.download": {
    administrator: true,
    run: ({ catalogueId, token }, caller, s) => {
      const entry = s.catalogue.find((model) => model.id === catalogueId);
      if (!entry) throw new UserError("not-found", "That model is not in the catalogue.");
      if (readServerSettings(s.db).offline) throw new UserError("refused", "The offline switch is on. Turn it off in Server settings to download.");
      s.accounts.audit(caller.user.username, "started a model download", entry.file);
      return s.downloads.start(entry, token);
    },
  },
  "models.downloads": { administrator: true, run: (_p, _c, s) => s.downloads.list() },
  "models.cancelDownload": { administrator: true, run: ({ id, remove }, _c, s) => { s.downloads.cancel(id, remove); return {}; } },
};
