import type { Problem } from "./bridge-shapes.ts";
import { showFolders } from "./windows/open.ts";

/** A call that is not carried out, and why. */
export class Refusal extends Error {
  readonly problem: Problem;
  constructor(problem: Problem) {
    super(problem);
    this.problem = problem;
  }
}

/** `id` is that of the workspace the server keeps for the folder, so that the page knows it in its own list. */
export type ComputerState = { connected: boolean; folders: { id: string; name: string }[] };

/** What the server's page can ask of this computer. Each decision in it is the person's, in a window of the app; the page only learns how it ended. */
export type Computer = {
  state(): ComputerState;
  /** Whether something runs on this computer for a linked folder right now. What the server does by itself does not count. */
  isWorking(): boolean;
  /** Hears whenever one of the two above is another. */
  onChange(listener: () => void): void;
  /** Shows the list of linked folders. */
  openFolders(): void;
  /** Lets the person choose a folder and link it. Undefined when they did not. */
  chooseFolder(): Promise<{ workspaceId: string } | undefined>;
  /** Joins this computer to the server with the text that the server made for it. False when the person did not want to. */
  connect(text: string): Promise<boolean>;
  /**
   * Where a file of a linked folder lies on this computer, or undefined when it may not be shown. `path` comes from the page. Whoever fills this in
   * checks that the folder is linked and that the path, with every link in it followed, stays inside.
   */
  fileInLinkedFolder(workspaceId: string, path: string): Promise<string | undefined>;
};

const notYet = (): Promise<never> => Promise.reject(new Refusal("not-available"));

/** The app does not connect to the server as a computer yet, so nothing can be linked, and it says so. The list of folders is there and empty. */
export const computer: Computer = {
  state: () => ({ connected: false, folders: [] }),
  isWorking: () => false, onChange: () => undefined,
  openFolders: () => showFolders([], () => undefined),
  chooseFolder: notYet, connect: notYet, fileInLinkedFolder: notYet,
};
