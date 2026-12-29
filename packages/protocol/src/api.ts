import { z } from "zod";
import { addressAccess } from "./areas/address.ts";
import { marketAccess } from "./areas/market.ts";
import { skillSourcesAccess } from "./areas/skill-sources.ts";
import { chatsAccess } from "./areas/chats.ts";
import { commandsAccess } from "./areas/commands.ts";
import { commentsAccess } from "./areas/comments.ts";
import { copiesAccess } from "./areas/copies.ts";
import { desktopAccess } from "./areas/desktop.ts";
import { devicesAccess } from "./areas/devices.ts";
import { factoryAccess } from "./areas/factory.ts";
import { filesAccess } from "./areas/files.ts";
import { foldersAccess } from "./areas/folders.ts";
import { helpersAccess } from "./areas/helpers.ts";
import { hooksAccess } from "./areas/hooks.ts";
import { importAccess } from "./areas/import.ts";
import { itemsAccess } from "./areas/items.ts";
import { languagesAccess } from "./areas/languages.ts";
import { noticesAccess } from "./areas/notices.ts";
import { offersAccess } from "./areas/offers.ts";
import { picturesAccess } from "./areas/pictures.ts";
import { pluginsAccess } from "./areas/plugins.ts";
import { previewsAccess } from "./areas/previews.ts";
import { pullsAccess } from "./areas/pulls.ts";
import { researchAccess } from "./areas/research.ts";
import { reviewsAccess } from "./areas/reviews.ts";
import { servicesAccess } from "./areas/services.ts";
import { sharesAccess } from "./areas/shares.ts";
import { startsAccess } from "./areas/starts.ts";
import { terminalsAccess } from "./areas/terminals.ts";
import { voiceAccess } from "./areas/voice.ts";
import { webAccess } from "./areas/web.ts";
import { workfilesAccess } from "./areas/workfiles.ts";
import type { AccessOf, MethodAccess } from "./method.ts";
import { Confirmation, type coreMethods, ErrorCode, type MethodName } from "./methods.ts";

/**
 * Every method says here what it does. `read` means nothing the person has, and nothing on the server, is different afterwards, and no program or service is started.
 * `browser` is for what could turn a stolen key into a lasting way in: keys, passwords and second factors, and for a goal, which keeps work going by itself.
 * These are the core's own methods. An area says it in its file in `areas/`.
 */
export const coreAccess = {
  "server.info": "read", "setup.status": "read", "account.sessions": "read", "account.revokeSession": "change", "account.export": "read", "account.deleteEverything": "change",
  "account.changePassword": "browser", "account.startSecondFactor": "browser", "account.finishSecondFactor": "browser", "account.removeSecondFactor": "browser",
  "apiKeys.list": "browser", "apiKeys.create": "browser", "apiKeys.remove": "browser",
  "settings.get": "read", "settings.update": "change", "account.storage": "read", "server.update": "change", "server.diagnostics": "read", "server.settings": "read", "server.updateSettings": "change", "server.audit": "read", "privacy.log": "read",
  "models.connections": "read", "models.saveConnection": "change", "models.deleteConnection": "change", "models.refresh": "change", "models.checkLengths": "change", "models.probe": "change", "models.updateModel": "change", "models.roles": "read", "models.setRoles": "change",
  "conversations.list": "read", "conversations.create": "change", "conversations.open": "read", "conversations.close": "change", "conversations.update": "change", "conversations.delete": "change", "conversations.send": "change", "conversations.unsend": "change", "conversations.fork": "change", "conversations.regenerate": "change",
  "conversations.selectBranch": "change", "conversations.stop": "change", "conversations.setGoal": "browser", "conversations.openHelper": "read", "conversations.closeHelper": "read", "conversations.stopHelper": "change", "conversations.compact": "change", "conversations.answer": "change", "conversations.export": "read", "conversations.performance": "read", "conversations.contextLists": "read", "conversations.dismissSkill": "change",
  "conversations.stopBackground": "change", "conversations.approvePlan": "change", "conversations.continueAsAgent": "change",
  "projects.list": "read", "projects.create": "change", "projects.update": "change", "projects.delete": "change", "projects.removeFile": "change", "projects.downloadFile": "read", "attachments.remove": "change",
  "panel.list": "read", "panel.content": "read", "panel.frame": "read", "panel.restore": "change", "panel.download": "read",
  "connectors.list": "read", "connectors.readConfig": "read", "connectors.save": "change", "connectors.delete": "change", "connectors.setValues": "change", "connectors.enable": "change", "connectors.consent": "change", "connectors.allowHost": "change",
  "connectors.restart": "change", "connectors.setTool": "change", "connectors.setAlwaysLoad": "change", "connectors.signIn": "change", "connectors.signOut": "change", "connectors.resources": "change", "connectors.attachResource": "change",
  "workspaces.list": "read", "workspaces.create": "change", "workspaces.update": "change", "workspaces.instructions": "read", "workspaces.hostChoices": "read", "workspaces.git": "change", "workspaces.branches": "read", "workspaces.switchBranch": "change", "workspaces.files": "read", "workspaces.file": "read", "workspaces.download": "read", "workspaces.delete": "change", "workspaces.findFiles": "read",
  "changes.list": "read", "changes.revert": "change", "changes.rewind": "change",
  "jobs.list": "read", "jobs.create": "change", "jobs.pause": "change", "jobs.resume": "change", "jobs.cancel": "change", "jobs.setMode": "change", "jobs.move": "change", "jobs.delete": "change", "jobs.follow": "read",
  "schedules.list": "read", "schedules.save": "change", "schedules.delete": "change", "schedules.runNow": "change",
  "users.list": "read", "users.create": "change", "users.invite": "change", "users.invitations": "read", "users.withdrawInvitation": "change", "users.update": "change", "users.resetCode": "browser", "users.removeSecondFactor": "browser", "users.endSessions": "change", "users.delete": "change",
  "memory.list": "read", "memory.add": "change", "memory.edit": "change", "memory.delete": "change", "memory.forgetEverything": "change", "memory.proposals": "read", "memory.decide": "change",
  "skills.list": "read", "skills.contents": "read", "skills.stagedFile": "read", "skills.create": "change", "skills.stageDraft": "change", "skills.install": "change", "skills.discard": "change", "skills.update": "change", "skills.uninstall": "change",
  "permissions.rules": "read", "permissions.removeRule": "change", "search": "read",
} as const satisfies AccessOf<typeof coreMethods>;

const declared = {
  ...coreAccess,
  ...noticesAccess, ...filesAccess, ...picturesAccess, ...chatsAccess, ...importAccess, ...languagesAccess,
  ...webAccess, ...researchAccess, ...servicesAccess, ...commandsAccess, ...devicesAccess, ...itemsAccess,
  ...sharesAccess, ...addressAccess, ...voiceAccess, ...workfilesAccess, ...terminalsAccess, ...previewsAccess,
  ...commentsAccess, ...pullsAccess, ...reviewsAccess, ...helpersAccess, ...hooksAccess, ...pluginsAccess,
  ...startsAccess, ...copiesAccess, ...offersAccess, ...foldersAccess, ...desktopAccess, ...skillSourcesAccess, ...marketAccess, ...factoryAccess,
} as const;
/** A method without an entry above is a type error here. */
export const methodAccess: Readonly<Record<MethodName, MethodAccess>> = declared;

/** The body of `POST /api/v1/<method>`: the same as a request over the WebSocket, whose method is in the address here. */
export const ApiRequest = z.strictObject({ params: z.unknown().optional(), confirm: Confirmation.optional() });
export const ApiProblem = z.object({ error: z.object({ code: ErrorCode, message: z.string() }) });
export type ApiProblem = z.infer<typeof ApiProblem>;
