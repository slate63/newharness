import type { SetupStatus, SetupStep } from "@newharness/protocol";
import { addressOf } from "../address/address.ts";
import { webOf } from "../online/web.ts";
import { readServerSettings } from "../storage/settings.ts";
import type { Caller, Handlers, Services } from "./services.ts";

type State = SetupStep["state"];

/** What is set up and what is left, seen by one person. A member sees that a step is the administrator's, and nothing about how it stands. */
export function setupStatus(s: Services, { user, space }: Pick<Caller, "user" | "space">): SetupStatus {
  const administrator = user.role === "administrator";
  const forAdministrator = (state: () => State): State => (administrator ? state() : "not-yours");
  const model = s.connections.defaultModel(user.id);
  // One that has answered the test. Members cannot test a shared model, so for them it is enough that there is one.
  const tested = model !== undefined && s.connections.list(user.id).find((connection) => connection.id === model.connectionId)?.models.find((each) => each.id === model.model)?.tools != null;
  const roles = s.connections.roles();
  const servers = s.connectors.list(user.id).filter((server) => server.transport.type !== "built-in" && server.enabled);
  const web = webOf(s);
  const step = (id: SetupStep["id"], title: string, state: State, where: string, tool = ""): SetupStep => ({ id, title, state, where, tool: state === "not-yours" ? "" : tool });
  const steps: SetupStep[] = [
    step("model", "Connect a model and test it", model && (tested || !administrator) ? "done" : administrator ? "todo" : "not-yours", "#/settings/models", model ? "test_model" : "save_model_connection"),
    step("model-roles", "Choose which model does what", forAdministrator(() => (!roles.main ? "todo" : roles.utility && roles.embedding ? "done" : "optional")), "#/settings/models", "set_model_roles"),
    step("address", "Reach the server with a certificate", forAdministrator(() => (s.config.homeNetwork && addressOf(s).origin() === null ? "optional" : "done")), "#/settings/address", "guide"),
    step("second-factor", "Protect your account with a second factor", user.secondFactor ? "done" : readServerSettings(s.db).requireSecondFactor ? "todo" : "optional", "#/settings/account"),
    step("people", "Invite other people", forAdministrator(() => (s.accounts.users().length > 1 ? "done" : "optional")), "#/settings/users"),
    step("mcp", "Connect other services with MCP servers", servers.some((server) => server.state === "ready") ? "done" : servers.some((server) => server.state.startsWith("needs-") || server.state === "failed") ? "todo" : "optional", "#/mcp", "list_services"),
    step("project", "Make a project", s.projects.list(space).length ? "done" : "optional", "", "create_project"),
    step("memory", "Let the assistant remember things", space.settings().memory.enabled ? "done" : "optional", "#/memory", "change_settings"),
    // Nothing is offered that this version could not do safely.
    ...(web.guard ? [step("web", "Let the assistant use the web", forAdministrator(() => (web.settings().pages ? "done" : "optional")), "#/settings/server")] : []),
    // The server cannot know about copies made outside it.
    step("backup", "Plan a backup", forAdministrator(() => "optional"), "", "guide"),
  ];
  const open = steps.filter((each) => each.state === "todo").length;
  const more = steps.filter((each) => each.state === "optional").length;
  const summary = `${open === 0 ? "Everything that is needed is set up." : open === 1 ? "One thing still needs to be set up." : `${open} things still need to be set up.`}${more ? ` ${more === 1 ? "One more is" : `${more} more are`} optional.` : ""}`;
  return { steps, summary };
}

export const setupHandlers: Handlers = { "setup.status": { run: (_p, caller, s) => setupStatus(s, caller) } };
