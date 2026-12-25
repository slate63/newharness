import type { Skill } from "@newharness/protocol";
import { closedNotice } from "../conversation/skill-texts.ts";
import { notFound, UserError } from "../errors.ts";
import { ApprovalRules } from "../permissions/rules.ts";
import type { LoadedSkill } from "../skills/library.ts";
import { readBody } from "./body.ts";
import type { Route } from "./http.ts";
import type { Handlers, Services } from "./services.ts";
import { fromOwnPageOrKey } from "../web/origin.ts";

const visible = ({ folder: _folder, parsed: _parsed, brought: _brought, ...skill }: LoadedSkill): Skill => skill;

export const skillHandlers: Handlers = {
  "skills.list": { run: ({ projectId }, { space }, s) => s.skills.library(space).list(projectId ?? null).map(visible) },
  "skills.contents": { run: ({ id }, { space }, s) => s.skills.library(space).contents(id) },
  "skills.stagedFile": { run: ({ stagingId, path }, { space }, s) => s.skills.library(space).stagedFile(stagingId, path) },
  "skills.create": { run: ({ name, description }, { space }, s) => s.skills.library(space).createFromTemplate(name, description) },
  "skills.stageDraft": {
    run: async ({ conversationId, path }, { space }, s) => {
      const workspace = s.workspaces.for(space, space.conversation(conversationId));
      const folder = workspace.resolve(path.replace(/\/SKILL\.md$/i, "")).path;
      const names = await workspace.search("names", "*", folder, 2000, AbortSignal.timeout(20_000));
      // Part of a skill must not pass for the whole.
      if (names.note) throw new UserError("unavailable", "The files of that folder could not all be listed. Try again, or move the skill to a folder of its own.");
      const entries: Record<string, Uint8Array> = {};
      let total = 0;
      for (const name of names.hits) {
        const inner = name.startsWith(`${folder}/`) ? name.slice(folder.length + 1) : name;
        const bytes = await workspace.readBytes(`${folder}/${inner}`, 20_000_000);
        total += bytes.length;
        if (total > 50_000_000) throw new UserError("invalid", "That folder is too large for a skill.");
        entries[inner] = bytes;
      }
      return s.skills.library(space).stageFiles(entries, folder.split("/").at(-1) ?? "skill");
    },
  },
  "skills.install": {
    sensitive: true,
    run: ({ stagingId, projectId }, { user, space }, s) => {
      const library = s.skills.library(space), updates = library.fetched(stagingId)?.updates, skill = library.install(stagingId, projectId ?? null);
      if (skill.origin) s.accounts.audit(user.username, updates ? "updated a skill" : "added a skill", `${skill.name} from ${skill.origin.address}/${skill.origin.repository} at ${skill.origin.commit}`);
      s.bus.toUser(user.id, { type: "skills.changed" });
      return visible(skill);
    },
  },
  "skills.discard": { run: ({ stagingId }, { space }, s) => { s.skills.library(space).discard(stagingId); return {}; } },
  "skills.update": {
    sensitive: ({ id, enabled, loadConsent }, { space }, s) => (enabled === true && !s.skills.library(space).get(id).enabled) || loadConsent === true,
    run: ({ id, ...change }, { user, space }, s) => { const skill = s.skills.library(space).update(id, change); s.bus.toUser(user.id, { type: "skills.changed" }); return visible(skill); },
  },
  "skills.uninstall": { run: ({ id }, { user, space }, s) => { s.skills.library(space).uninstall(id); s.bus.toUser(user.id, { type: "skills.changed" }); return {}; } },
  "conversations.dismissSkill": {
    run: ({ id, skillId }, { space }, s) => {
      // While it works, the engine tells the model itself, before its next step.
      const name = s.skills.dismiss(space, space.conversation(id), skillId);
      if (name && !s.engine.isRunning(id)) s.engine.append(space, id, "notice", closedNotice(name));
      s.engine.announce(space, id);
      return {};
    },
  },
  "permissions.rules": { run: (_p, { space }, s) => new ApprovalRules(space.db).list().map((rule) => ({ ...rule, workspace: s.workspaceName(space, rule.workspaceId) })) },
  "permissions.removeRule": { run: ({ id }, { space }) => { if (!new ApprovalRules(space.db).remove(id)) throw notFound("rule"); return {}; } },
};

/** `POST /api/skill?name=<file name>`: scans an upload. Nothing is installed until the scan is confirmed. */
export const skillUpload = (s: Services): Route => async (request, response, url, signedIn) => {
  if (url.pathname !== "/api/skill" || request.method !== "POST") return false;
  const caller = fromOwnPageOrKey(s.config, request) ? signedIn() : undefined;
  if (!caller) { response.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ problem: "Sign in first." })); return true; }
  const scan = s.skills.library(caller.space).stageArchive(await readBody(request, 50 * 1024 * 1024), url.searchParams.get("name") ?? "skill.zip");
  response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(scan));
  return true;
};
