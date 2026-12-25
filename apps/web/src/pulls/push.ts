import type { Pull } from "@newharness/protocol";
import { RequestError } from "../protocol-client.ts";
import { call } from "../state/calls.ts";
import { putPull } from "../state/pulls.ts";
import { loadWorkspaces } from "../state/workspaces.ts";

/**
 * Commits the files and pushes to the branch of the pull request. Gives the files that the host would run by itself when the person has not been
 * asked about them yet; asked again with those as `shown`, it goes on where it stopped.
 */
export async function pushPull(pull: Pull, { message, paths }: { message: string; paths: string[] | null }, shown?: string[]): Promise<string[] | null> {
  try {
    putPull(await call("pulls.push", { id: pull.id, message, paths, ...(shown && { workflows: shown }) }));
  } catch (error) {
    if (!shown && error instanceof RequestError && error.code === "conflict") {
      const { workflows } = await call("workspaces.gitFiles", { id: pull.workspaceId });
      if (workflows.length) return workflows;
    }
    throw error;
  }
  await loadWorkspaces();
  return null;
}

/** New files that may hold a key are not ticked at first when they would leave this server. */
export const mayHoldKey = (path: string): boolean => /(?:^|\/)(?:\.env|\.npmrc|\.netrc|id_rsa|id_ecdsa|id_ed25519)[^/]*$|\.(?:pem|key|p12|pfx)$/i.test(path);
