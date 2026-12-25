import type { Review } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import { pulls } from "../pulls/pulls.ts";
import type { Services } from "../server/services.ts";
import type { UserSpace } from "../users/space.ts";
import type { Reviews } from "./reviews.ts";

/** Reviews whose findings are on their way to a host. */
const underWay = new Set<string>();

/** Posts findings as one review. What the host has already is not sent again, also when an earlier try was cut off in the middle. */
export async function post(s: Services, reviews: Reviews, space: UserSpace, id: string, findingIds: readonly string[]): Promise<Review> {
  const { of, commit } = reviews.kept(space, id);
  if (of.kind !== "pull" || !commit) throw new UserError("invalid", "Only a review of a pull request can be posted.");
  const chosen = [...new Set(findingIds)].map((findingId) => reviews.finding(space, id, findingId)).filter(({ state }) => state !== "posted");
  if (!chosen.length) return reviews.get(space, id);
  if (underWay.has(id)) throw new UserError("conflict", "This review is being posted.");
  underWay.add(id);
  try {
    const all = pulls(s), pull = await all.refresh(space, of.pullId), own = all.accountOf(space, pull);
    if (pull.headCommit !== commit) throw new UserError("conflict", "Someone added commits since this review. Review again before you post.");
    const isThere = ({ path, problem }: (typeof chosen)[number]): boolean => pull.threads.some((thread) => thread.path === path && thread.comments.some(({ author, text }) => author === own && text.trim() === problem.trim()));
    const fresh = chosen.filter((finding) => !isThere(finding));
    if (fresh.length) {
      await all.review(space, of.pullId, { commit, text: `${fresh.length === 1 ? "1 remark" : `${fresh.length} remarks`} from a review with a language model.`, remarks: fresh.map(({ path, line, problem }) => ({ path, line, text: problem })) });
    }
    for (const { id: findingId } of chosen) reviews.change(space, id, findingId, { state: "posted" });
    // Its remarks are shown with the others. That they cannot be read now changes nothing of what was posted.
    if (fresh.length) await all.refresh(space, of.pullId).catch(() => undefined);
  } finally { underWay.delete(id); }
  return reviews.get(space, id);
}
