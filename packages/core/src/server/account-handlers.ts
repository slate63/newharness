import { addressOf } from "../address/address.ts";
import { atMost, writeArchive } from "../archive/archive.ts";
import { archivesOf } from "../archive/places.ts";
import { mostFiles, needFewer } from "../archive/sizes.ts";
import { devicesOf } from "../devices/devices.ts";
import { whyNoComputers } from "../devices/pairing.ts";
import { UserError } from "../errors.ts";
import { madeFormats } from "../items/export/writers.ts";
import { conversationJson, conversationMarkdown } from "../conversation/export.ts";
import { readServerSettings, writeServerSettings } from "../storage/settings.ts";
import { enginesOf } from "../workspace/engines/engines.ts";
import { removePerson } from "./user-handlers.ts";
import { diagnostics } from "./upkeep.ts";
import { exportEntries, exportSizes } from "./export-everything.ts";
import { type Handlers, hostFunctions } from "./services.ts";
import { PROTOCOL_VERSION } from "@newharness/protocol";

const host = /^(\*\.)?[a-z0-9._-]+(:\d{1,5})?$|^\[?[0-9a-f:]+\]?(:\d{1,5})?$/i;

export const accountHandlers: Handlers = {
  "server.info": {
    run: (_p, { user, space, panelOrigin }, s) => {
      const sandbox = s.sandbox();
      const { sharing } = readServerSettings(s.db);
      return {
        version: s.config.version, protocolVersion: PROTOCOL_VERSION, user, hostFunctions, sandbox: { available: sandbox.available, reason: sandbox.available ? "" : sandbox.reason }, commands: enginesOf(s).status(space, null), git: s.workspaceManager.hasGit,
        offline: readServerSettings(s.db).offline, panelOrigin, modelReady: s.connections.defaultModel(user.id) !== undefined, features: [...s.features], exports: madeFormats, sharing, ...(sharing === "address" && { reach: addressOf(s).reach() }), mayAddComputers: whyNoComputers(s, user) === undefined, mustAddSecondFactor: readServerSettings(s.db).requireSecondFactor && !user.secondFactor,
      };
    },
  },
  "account.sessions": { run: (_p, { user, sessionId }, s) => s.accounts.sessions(user.id, sessionId) },
  "account.revokeSession": { sensitive: true, run: ({ id }, { user }, s) => { s.accounts.endSession(user.id, id); s.accounts.audit(user.username, "session revoked"); return {}; } },
  "account.changePassword": {
    sensitive: true,
    run: async ({ password }, { user, sessionId }, s) => { await s.accounts.setPassword(user.id, password, sessionId); s.accounts.audit(user.username, "password changed"); return {}; },
  },
  "account.startSecondFactor": { sensitive: true, run: (_p, { user }, s) => s.accounts.startSecondFactor(user) },
  "account.finishSecondFactor": { run: ({ code }, { user }, s) => { s.accounts.finishSecondFactor(user, code); return {}; } },
  "account.removeSecondFactor": {
    sensitive: true,
    run: (_p, { user }, s) => {
      if (readServerSettings(s.db).requireSecondFactor) throw new UserError("refused", "This server requires a second factor for everyone.");
      s.accounts.removeSecondFactor(user);
      return {};
    },
  },
  "account.export": {
    sensitive: true,
    run: async (choice, { user, space }, s) => {
      needFewer((await exportSizes(s, space, choice)).files);
      const { free } = archivesOf(s).places.take(user.id);
      s.accounts.audit(user.username, "exported their data");
      return s.tickets.issue(user.id, { name: `newharness-${user.username}.zip`, mediaType: "application/zip", done: free, open: () => writeArchive(atMost(exportEntries(s, space, user, choice), mostFiles), new AbortController().signal) });
    },
  },
  "account.deleteEverything": {
    sensitive: true,
    run: async ({ username }, { user }, s) => {
      if (username.toLowerCase() !== user.username.toLowerCase()) throw new UserError("invalid", "Type your own username to confirm.");
      if (user.role === "administrator" && s.accounts.administrators() === 1) throw new UserError("refused", "You are the only administrator. Make someone else an administrator first, or remove the server's data volume.");
      s.accounts.audit(user.username, "deleted their account and all their data");
      await removePerson(s, user.id);
      return {};
    },
  },
  "settings.get": { run: (_p, { space }) => space.settings() },
  "settings.update": {
    run: (change, { space }, s) => {
      const settings = space.updateSettings(Object.fromEntries(Object.entries(change).filter(([, value]) => value !== undefined)));
      if (change.compaction) s.engine.sendOpenContexts(space);
      s.bus.toUser(space.id, { type: "settings.changed" });
      return settings;
    },
  },

  "account.storage": { run: async (_p, { user }, s) => ({ bytes: await s.disk.bytes(user.id, 5000), mostBytes: s.settings().limits.personBytes }) },
  "server.update": { administrator: true, run: ({ checkNow }, _c, s) => (checkNow && s.settings().updateCheck ? s.updates.check() : s.updates.state) },
  "server.diagnostics": {
    administrator: true, sensitive: true,
    run: (_p, { user }, s) => { s.accounts.audit(user.username, "exported diagnostics"); return s.tickets.issue(user.id, { name: "newharness-diagnostics.json", mediaType: "application/json", open: () => diagnostics(s, s.logLines) }); },
  },

  "server.settings": { administrator: true, run: (_p, _c, s) => readServerSettings(s.db) },
  "server.updateSettings": {
    administrator: true, sensitive: true,
    run: async (change, { user }, s) => {
      for (const entry of [...(change.allowedPrivate ?? []), ...(change.hostList ?? [])]) if (!host.test(entry)) throw new UserError("invalid", `"${entry}" is not a host. Use a name or address, optionally with :port.`);
      const next = writeServerSettings(s.db, Object.fromEntries(Object.entries(change).filter(([, value]) => value !== undefined)));
      // Their commands and MCP servers have a way out of their own.
      if (change.offline !== undefined) devicesOf(s).sayOffline(next.offline);
      await s.network.apply();
      if (change.updateCheck) void s.updates.check();
      if (change.builtInMcp !== undefined) s.bus.toEveryone({ type: "connectors.changed" });
      // Every page shows or hides what there is to share.
      if (change.sharing !== undefined) for (const type of ["shares.changed", "offers.changed"] as const) s.bus.toEveryone({ type });
      // Who may add computers decides whether a page shows them.
      if (change.computers !== undefined) s.bus.toEveryone({ type: "devices.changed" });
      s.accounts.audit(user.username, "changed server settings", Object.keys(change).join(", "));
      s.bus.toEveryone({ type: "server.changed", offline: next.offline, modelReady: s.connections.defaultModel(user.id) !== undefined });
      return next;
    },
  },
  "server.audit": { administrator: true, run: ({ before }, _c, s) => s.accounts.auditLog(before) },
  "privacy.log": {
    run: ({ before }, { user }, s) => (s.writeLog(), s.db.all(
      `SELECT id, at, "user", purpose, host, port, allowed, reason, bytes_up AS "bytesUp", bytes_down AS "bytesDown" FROM connection_log WHERE id < ? ${user.role === "administrator" ? "" : "AND user_id = ?"} ORDER BY id DESC LIMIT 200`,
      before ?? Number.MAX_SAFE_INTEGER, ...(user.role === "administrator" ? [] : [user.id])).map((row) => ({ ...row, allowed: row.allowed === 1 }) as never)),
  },
  "conversations.export": {
    run: ({ id, format }, { user, space }, s) => {
      const conversation = space.conversation(id);
      const store = space.storeFor(id);
      const name = (conversation.title || "conversation").replace(/[^\p{L}\p{N} _-]/gu, "").trim().slice(0, 60) || "conversation";
      return format === "json"
        ? s.tickets.issue(user.id, { name: `${name}.json`, mediaType: "application/json", open: () => conversationJson(conversation, store.events(id), store.head(id)) })
        : s.tickets.issue(user.id, { name: `${name}.md`, mediaType: "text/markdown; charset=utf-8", open: () => conversationMarkdown(conversation, store.path(id)) });
    },
  },
};
