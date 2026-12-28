/**
 * Every string a person can see. Plain language, sentence case; an error says what happened and what to do.
 * The texts stand in `strings/en`, one file for each part of the interface; this file only joins them.
 */
import { account } from "./strings/en/account.ts";
import { addModel } from "./strings/en/addModel.ts";
import { address } from "./strings/en/address.ts";
import { agent } from "./strings/en/agent.ts";
import { api } from "./strings/en/api.ts";
import { attachments } from "./strings/en/attachments.ts";
import { audit } from "./strings/en/audit.ts";
import { builtIn } from "./strings/en/builtIn.ts";
import { market } from "./strings/en/market.ts";
import { skillSources } from "./strings/en/skill-sources.ts";
import { change } from "./strings/en/change.ts";
import { chat } from "./strings/en/chat.ts";
import { chats } from "./strings/en/chats.ts";
import { code } from "./strings/en/code.ts";
import { commands } from "./strings/en/commands.ts";
import { comments } from "./strings/en/comments.ts";
import { common } from "./strings/en/common.ts";
import { confirm } from "./strings/en/confirm.ts";
import { connection } from "./strings/en/connection.ts";
import { connectionCustom } from "./strings/en/connectionCustom.ts";
import { connectionForm } from "./strings/en/connectionForm.ts";
import { connectors } from "./strings/en/connectors.ts";
import { context } from "./strings/en/context.ts";
import { copies } from "./strings/en/copies.ts";
import { desktop } from "./strings/en/desktop.ts";
import { devices } from "./strings/en/devices.ts";
import { errors } from "./strings/en/errors.ts";
import { factory } from "./strings/en/factory.ts";
import { files } from "./strings/en/files.ts";
import { folders } from "./strings/en/folders.ts";
import { general } from "./strings/en/general.ts";
import { goal } from "./strings/en/goal.ts";
import { helpers } from "./strings/en/helpers.ts";
import { hooks } from "./strings/en/hooks.ts";
import { host } from "./strings/en/host.ts";
import { importing } from "./strings/en/import.ts";
import { invitation } from "./strings/en/invitation.ts";
import { items } from "./strings/en/items.ts";
import { jobs } from "./strings/en/jobs.ts";
import { languages } from "./strings/en/languages.ts";
import { markdown } from "./strings/en/markdown.ts";
import { markers } from "./strings/en/markers.ts";
import { memory } from "./strings/en/memory.ts";
import { menu } from "./strings/en/menu.ts";
import { models } from "./strings/en/models.ts";
import { mustAdd } from "./strings/en/mustAdd.ts";
import { notices } from "./strings/en/notices.ts";
import { offers } from "./strings/en/offers.ts";
import { panel } from "./strings/en/panel.ts";
import { passwords } from "./strings/en/passwords.ts";
import { pending } from "./strings/en/pending.ts";
import { performance } from "./strings/en/performance.ts";
import { permissions } from "./strings/en/permissions.ts";
import { pictures } from "./strings/en/pictures.ts";
import { place } from "./strings/en/place.ts";
import { plugins } from "./strings/en/plugins.ts";
import { previews } from "./strings/en/previews.ts";
import { privacy } from "./strings/en/privacy.ts";
import { projects } from "./strings/en/projects.ts";
import { pulls } from "./strings/en/pulls.ts";
import { research } from "./strings/en/research.ts";
import { reset } from "./strings/en/reset.ts";
import { reviews } from "./strings/en/reviews.ts";
import { server } from "./strings/en/server.ts";
import { services } from "./strings/en/services.ts";
import { settings } from "./strings/en/settings.ts";
import { setup } from "./strings/en/setup.ts";
import { setupOffer } from "./strings/en/setupOffer.ts";
import { shares } from "./strings/en/shares.ts";
import { signIn } from "./strings/en/signIn.ts";
import { skills } from "./strings/en/skills.ts";
import { starts } from "./strings/en/starts.ts";
import { storage } from "./strings/en/storage.ts";
import { terminals } from "./strings/en/terminals.ts";
import { time } from "./strings/en/time.ts";
import { tools } from "./strings/en/tools.ts";
import { users } from "./strings/en/users.ts";
import { voice } from "./strings/en/voice.ts";
import { web } from "./strings/en/web.ts";
import { workfiles } from "./strings/en/workfiles.ts";
import { workspaces } from "./strings/en/workspaces.ts";

export const strings = {
  ...common,
  time, errors, signIn, setup, invitation, reset, passwords, connection, confirm, host, menu, chat, skills, projects, memory, agent, place, workspaces,
  jobs, users, connectors, builtIn, permissions, tools, markers, context, pending, change, attachments, performance, panel, code, markdown, addModel,
  setupOffer, settings, general, models, connectionForm, connectionCustom, account, api, mustAdd, storage, privacy, server, audit,

  notices, files, pictures, chats, import: importing, languages, web, research, services, commands, devices, items, shares, address, voice, workfiles,
  terminals, previews, comments, pulls, reviews, helpers, hooks, plugins, starts, copies, offers, folders, desktop, goal, skillSources, market, factory,
} as const;
