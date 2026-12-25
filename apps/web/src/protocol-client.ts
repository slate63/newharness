import {
  AddressCheckAnswer, Attachment, ConnectorDraft, MadeFile, MemoryDrafts, methods, PluginScan, PROTOCOL_VERSION, ProjectFile, SavedFile, ServerMessage, SignInState, SkillScan, UploadedWorkspace,
  type AddressCheck, type AddressCheckRequest, type ErrorCode, type MethodName, type Params, type PushedEvent, type RequestMessage, type Result,
} from "@newharness/protocol";
import { soonOr } from "./worker/keep.ts";

/** The only module that opens connections. Everything received is checked against the protocol's schemas. */

export type FailureCode = ErrorCode | "disconnected" | "unreadable";

export class RequestError extends Error {
  readonly code: FailureCode;
  /** Which question a refused upload leaves open, if one would let it through. */
  readonly reason: string | null;
  constructor(code: FailureCode, message: string, reason: string | null = null) {
    super(message);
    this.name = "RequestError";
    this.code = code;
    this.reason = reason;
  }
}

export type SignInKind = "setup" | "signin" | "invitation" | "reset";
export type Confirm = NonNullable<RequestMessage["confirm"]>;
export type ConnectionStatus = "connecting" | "open" | "waiting" | "signed-out" | "outdated" | "closed";

const requestHeader = { "x-nh-request": "1" };

async function readState(response: Response): Promise<SignInState> {
  const parsed = SignInState.safeParse(await response.json().catch(() => null));
  if (!parsed.success) throw new RequestError("unreadable", `HTTP ${response.status}`);
  return parsed.data;
}

async function send(path: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(path, { credentials: "same-origin", cache: "no-store", ...init });
  } catch {
    throw new RequestError("disconnected", "");
  }
}

const post = async (path: string, body: unknown): Promise<SignInState> =>
  readState(await send(path, { method: "POST", headers: { ...requestHeader, "content-type": "application/json" }, body: JSON.stringify(body) }));

/** A phone far from the server may get no answer at all, not even a refusal, and a browser waits for minutes. */
const longestWait = 10_000;
export const getSession = async (): Promise<SignInState> => readState(await send("/api/session", { signal: AbortSignal.timeout(longestWait) }));
export const postSignIn = (kind: SignInKind, body: Record<string, string>): Promise<SignInState> => post(`/api/${kind}`, body);
export const postSignOut = (): Promise<SignInState> => post("/api/signout", {});

/** Whether the server has a service worker for this page. Null when it gave no clear answer, for example because a proxy answered in its place. */
export const workerOffered = async (): Promise<boolean | null> => {
  const response = await send("/sw.js", { method: "HEAD" }).catch(() => null);
  if (response?.status === 404) return false;
  return response?.ok && /^text\/javascript\b/.test(response.headers.get("content-type") ?? "") ? true : null;
};

/** Tries what an address needs before people use it, and tells the server what this browser found. Nobody is signed in for that. The link ends with it. */
export async function checkAddress(token: string): Promise<AddressCheck[]> {
  const tell = async (body: AddressCheckRequest): Promise<AddressCheck[]> => {
    const response = await send(checkPath, { method: "POST", headers: { ...requestHeader, "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(longestWait) });
    const answer: unknown = await response.json().catch(() => null);
    const parsed = AddressCheckAnswer.safeParse(answer);
    if (response.ok && parsed.success) return parsed.data.checks;
    throw new RequestError(response.ok ? "unreadable" : "refused", problemIn(answer) || `HTTP ${response.status}`);
  };
  await tell({ token, step: "start" });
  const [socket, worker] = await Promise.all([soonOr(hearsSocket(token), longestWait), soonOr(startsWorker(), longestWait)]);
  return tell({ token, step: "report", secure: window.isSecureContext, socket: socket === true, worker: worker === true });
}
const checkPath = "/api/address-check";
function hearsSocket(token: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new WebSocket(socketAddress(`${checkPath}?${new URLSearchParams({ token })}`));
    socket.addEventListener("message", () => resolve(true));
    socket.addEventListener("close", () => resolve(false));
  });
}
/** Only a real worker shows whether the browser trusts the certificate: a person can wave a warning away for a page, but not for a worker. It is removed at once. */
async function startsWorker(): Promise<boolean> {
  const worker = await navigator.serviceWorker.register("/check-worker.js", { scope: "/address-check/", updateViaCache: "none" });
  await worker.unregister();
  return true;
}

/** The description of the HTTP API. It is the same for everyone and needs nobody's name, so the cookie stays behind. */
export const getApiDescription = async (): Promise<unknown> => {
  const response = await send("/api/v1/openapi.json", { credentials: "omit" });
  if (!response.ok) throw new RequestError("unreadable", `HTTP ${response.status}`);
  return response.json().catch(() => { throw new RequestError("unreadable", `HTTP ${response.status}`); });
};

/**
 * One request to the HTTP API, made as a program of the person's would make it: with an API key and never with the session's cookie,
 * so that the answer is the one that program will get. Only for the API reference in Settings. The key is used for this request and kept nowhere.
 */
export const askWithKey = async (path: string, key: string, body: string): Promise<{ status: number; body: string }> => {
  if (!path.startsWith("/api/v1/")) throw new RequestError("invalid", path);
  const response = await send(path, { method: "POST", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body });
  try {
    return { status: response.status, body: await response.text() };
  } catch {
    throw new RequestError("disconnected", "");
  }
};

export type Progress = (share: number) => void;

export const uploadFile = (conversationId: string, file: File, isPrivate: boolean, progress: Progress): Promise<Attachment> =>
  sendFile(`/api/upload?conversation=${encodeURIComponent(conversationId)}&name=${encodeURIComponent(file.name)}&private=${isPrivate ? 1 : 0}`, file, Attachment, progress);
/** Gives the server a smaller copy of an attached picture, which the model is shown in its place. */
export const uploadPictureView = (conversationId: string, attachmentId: string, copy: Blob): Promise<Attachment> =>
  sendFile(`/api/picture-view?${new URLSearchParams({ conversation: conversationId, attachment: attachmentId })}`, copy, Attachment, () => undefined);
/** The same for a file that a conversation made or a tool gave. */
export const uploadFileView = (conversationId: string, fileId: string, copy: Blob): Promise<MadeFile> =>
  sendFile(`/api/picture-view?${new URLSearchParams({ conversation: conversationId, file: fileId })}`, copy, MadeFile, () => undefined);
export const uploadProjectFile = (projectId: string, file: File, progress: Progress): Promise<ProjectFile> =>
  sendFile(`/api/project-file?project=${encodeURIComponent(projectId)}&name=${encodeURIComponent(file.name)}`, file, ProjectFile, progress);
/** Sends a skill to be checked. Nothing is installed until the check is confirmed. */
export const uploadSkill = (file: File): Promise<SkillScan> => sendFile(`/api/skill?name=${encodeURIComponent(file.name)}`, file, SkillScan, () => undefined);

/** Shows what a plugin would bring. Nothing is installed until the person agreed. */
export const uploadPlugin = (file: File): Promise<PluginScan> => sendFile(`/api/plugin?name=${encodeURIComponent(file.name)}`, file, PluginScan, () => undefined);

/** Reads a file with a list of memories. Nothing is kept until the person chooses to. */
export const uploadMemories = (file: File, skip: number): Promise<MemoryDrafts> =>
  sendFile(`/api/memory-import?${new URLSearchParams({ name: file.name, skip: String(skip) })}`, file, MemoryDrafts, () => undefined);
export const uploadWorkspace = (file: File, progress: Progress): Promise<UploadedWorkspace> => sendFile(`/api/workspace?name=${encodeURIComponent(file.name)}`, file, UploadedWorkspace, progress);

/** Puts one file into a workspace. `answers` are those to the questions it was refused with. */
export const uploadIntoWorkspace = (workspaceId: string, path: string, file: File, answers: readonly ("replace" | "evenIfHelper" | "evenIfActsLater")[]): Promise<SavedFile> =>
  sendFile(`/api/workspace-file?${new URLSearchParams({ workspace: workspaceId, path, ...Object.fromEntries(answers.map((answer) => [answer, "1"])) })}`, file, SavedFile, () => undefined);

/** Reads a connector bundle. Nothing is saved until the user chooses to. */
export const uploadBundle = (file: File): Promise<ConnectorDraft> => sendFile(`/api/connector-bundle?name=${encodeURIComponent(file.name)}`, file, ConnectorDraft, () => undefined);

/** Turns up to 28 seconds of sound into text. The server keeps neither. */
export async function sendSound(wav: Uint8Array<ArrayBuffer>, language: string | null): Promise<string> {
  const response = await send(`/api/voice/transcribe${language ? `?${new URLSearchParams({ language })}` : ""}`, { method: "POST", headers: { ...requestHeader, "content-type": "audio/wav" }, body: wav });
  const answer: unknown = await response.json().catch(() => null);
  if (response.ok && typeof answer === "object" && answer !== null && "text" in answer && typeof answer.text === "string") return answer.text;
  throw new RequestError(response.ok ? "unreadable" : "refused", problemIn(answer) || `HTTP ${response.status}`);
}
/** Has the server's voice say up to 1,000 characters. */
export async function fetchSpeech(text: string, voice: string, signal: AbortSignal): Promise<Blob> {
  const response = await send("/api/voice/speak", { method: "POST", headers: { ...requestHeader, "content-type": "application/json" }, body: JSON.stringify({ text, voice }), signal });
  if (!response.ok) throw new RequestError("refused", problemIn(await response.json().catch(() => null)) || `HTTP ${response.status}`);
  return response.blob().catch(() => { throw new RequestError("disconnected", ""); });
}

/** `fetch` cannot say how much of a body has been sent, so uploads use the older request object. */
function sendFile<T>(path: string, file: Blob, schema: { safeParse: (value: unknown) => { success: true; data: T } | { success: false } }, progress: Progress): Promise<T> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("POST", path);
    for (const [name, value] of Object.entries(requestHeader)) request.setRequestHeader(name, value);
    request.upload.addEventListener("progress", (event) => event.lengthComputable && progress(event.loaded / event.total));
    request.addEventListener("error", () => reject(new RequestError("disconnected", "")));
    request.addEventListener("load", () => {
      const ok = request.status >= 200 && request.status < 300;
      const body = readJson(request.responseText);
      const parsed = schema.safeParse(body);
      if (ok && parsed.success) return resolve(parsed.data);
      const reason = typeof body === "object" && body !== null && "reason" in body && typeof body.reason === "string" ? body.reason : "";
      reject(new RequestError(ok ? "unreadable" : "refused", problemIn(body) || `HTTP ${request.status}`, reason || null));
    });
    request.send(file);
  });
}

export const downloadAddress = (ticket: string): string => `/api/download/${encodeURIComponent(ticket)}`;

/** Where a picture is: an attachment, a file made in a conversation, or a file of a workspace. */
export type PictureOf = { conversationId: string; attachmentId: string } | { conversationId: string; fileId: string } | { workspaceId: string; path: string };
/** For an `<img>`. `view` prefers the smaller copy, where there is one. */
export const pictureAddress = (of: PictureOf, view = false): string => {
  const place: Record<string, string> = "workspaceId" in of ? { workspace: of.workspaceId, path: of.path } : { conversation: of.conversationId, ...("fileId" in of ? { file: of.fileId } : { attachment: of.attachmentId }) };
  return `/api/picture?${new URLSearchParams({ ...place, ...(view ? { view: "1" } : {}) })}`;
};

/** The picture itself, to work on it here. */
export const getPicture = async (of: PictureOf): Promise<Blob> => {
  const response = await send(pictureAddress(of));
  if (!response.ok) throw new RequestError("refused", `HTTP ${response.status}`);
  return response.blob();
};

type Waiting = { method: MethodName; resolve: (value: unknown) => void; reject: (reason: RequestError) => void };
export type ClientListener = { status: (status: ConnectionStatus, retryAt: number | null) => void; event: (event: PushedEvent) => void };

const signedOutCode = 4401;
const firstDelay = 500;
const longestDelay = 20_000;
/** A page hidden for longer may have lost its connection without a word. */
const longHidden = 20_000;
const answersWithin = 3_000;

export class ProtocolClient {
  #socket: WebSocket | null = null;
  #listener: ClientListener;
  #waiting = new Map<number, Waiting>();
  #nextId = 1;
  #delay = firstDelay;
  #timer: ReturnType<typeof setTimeout> | undefined;
  /** Until it is first told to connect, and after it was told to stop. */
  #stopped = true;

  constructor(listener: ClientListener) {
    this.#listener = listener;
  }

  connect(): void {
    clearTimeout(this.#timer);
    this.#stopped = false;
    this.#dropSocket();
    this.#listener.status("connecting", null);
    const socket = new WebSocket(socketAddress("/api/protocol"));
    this.#socket = socket;
    socket.addEventListener("message", (message) => {
      if (socket !== this.#socket) return;
      const parsed = ServerMessage.safeParse(readJson(message.data));
      if (!parsed.success) {
        // A message this build cannot read means the two sides no longer match.
        console.warn("Unreadable message from the server", parsed.error.issues);
        this.#rejectUnreadable(message.data);
        return;
      }
      const data = parsed.data;
      if ("hello" in data) {
        if (data.hello.protocolVersion !== PROTOCOL_VERSION) return this.#stop("outdated");
        this.#delay = firstDelay;
        this.#listener.status("open", null);
      } else if ("event" in data) this.#listener.event(data.event);
      else this.#settle(data);
    });
    socket.addEventListener("close", (event) => {
      if (socket !== this.#socket) return;
      this.#socket = null;
      this.#rejectAll();
      if (this.#stopped) return;
      if (event.code === signedOutCode) return this.#stop("signed-out");
      this.#retry();
    });
  }

  /** Tries again now instead of waiting for the back-off. */
  hurry(): void {
    if (this.#timer !== undefined && !this.#stopped) this.connect();
  }

  /** The person is back at the page, which was hidden for this many milliseconds. */
  returned(hiddenFor: number): void {
    if (this.#stopped) return;
    const socket = this.#socket;
    if (!socket) return this.connect();
    if (hiddenFor <= longHidden) return;
    if (socket.readyState !== WebSocket.OPEN) return this.connect();
    const timer = setTimeout(() => { if (socket === this.#socket) this.connect(); }, answersWithin);
    // Any answer will do, also a refusal.
    void this.request("server.info", {}).catch(() => undefined).finally(() => clearTimeout(timer));
  }

  close(): void {
    this.#stop("closed");
  }

  request<M extends MethodName>(method: M, params: Params<M>, confirm?: Confirm): Promise<Result<M>> {
    const socket = this.#socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) return Promise.reject(new RequestError("disconnected", ""));
    const id = this.#nextId++;
    const message: RequestMessage = confirm ? { id, method, params, confirm } : { id, method, params };
    return new Promise<Result<M>>((resolve, reject) => {
      // The result was checked against this method's schema in #settle.
      this.#waiting.set(id, { method, resolve: (value) => resolve(value as Result<M>), reject });
      socket.send(JSON.stringify(message));
    });
  }

  #settle(data: Extract<ServerMessage, { id: number }>): void {
    const waiting = this.#waiting.get(data.id);
    if (!waiting) return;
    this.#waiting.delete(data.id);
    if ("error" in data) return waiting.reject(new RequestError(data.error.code, data.error.message));
    const parsed = methods[waiting.method].result.safeParse(data.result);
    if (parsed.success) return waiting.resolve(parsed.data);
    console.warn(`Unreadable result for ${waiting.method}`, parsed.error.issues);
    waiting.reject(new RequestError("unreadable", ""));
  }

  #retry(): void {
    const wait = this.#delay * (0.75 + Math.random() / 2);
    this.#delay = Math.min(this.#delay * 2, longestDelay);
    this.#listener.status("waiting", Date.now() + wait);
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      void this.#reconnect();
    }, wait);
  }

  /** A refused upgrade looks like any other failure to a browser, so ask first whether the session still holds. */
  async #reconnect(): Promise<void> {
    try {
      const session = await getSession();
      // Whoever came back to the page meanwhile has begun a connection already.
      if (this.#stopped || this.#socket) return;
      if (session.protocolVersion !== PROTOCOL_VERSION) return this.#stop("outdated");
      if (session.state !== "signed-in") return this.#stop("signed-out");
      this.connect();
    } catch {
      if (!this.#stopped && !this.#socket) this.#retry();
    }
  }

  #stop(status: ConnectionStatus): void {
    this.#stopped = true;
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#dropSocket();
    this.#listener.status(status, null);
  }

  #dropSocket(): void {
    const socket = this.#socket;
    this.#socket = null;
    socket?.close();
    this.#rejectAll();
  }

  #rejectAll(): void {
    const waiting = [...this.#waiting.values()];
    this.#waiting.clear();
    for (const entry of waiting) entry.reject(new RequestError("disconnected", ""));
  }

  #rejectUnreadable(raw: unknown): void {
    const data = readJson(raw);
    if (typeof data !== "object" || data === null || !("id" in data) || typeof data.id !== "number") return;
    this.#waiting.get(data.id)?.reject(new RequestError("unreadable", ""));
    this.#waiting.delete(data.id);
  }
}

function socketAddress(path: string): URL {
  const address = new URL(path, location.href);
  address.protocol = address.protocol === "https:" ? "wss:" : "ws:";
  return address;
}

/** What the server says is wrong, in an answer that is not what was asked for. */
const problemIn = (body: unknown): string => (typeof body === "object" && body !== null && "problem" in body && typeof body.problem === "string" ? body.problem : "");

function readJson(raw: unknown): unknown {
  if (typeof raw !== "string") return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
