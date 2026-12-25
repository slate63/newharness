import { randomBytes } from "node:crypto";
import type { Preview, PreviewEntry } from "@newharness/protocol";
import { notFound, UserError } from "../errors.ts";
import { scriptsOffReason } from "../panel/frames.ts";
import type { Caller, Services } from "../server/services.ts";
import { newId } from "../storage/ids.ts";
import type { UserSpace, UserSpaces } from "../users/space.ts";
import { pageScriptsAllowed } from "../web/policies.ts";
import { FileError, openFiles, type WorkspaceFiles } from "../workspace/files.ts";
import { PreviewReports } from "./reports.ts";

/**
 * Whether a preview may be opened at all. `tests/browser-proofs/preview.spec.ts` shows in real browsers that a hostile page in a preview reaches
 * neither the person's account nor another host. Should a browser ever let one out, this is the switch: without it nothing has an address,
 * so the route below `/preview/` answers nothing either.
 */
export const previewsReady: boolean = true;
export const notReady = "Previews are not ready yet.";
/** What an address answers that leads to no preview. It names no reason: whoever asks may be anybody. */
export const ended = "This preview has ended.";

/** A preview ends this long after the last page stopped showing it. A page that shows one says so every minute. */
const idleLife = 10 * 60_000;
const longestLife = 12 * 3600_000;
/** A page that said nothing for this long shows it no more. */
const shownFor = 90_000;
const mostEach = 10;

/** A path as it is stored and shown: from the top of the workspace. */
const inside = (path: string): string => (path === "/workspace" ? "" : path.replace(/^\/workspace\//, ""));
/** No step of a site's path is empty, leads elsewhere, or begins with a dot: such names hold what is not for showing, like `.env` and `.git`. */
export const isSitePath = (steps: readonly string[]): boolean => steps.every((step) => step !== "" && !step.startsWith(".") && !/[/\\\0]/.test(step));

/** One open preview of a page. The folder of the page is the root of its site. */
export type HeldPreview = {
  id: string; token: string; userId: string; sessionId: string; workspaceId: string; conversationId: string | null;
  /** The page, and the folder it lies in, from the top of the workspace. The folder is "" for the top itself. */
  file: string; folder: string; openedAt: number; shownAt: number;
};
/** The browser that asks. A preview belongs to its session. */
export type Viewer = Pick<Caller, "space" | "sessionId" | "browser" | "panelOrigin">;
type PreviewServices = Pick<Services, "accounts" | "bus" | "workspaceManager">;

/**
 * The addresses of previews. A frame with an opaque origin sends no cookie, so the address itself is the permission: 24 random bytes that belong to
 * one person, session, workspace and folder. It is held in memory only, and never written to a log, an event or a table.
 */
export class Previews {
  readonly #s: PreviewServices;
  /** By token, the oldest first. */
  readonly #open = new Map<string, HeldPreview>();
  readonly reports = new PreviewReports();
  constructor(services: PreviewServices) { this.#s = services; }

  /** The files of a preview's workspace, for reading. Asked anew at every request, because the right to a folder of the server's machine can end; it throws then. */
  files(space: UserSpace, workspaceId: string): WorkspaceFiles {
    return openFiles(this.#s.workspaceManager.rootFor(space, workspaceId).host, { caller: "person", writable: false });
  }

  /** Opens the preview of one page. Whether previews are offered at all is asked by the caller. */
  async open(viewer: Viewer, wanted: { workspaceId: string; conversationId?: string | undefined; file: string }): Promise<Preview> {
    const { space, sessionId } = viewer;
    const { workspaceId } = wanted;
    if (!sessionId) throw new UserError("refused", "A preview can only be opened from a browser.");
    if (!this.#s.workspaceManager.has(space, workspaceId)) throw notFound("workspace");
    if (wanted.conversationId !== undefined && space.conversation(wanted.conversationId).workspaceId !== workspaceId) throw notFound("conversation");
    const file = inside(wanted.file);
    const steps = file.split("/");
    if (!isSitePath(steps)) throw notFound("file");
    let kind: string | undefined;
    try { kind = (await this.files(space, workspaceId).stat(file))?.kind; } catch (error) { if (!(error instanceof FileError)) throw error; }
    if (kind !== "file") throw notFound("file");
    this.#sweep();
    const mine = [...this.#open.values()].filter((held) => held.userId === space.id);
    // The oldest that no page shows goes first. When every one is shown, the oldest of all goes.
    const at = Date.now();
    for (let over = mine.length - mostEach + 1; over > 0; over -= 1) {
      const oldest = mine.find((held) => this.#open.has(held.token) && held.shownAt + shownFor <= at) ?? mine.find((held) => this.#open.has(held.token));
      if (oldest) this.#end(oldest);
    }
    const held: HeldPreview = {
      id: newId(), token: randomBytes(24).toString("base64url"), userId: space.id, sessionId, workspaceId, conversationId: wanted.conversationId ?? null,
      file, folder: steps.slice(0, -1).join("/"), openedAt: at, shownAt: at,
    };
    this.#open.set(held.token, held);
    this.#tell(held, "ready");
    return this.#describe(held, "ready", viewer);
  }
  /** Those this browser opened in a workspace. */
  list(viewer: Viewer, workspaceId: string): Preview[] {
    if (!this.#s.workspaceManager.has(viewer.space, workspaceId)) throw notFound("workspace");
    this.#sweep();
    return [...this.#open.values()].filter((held) => held.workspaceId === workspaceId && this.#isOf(held, viewer)).map((held) => this.#describe(held, "ready", viewer));
  }
  /** A page says that it still shows the preview. The request itself came with a live session, and it is the preview's own. */
  renew(viewer: Viewer, id: string): Preview {
    const held = this.#mine(viewer, id);
    held.shownAt = Date.now();
    return this.#describe(held, "ready", viewer);
  }
  /** What the page said of itself, passed on by the browser that shows it. */
  report(viewer: Viewer, id: string, entries: readonly PreviewEntry[], text: string | undefined): void { this.reports.add(this.#mine(viewer, id), entries, text); }
  close(viewer: Viewer, id: string): void { this.#end(this.#mine(viewer, id)); }

  /**
   * The preview an address leads to, for a request or an upgrade. Undefined when there is none, when it ran out, or when its session has ended or run out:
   * nothing tells this place of a session that only runs out, so it is asked each time.
   */
  take(token: string): HeldPreview | undefined {
    const held = this.#open.get(token);
    if (!held) return undefined;
    if (this.#ranOut(held, Date.now()) || !this.#s.accounts.sessionAlive(held.sessionId)) { this.#end(held); return undefined; }
    return held;
  }
  endSessions(sessionIds: readonly string[]): void { this.#endWhere((held) => sessionIds.includes(held.sessionId)); }
  endWorkspace(userId: string, workspaceId: string): void { this.#endWhere((held) => held.userId === userId && held.workspaceId === workspaceId); }
  endPerson(userId: string): void { this.#endWhere((held) => held.userId === userId); this.reports.endPerson(userId); }
  /** At the end of the server. Nobody is told. */
  clear(): void { this.#open.clear(); this.reports.clear(); }

  #isOf(held: HeldPreview, { space, sessionId }: Viewer): boolean { return held.userId === space.id && held.sessionId === sessionId; }
  #mine(viewer: Viewer, id: string): HeldPreview {
    this.#sweep();
    const held = [...this.#open.values()].find((each) => each.id === id && this.#isOf(each, viewer));
    if (!held) throw notFound("preview");
    return held;
  }
  #ranOut(held: HeldPreview, at: number): boolean { return held.shownAt + idleLife <= at || held.openedAt + longestLife <= at; }
  #sweep(): void { const at = Date.now(); this.#endWhere((held) => this.#ranOut(held, at)); }
  #endWhere(gone: (held: HeldPreview) => boolean): void { for (const held of [...this.#open.values()]) if (gone(held)) this.#end(held); }
  #end(held: HeldPreview): void {
    if (this.#open.delete(held.token)) this.#tell(held, "ended");
  }
  /** Every browser of the person hears that there is one more or less. The address is the permission, so it is not in what is pushed. */
  #tell(held: HeldPreview, state: "ready" | "ended"): void { this.#s.bus.toUser(held.userId, { type: "preview.changed", preview: this.#describe(held, state) }); }
  #describe(held: HeldPreview, state: "ready" | "ended", viewer?: Viewer): Preview {
    const scripts = viewer ? pageScriptsAllowed(viewer.browser) : true;
    const page = held.file.split("/").at(-1) as string;
    return {
      id: held.id, workspaceId: held.workspaceId, conversationId: held.conversationId, port: null, file: held.file,
      address: viewer && state === "ready" ? `${viewer.panelOrigin}/preview/${held.token}/${encodeURIComponent(page)}` : "",
      state, why: state === "ended" ? ended : scripts ? "" : scriptsOffReason, scripts, errors: 0, lastLines: "",
    };
  }
}

const known = new WeakMap<UserSpaces, Previews>();
export const setPreviews = ({ spaces }: Pick<Services, "spaces">, all: Previews): void => { known.set(spaces, all); };
/** Those of this server, found by its `spaces`, because several servers can run in one process. */
export function previews({ spaces }: Pick<Services, "spaces">): Previews {
  const all = known.get(spaces);
  if (!all) throw new Error("The feature for previews is not there.");
  return all;
}
