import { notFound, UserError } from "../errors.ts";
import type { Handlers, Services } from "./services.ts";

/** Removes everything a person has, everywhere it is kept. */
export async function removePerson(s: Services, userId: string): Promise<void> {
  // Nothing may start again while things are being taken away: a queued job would, as soon as the one before it stops.
  const again = [s.jobs.leave(userId)];
  try {
    again.push(await s.engine.bar(userId));
    for (const remove of s.removers) await remove(userId);
    s.spaces.remove(userId);
    s.accounts.remove(userId);
  } catch (error) { s.spaces.keep(userId); for (const undo of again) undo(); throw error; }
}
const someone = (s: Services, id: string) => { const user = s.accounts.user(id); if (!user) throw notFound("account"); return user; };
const lastOne = (s: Services, id: string) => { if (someone(s, id).role === "administrator" && !someone(s, id).disabled && s.accounts.administrators() === 1) throw new UserError("refused", "This is the only administrator. Make someone else one first."); };

/** Administration of accounts. There is deliberately no way here to see anyone's conversations, memories or files. */
export const userHandlers: Handlers = {
  "users.list": {
    administrator: true,
    run: (_p, _c, s) => Promise.all(s.accounts.users().map(async (user) => ({ ...user, sessions: s.accounts.sessions(user.id, "").length, storageBytes: await s.disk.bytes(user.id) }))),
  },
  "users.create": {
    administrator: true, sensitive: true,
    run: async ({ username, password, role }, { user }, s) => { const made = await s.accounts.create(username, password, role); s.accounts.audit(user.username, "created an account", `${username}, ${role}`); s.bus.toEveryone({ type: "users.changed" }); return made; },
  },
  "users.invite": {
    administrator: true, sensitive: true,
    run: ({ role }, { user }, s) => { const invitation = s.accounts.invite(role); s.accounts.audit(user.username, "made an invitation", role); return invitation; },
  },
  "users.invitations": { administrator: true, run: (_p, _c, s) => s.accounts.invitations() },
  "users.withdrawInvitation": { administrator: true, run: ({ id }, { user }, s) => { s.accounts.withdrawInvitation(id); s.accounts.audit(user.username, "withdrew an invitation"); return {}; } },
  "users.update": {
    administrator: true, sensitive: true,
    run: ({ id, role, disabled }, { user }, s) => {
      const target = someone(s, id);
      if ((role === "member" && target.role === "administrator") || disabled) lastOne(s, id);
      if (role) s.accounts.setRole(id, role);
      if (disabled !== undefined) { s.accounts.setDisabled(id, disabled); if (disabled) s.engine.stopAll(id).catch((error: unknown) => { s.config.log(`Stopping the work of ${target.username}: ${String(error)}`); }); }
      s.accounts.audit(user.username, "changed an account", `${target.username}: ${[role, disabled === undefined ? "" : disabled ? "disabled" : "enabled"].filter(Boolean).join(", ")}`);
      void s.network.apply();
      s.bus.toEveryone({ type: "users.changed" });
      return someone(s, id);
    },
  },
  "users.resetCode": { administrator: true, sensitive: true, run: ({ id }, { user }, s) => { const target = someone(s, id); s.accounts.audit(user.username, "made a password reset code", target.username); return s.accounts.resetCode(id); } },
  "users.removeSecondFactor": {
    administrator: true, sensitive: true,
    run: ({ id }, { user }, s) => {
      const target = someone(s, id);
      if (target.id === user.id) throw new UserError("invalid", "Change your own second factor in your account settings.");
      s.accounts.removeSecondFactor(target);
      s.accounts.endAllSessions(id);
      s.accounts.audit(user.username, "removed someone's second factor", target.username);
      s.bus.toEveryone({ type: "users.changed" });
      return {};
    },
  },
  "users.endSessions": { administrator: true, sensitive: true, run: ({ id }, { user, sessionId }, s) => { const target = someone(s, id); s.accounts.endAllSessions(id, sessionId); s.accounts.audit(user.username, "ended all sessions", target.username); return {}; } },
  "users.delete": {
    administrator: true, sensitive: true,
    run: async ({ id, username }, { user }, s) => {
      const target = someone(s, id);
      if (target.username.toLowerCase() !== username.toLowerCase()) throw new UserError("invalid", "Type the username exactly to confirm.");
      lastOne(s, id);
      await removePerson(s, id);
      s.accounts.audit(user.username, "deleted an account and all its data", target.username);
      s.bus.toEveryone({ type: "users.changed" });
      return {};
    },
  },
};
