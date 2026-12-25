/** What goes between the app and its own windows. Both sides import only the types, so nothing here runs. */

export type WindowName = "address" | "connect" | "folder" | "folders" | "question" | "key";

/** `problem`: why the person is asked again, in the app's own words. */
export type AddressFacts = { address: string; problem: string };
/** `words` stand for this computer's key, so that the person can compare them on two screens. */
export type ConnectFacts = { server: string; account: string; words: string };
/** `label`: the keys as the person knows them, empty while there are none. */
export type KeyFacts = { label: string; problem: string };
export type FolderFacts = { path: string; name: string };
export type FolderChoice = { name: string; mode: "ask" | "accept-edits" };

/** Everything here may come from a server or a model, but `note`, `yes` and `no`: those are the app's own words. */
export type Question = {
  title: string; subject: string; kind: "diff" | "command" | "text";
  server?: string; chat?: string; note?: string; yes?: string; no?: string;
  /** Whether the person can say why not. */
  asksWhy?: boolean;
};
export type Answer = { allow: boolean; feedback: string };

export type FolderState = {
  id: string; name: string; path: string; mode: "plan" | "ask" | "accept-edits" | "auto-run"; now: "ready" | "working" | "paused" | "gone"; canPutBackTurn: boolean; canPutBackAll: boolean;
  /** The oldest first. `at` is in milliseconds. */
  calls: { id: string; at: number; what: string; path: string; isRefused: boolean; canPutBack: boolean }[];
};
export type FolderAction = { do: "pause" | "resume" | "remove" | "putBackTurn" | "putBackAll"; folderId: string } | { do: "putBack"; folderId: string; callId: string } | { do: "stopAll" };

/** What the preload script gives to a window: `answer` to those that ask, `act` and `onChange` to the list of folders. */
export type Calls = {
  /** What to show. */
  read(): Promise<unknown>;
  /** Everything stands in its place, so the window can appear. */
  shown(): Promise<unknown>;
  /** Gives a problem in words when the answer was not taken. In the window for the keys it takes those, "off" or "done", and gives `KeyFacts`. */
  answer?(value: unknown): Promise<unknown>;
  act?(value: FolderAction): Promise<unknown>;
  onChange?(listener: (state: unknown) => void): void;
};
