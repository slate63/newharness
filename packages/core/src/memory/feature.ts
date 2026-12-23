import { type MemoryDrafts, MemoryDrafts as DraftsShape } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import type { FeatureModule, UploadRoute } from "../feature.ts";
import { takeBody } from "../server/body.ts";
import type { Route } from "../server/http.ts";
import { memoryChanged } from "../server/knowledge-handlers.ts";
import type { Services } from "../server/services.ts";
import { today } from "../storage/settings.ts";
import type { UserSpace } from "../users/space.ts";
import { fromOwnPageOrKey } from "../web/origin.ts";
import { asMarkdown, judge, largestFile, type ReadItem, readFiles, readList, wrongFile } from "./import.ts";
import { splitText, splitter } from "./split.ts";
import { timeOf } from "./text.ts";

/** Lines that are given out at a time. */
const atATime = 500;

const upload: UploadRoute = {
  path: "/api/memory-import", id: "memoryImport", result: DraftsShape, query: ["name"], access: "change",
  text: "Reads a list of memories (.txt, .md, .json or .zip, up to 5 MB). Nothing is kept before memory.import. Add skip=<number> for the lines after the first ones.",
};

async function draftsOf(s: Services, space: UserSpace, items: readonly ReadItem[], skip: number): Promise<MemoryDrafts> {
  const drafts = judge(items, s.memories.list(space), skip, atATime).map((draft) => ({ ...draft, at: draft.at && timeOf(draft.at) ? draft.at : null }));
  return { drafts, total: items.length, left: Math.max(0, items.length - skip - drafts.length), splitBy: await splitter(s, space) };
}

/** `POST /api/memory-import`: the same as `memory.readImport`, for a file. */
const route = (s: Services): Route => async (request, response, url, signedIn) => {
  if (request.method !== "POST" || url.pathname !== upload.path) return false;
  const answer = (status: number, body: unknown) => { response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" }).end(JSON.stringify(body)); return true; };
  const caller = fromOwnPageOrKey(s.config, request) ? signedIn() : undefined;
  if (!caller) return answer(401, { problem: "Sign in first." });
  const skip = url.searchParams.get("skip") ?? "0";
  if (!/^\d{1,9}$/.test(skip)) throw new UserError("invalid", "Give skip as a whole number.");
  const bytes = await takeBody(request, largestFile);
  if (!bytes) throw wrongFile();
  return answer(200, await draftsOf(s, caller.space, readFiles(url.searchParams.get("name") ?? "", bytes), Number(skip)));
};

/** Bringing memories over from elsewhere, taking a list back, and downloading them. */
export const memoryFeature: FeatureModule = {
  name: "memory",
  create: (services) => {
    const closed = new AbortController();
    return {
      handlers: {
        "memory.readImport": { run: ({ text, skip = 0 }, { space }, s) => draftsOf(s, space, readList(text), skip) },
        "memory.splitText": { run: ({ text, machine }, { space }, s) => splitText(s, space, text, machine, closed.signal) },
        "memory.import": {
          run: ({ source, items }, { space }, s) => {
            const outcome = s.memories.bringOver(space, source, items);
            if (outcome.kept) {
              memoryChanged(s, space);
              // Without them a memory is still found by its words, so a failure only waits for the next search.
              s.memories.fillVectors(space, closed.signal).catch(() => undefined);
            }
            return outcome;
          },
        },
        "memory.undoImport": {
          run: ({ importId }, { space }, s) => {
            const outcome = s.memories.takeBack(space, importId);
            if (outcome.removed) memoryChanged(s, space);
            return outcome;
          },
        },
        "memory.export": {
          run: (_p, { user, space }, s) => s.tickets.issue(user.id, { name: `memories-${today(space).date}.md`, mediaType: "text/markdown; charset=utf-8", open: () => asMarkdown(s.memories.list(space)) }),
        },
      },
      routes: [route(services)], uploads: [upload],
      close: () => closed.abort(),
    };
  },
};
