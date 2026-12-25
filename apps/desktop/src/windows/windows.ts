import { strings } from "../strings/en.ts";
import { linesOf, type Piece, piecesOf } from "./codes.ts";
import type { AddressFacts, Answer, Calls, ConnectFacts, FolderAction, FolderChoice, FolderFacts, FolderState, KeyFacts, Question } from "./shapes.ts";

/**
 * The script of the app's own windows. A text from outside becomes text and never markup: there is no way here that reads HTML, and the content policy
 * refuses one too.
 */
const { own } = window as unknown as { own: Calls };
const words = strings.windows;

const at = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const found = document.getElementById(id);
  if (!found) throw new Error(`This window has no ${id}.`);
  return found as T;
};
function make<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", ...inside: (Node | string)[]): HTMLElementTagNameMap[K] {
  const made = document.createElement(tag);
  made.className = className;
  made.append(...inside);
  return made;
}
const nodesOf = (pieces: Piece[]): (Node | string)[] => pieces.map(({ text, isCode }) => (isCode ? make("span", "code", text) : text));
/** A title, a path or a name that somebody else chose. */
const showOutside = (element: HTMLElement, text: string): void => element.replaceChildren(...nodesOf(piecesOf(text, true)));

/** The same for a name that is only heard. */
const heard = (text: string): string => piecesOf(text, true).map((each) => each.text).join("");

/** Enter alone never agrees to anything: this takes a click, or going to the button and pressing Space. */
function onAgree(button: HTMLElement, agree: () => void): void {
  button.addEventListener("keydown", (event) => { if (event.key === "Enter") event.preventDefault(); });
  button.addEventListener("click", agree);
}
const onEscape = (act: () => void): void => document.addEventListener("keydown", (event) => { if (event.key === "Escape" && !event.isComposing) act(); });

async function address(): Promise<void> {
  const known = (await own.read()) as AddressFacts;
  const field = at<HTMLInputElement>("address"), go = at("go"), problem = at("problem");
  field.value = known.address;
  field.placeholder = words.addressExample;
  at("reason").textContent = known.problem;
  const name = (): void => { go.textContent = known.problem && field.value.trim() === known.address ? strings.again : words.goOn; };
  field.addEventListener("input", () => { problem.textContent = ""; field.removeAttribute("aria-invalid"); name(); });
  name();
  at("form").addEventListener("submit", (event) => {
    event.preventDefault();
    void own.answer?.(field.value).then((said) => {
      if (typeof said !== "string") return;
      problem.textContent = said;
      field.setAttribute("aria-invalid", "true");
      field.focus();
    });
  });
  field.focus();
}

async function connect(): Promise<void> {
  const facts = (await own.read()) as ConnectFacts;
  for (const name of ["server", "account", "words"] as const) showOutside(at(name), facts[name]);
  const refuse = (): void => void own.answer?.(false);
  at("no").addEventListener("click", refuse);
  onEscape(refuse);
  onAgree(at("yes"), () => void own.answer?.(true));
  at("title").focus();
}

async function folder(): Promise<void> {
  const facts = (await own.read()) as FolderFacts;
  const name = at<HTMLInputElement>("name"), problem = at("problem");
  showOutside(at("path"), facts.path);
  name.value = facts.name;
  name.addEventListener("input", () => { problem.textContent = ""; name.removeAttribute("aria-invalid"); });
  const refuse = (): void => void own.answer?.(null);
  at("no").addEventListener("click", refuse);
  onEscape(refuse);
  onAgree(at("yes"), () => {
    const mode = document.querySelector<HTMLInputElement>("input[name=mode]:checked")?.value as FolderChoice["mode"];
    void own.answer?.({ name: name.value, mode } satisfies FolderChoice).then((said) => {
      if (typeof said !== "string") return;
      problem.textContent = said;
      name.setAttribute("aria-invalid", "true");
      name.focus();
    });
  });
  at("title").focus();
}

/** So many lines stand in one block, which is laid out only when it is looked at. */
const blockSize = 200;

async function question(): Promise<void> {
  const asked = (await own.read()) as Question;
  showOutside(at("title"), asked.title);
  for (const [label, text] of [[words.server, asked.server], [words.chat, asked.chat]] as const) {
    if (!text) continue;
    const value = make("dd", "outside");
    showOutside(value, text);
    at("about").append(make("div", "", make("dt", "", label), value));
  }
  at("note").textContent = asked.note ?? "";

  const subject = at("subject"), lines = linesOf(asked.subject, asked.kind === "diff");
  for (let from = 0; from < lines.length; from += blockSize)
    subject.append(make("div", "block", ...lines.slice(from, from + blockSize).map(({ sign, pieces }) => make(sign === "+" ? "ins" : sign === "-" ? "del" : "div", "outside", ...nodesOf(pieces)))));
  const measure = (): void => { at("length").textContent = subject.scrollHeight > subject.clientHeight + 1 ? words.more(asked.subject.split("\n").length, asked.subject.length) : ""; };

  const why = at<HTMLInputElement>("why"), no = at("no"), yes = at("yes");
  no.textContent = asked.no ?? strings.refuse;
  yes.textContent = asked.yes ?? strings.allow;
  why.hidden = !asked.asksWhy;
  const answer = (allow: boolean): void => void own.answer?.({ allow, feedback: allow || why.hidden ? "" : why.value } satisfies Answer);
  no.addEventListener("click", () => answer(false));
  onEscape(() => answer(false));
  onAgree(yes, () => answer(true));
  at("title").focus();
  new ResizeObserver(measure).observe(subject);
}

async function key(): Promise<void> {
  const field = at<HTMLInputElement>("keys"), problem = at("problem");
  const show = (value: unknown): void => {
    // Nothing comes back for what was pressed before the window took any key.
    if (!value) return;
    const facts = value as KeyFacts;
    field.value = facts.label || words.keyNone;
    problem.textContent = facts.problem;
    if (facts.problem) field.setAttribute("aria-invalid", "true"); else field.removeAttribute("aria-invalid");
  };
  show(await own.read());
  const send = (value: unknown): void => void own.answer?.(value).then(show);
  field.addEventListener("keydown", (event) => {
    const { code, ctrlKey: control, altKey: alt, shiftKey: shift, metaKey: meta } = event;
    // These lead on, or are only held.
    if (/^(?:Tab|Escape|Control|Shift|Alt|AltGraph|Meta|CapsLock|Fn)$/.test(event.key)) return;
    // With one of them held it can be a key of the menu, such as the one that ends the app.
    if ([control, alt, shift, meta].filter(Boolean).length > 1) event.preventDefault();
    if (event.repeat) return;
    // The letter that is on the key, also where Option or Shift make another sign of it.
    send({ code, letter: String.fromCharCode(event.keyCode), control, alt, shift, meta });
  });
  at("off").addEventListener("click", () => { send("off"); field.focus(); });
  const close = (): void => void own.answer?.("done");
  at("done").addEventListener("click", close);
  onEscape(close);
  field.focus();
}

type Shown = { box: HTMLElement; update(state: FolderState): void };
const time = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** Each folder and each line keeps its own element through every change, so a click never lands on another one than the person aimed at. */
function showFolder(id: string): Shown {
  const button = (text: string, action: FolderAction): HTMLButtonElement => {
    const made = make("button", "small", text);
    made.type = "button";
    made.addEventListener("click", () => { if (made.ariaDisabled !== "true") void own.act?.(action); });
    return made;
  };
  const name = make("h2", "outside"), path = make("p", "outside mono help"), mode = make("span"), now = make("span", "help");
  now.role = "status";
  name.id = `name-${id}`;
  const pause = button(words.pause, { do: "pause", folderId: id }), resume = button(words.resume, { do: "resume", folderId: id }), remove = button(words.remove, { do: "remove", folderId: id });
  const turn = button(words.putBackTurn, { do: "putBackTurn", folderId: id }), all = button(words.putBackAll, { do: "putBackAll", folderId: id });
  const calls = make("ul", "calls"), lines = new Map<string, { line: HTMLElement; back: HTMLButtonElement }>();
  calls.tabIndex = 0;
  const box = make("section", "folder", make("div", "folder-head", name, mode, now, make("div", "actions", pause, resume, remove)), path, calls, make("div", "actions", turn, all));
  box.setAttribute("aria-labelledby", name.id);
  const update = (state: FolderState): void => {
    showOutside(name, state.name);
    // Several folders have the same buttons. A screen reader says which one a button is for.
    const folder = heard(state.name);
    for (const each of [pause, resume, remove, turn, all]) each.ariaLabel = words.forFolder(each.textContent ?? "", folder);
    calls.ariaLabel = words.forFolder(words.calls, folder);
    showOutside(path, state.path);
    mode.textContent = words.modes[state.mode];
    now.textContent = words.states[state.now];
    // A button that cannot be used now stays in its place and keeps the keyboard.
    pause.ariaDisabled = String(state.now === "paused" || state.now === "gone");
    resume.ariaDisabled = String(state.now !== "paused");
    turn.ariaDisabled = String(!state.canPutBackTurn);
    all.ariaDisabled = String(!state.canPutBackAll);
    const isAtEnd = calls.scrollTop + calls.clientHeight >= calls.scrollHeight - 4, isUsed = calls.matches(":hover, :focus-within");
    const there = new Set(state.calls.map((each) => each.id));
    for (const [key, { line }] of lines) if (!there.has(key)) { line.remove(); lines.delete(key); }
    for (const call of state.calls) {
      let known = lines.get(call.id);
      if (!known) {
        const back = button(words.putBack, { do: "putBack", folderId: id, callId: call.id }), text = make("span", "outside");
        showOutside(text, `${call.what} ${call.path}`);
        if (call.isRefused) text.append(` (${words.refused})`);
        const when = make("time", "", time.format(call.at));
        when.dateTime = new Date(call.at).toISOString();
        known = { line: make("li", "", when, text, back), back };
        lines.set(call.id, known);
        calls.append(known.line);
      }
      known.back.hidden = !call.canPutBack;
      known.back.ariaLabel = words.forFolder(`${words.putBack} ${heard(call.path)}`, folder);
    }
    if (!isUsed && (isAtEnd || !calls.dataset.seen)) calls.scrollTop = calls.scrollHeight;
    calls.dataset.seen = "yes";
  };
  return { box, update };
}

async function folders(): Promise<void> {
  const list = at("folders"), known = new Map<string, Shown>(), none = make("p", "help", words.noFolders);
  const update = (value: unknown): void => {
    const states = value as FolderState[], there = new Set(states.map(({ id }) => id)), isUsed = document.activeElement !== document.body;
    for (const [id, { box }] of known) if (!there.has(id)) { box.remove(); known.delete(id); }
    for (const state of states) {
      let shown = known.get(state.id);
      if (!shown) { shown = showFolder(state.id); known.set(state.id, shown); list.append(shown.box); }
      shown.update(state);
    }
    if (states.length) none.remove(); else list.append(none);
    // What had the keyboard is gone.
    if (isUsed && document.activeElement === document.body) at("title").focus();
  };
  own.onChange?.(update);
  update(await own.read());
  at("stop").addEventListener("click", () => void own.act?.({ do: "stopAll" }));
  at("title").focus();
}

const texts = words as unknown as Record<string, string>;
for (const each of document.querySelectorAll<HTMLElement>("[data-text]")) each.textContent = texts[each.dataset.text ?? ""] ?? "";
for (const each of document.querySelectorAll<HTMLElement>("[data-label]")) each.ariaLabel = texts[each.dataset.label ?? ""] ?? "";
for (const each of document.querySelectorAll<HTMLInputElement>("[data-placeholder]")) each.placeholder = texts[each.dataset.placeholder ?? ""] ?? "";
const start = { "/address.html": address, "/connect.html": connect, "/folder.html": folder, "/folders.html": folders, "/question.html": question, "/key.html": key }[location.pathname];
await start?.();
await own.shown();
