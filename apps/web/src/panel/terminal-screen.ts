import { FitAddon } from "@xterm/addon-fit";
import { type ILink, type ITheme, Terminal as Screen } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { RequestError } from "../protocol-client.ts";
import { call } from "../state/calls.ts";
import { onOutput } from "../state/terminals.ts";
import { strings } from "../strings.ts";

/** With more than this that waits to be drawn, it is dropped and asked for again: what is no longer kept by then was gone from the screen anyway. */
const mostWaiting = 500 * 1024;
const mostTyped = 60_000;
/** Rows of one wrapped line that are looked through for addresses. */
const mostWrapped = 20;
const [mostColumns, mostRows] = [400, 200];

type Output = { seq: number; text: string };
type Size = { cols: number; rows: number };
export type ScreenEvents = {
  onSelect: (text: string) => void;
  onLink: (address: string) => void;
  /** The server does not know this terminal any more. */
  onGone: () => void;
  onProblem: (error: unknown) => void;
};
export type TerminalView = {
  /** Begins to draw, or goes on after the connection was lost. */
  attach: () => void;
  /** Another page, or this one, gave it another size. */
  resized: (size: Size) => void;
  /** Whether what is typed goes anywhere. */
  setOpen: (open: boolean) => void;
  setReadAloud: (on: boolean) => void;
  setColours: () => void;
  focus: () => void;
  dispose: () => void;
};

const isError = (error: unknown, code: string): boolean => error instanceof RequestError && error.code === code;
const coloursOf = (place: HTMLElement): ITheme => {
  const { color, backgroundColor } = getComputedStyle(place);
  return { foreground: color, background: backgroundColor, cursor: color, cursorAccent: backgroundColor, selectionBackground: "#5b8def66" };
};

/** Questions that a program can put to a terminal are not answered: the answer would arrive as if it had been typed, also for a file that is only shown. */
function answerNothing({ parser }: Screen): void {
  for (const id of [{ final: "c" }, { prefix: ">", final: "c" }, { prefix: "=", final: "c" }, { final: "n" }, { prefix: "?", final: "n" }, { final: "t" }, { intermediates: "$", final: "p" }, { prefix: "?", intermediates: "$", final: "p" }]) parser.registerCsiHandler(id, () => true);
  parser.registerDcsHandler({ intermediates: "$", final: "q" }, () => true);
  for (const id of [4, 10, 11, 12]) parser.registerOscHandler(id, (data) => data.includes("?"));
  // The clipboard belongs to the person.
  parser.registerOscHandler(52, () => true);
}

/** The web addresses in the line that `row` belongs to, over all rows that it was wrapped to. Rows and columns count from 1. */
function addressesAt({ buffer: { active }, cols }: Screen, row: number, open: (address: string) => void): ILink[] {
  let first = row - 1;
  while (first > 0 && row - first < mostWrapped && active.getLine(first)?.isWrapped) first -= 1;
  let text = "";
  /** Where each character of `text` stands. */
  const places: { x: number; y: number }[] = [];
  for (let y = first; y < first + mostWrapped && (y === first || active.getLine(y)?.isWrapped); y += 1) {
    for (let x = 0; x < cols; x += 1) {
      const cell = active.getLine(y)?.getCell(x);
      // The second half of a wide character.
      if (!cell || cell.getWidth() === 0) continue;
      const chars = cell.getChars() || " ";
      text += chars;
      for (let at = 0; at < chars.length; at += 1) places.push({ x: x + 1, y: y + 1 });
    }
  }
  return [...text.matchAll(/\bhttps?:\/\/[^\s"'<>`]+/gi)].flatMap(({ 0: found, index }) => {
    const address = found.replace(/[.,;:!?)\]}]+$/, "");
    const [start, end] = [places[index], places[index + address.length - 1]];
    return start && end && URL.canParse(address) ? [{ text: address, range: { start, end }, activate: () => open(address) }] : [];
  });
}

/** Draws one terminal in `place`. Loaded when the first one is shown. */
export function drawTerminal(place: HTMLElement, id: string, { cols, rows, label, isAloud, isLines }: Size & { label: string; isAloud: boolean; /** It only shows what is printed. Lines are typed below it. */ isLines: boolean }, events: ScreenEvents): TerminalView {
  const screen = new Screen({
    cols, rows, scrollback: 5000, fontSize: 13, fontFamily: getComputedStyle(place).fontFamily, cursorBlink: false, screenReaderMode: isAloud, theme: coloursOf(place),
    // Programs choose colours for a dark screen. On a light one they stay readable.
    minimumContrastRatio: 4.5,
    linkHandler: { activate: (_event, address) => { if (/^https?:\/\//i.test(address)) events.onLink(address); } },
  });
  const fit = new FitAddon();
  screen.loadAddon(fit);
  answerNothing(screen);
  screen.registerLinkProvider({ provideLinks: (row, found) => found(addressesAt(screen, row, events.onLink)) });
  screen.open(place);
  screen.textarea?.setAttribute("aria-label", label);

  let isDisposed = false;
  let size: Size = { cols, rows };
  /** The last part that was drawn, that was taken in, and that the server was told of. */
  let [drawn, taken, told] = [0, 0, 0];
  let waiting: Output[] = [];
  /** The part that is being drawn right now. */
  let drawing: number | null = null;
  /** Each attempt to attach has a number, so that a late answer to an old one is passed over. */
  let round = 0;
  /** What comes before the answer. Null once it is there. */
  let early: Output[] | null = [];

  let isTelling = false;
  const tell = async (): Promise<void> => {
    if (isTelling) return;
    isTelling = true;
    try {
      while (told < drawn && !isDisposed) {
        const seq = drawn;
        await call("terminals.seen", { id, seq });
        told = seq;
      }
    } catch { /* The next part that is drawn says it again. */ } finally { isTelling = false; }
  };
  const draw = (): void => {
    if (drawing !== null || isDisposed) return;
    const next = waiting.shift();
    if (!next) return;
    drawing = next.seq;
    screen.write(next.text, () => {
      drawn = Math.max(drawn, next.seq);
      drawing = null;
      void tell();
      draw();
    });
  };
  const take = (output: Output): void => {
    if (early) { early.push(output); return; }
    if (output.seq <= taken) return;
    if (output.seq !== taken + 1 || waiting.reduce((sum, { text }) => sum + text.length, output.text.length) > mostWaiting) { attach(); return; }
    taken = output.seq;
    waiting.push(output);
    draw();
  };
  const attach = (): void => {
    const mine = ++round;
    // What is being drawn right now cannot be taken back, so it is not asked for again.
    const after = drawing ?? drawn;
    waiting = [];
    early = [];
    call("terminals.attach", { id, ...(after > 0 && { afterSeq: after }) }).then(({ text, seq, cut }) => {
      if (mine !== round || isDisposed) return;
      const held = early ?? [];
      early = null;
      taken = seq;
      waiting.push({ seq, text: (cut ? `\r\n${strings.terminals.cut}\r\n` : "") + text });
      draw();
      for (const each of held) take(each);
      fitHere();
    }, (error: unknown) => {
      if (mine !== round || isDisposed) return;
      if (isError(error, "not-found")) events.onGone();
      // The connection comes back by itself, and then it is attached again.
      else if (!isError(error, "disconnected")) events.onProblem(error);
    });
  };

  const fitHere = (): void => {
    const wanted = place.offsetWidth > 0 && place.offsetHeight > 0 ? fit.proposeDimensions() : undefined;
    if (!wanted || !Number.isFinite(wanted.cols) || !Number.isFinite(wanted.rows)) return;
    const next = { cols: Math.min(mostColumns, Math.max(2, wanted.cols)), rows: Math.min(mostRows, Math.max(1, wanted.rows)) };
    if (screen.cols !== next.cols || screen.rows !== next.rows) screen.resize(next.cols, next.rows);
    // With nothing to tell it to, only this page changes. The note below it would cover the last rows otherwise.
    if (screen.options.disableStdin || (next.cols === size.cols && next.rows === size.rows)) return;
    size = next;
    // One that has just ended needs no size.
    call("terminals.resize", { id, ...next }).catch(() => undefined);
  };
  let settling: ReturnType<typeof setTimeout> | undefined;
  const observer = new ResizeObserver(() => { clearTimeout(settling); settling = setTimeout(() => { if (!early || screen.options.disableStdin) fitHere(); }, 80); });
  observer.observe(place);
  // Of two pages that show it, the one in use gives the size.
  screen.textarea?.addEventListener("focus", () => { if (!early) fitHere(); });

  /** One piece after the other, so that what was typed arrives in its order. */
  let typed = "";
  let isSending = false;
  const send = async (): Promise<void> => {
    if (isSending) return;
    isSending = true;
    try {
      while (typed && !isDisposed) {
        // A character of two halves stays whole.
        const end = /[\uD800-\uDBFF]/.test(typed.charAt(mostTyped - 1)) ? mostTyped - 1 : mostTyped;
        const text = typed.slice(0, end);
        typed = typed.slice(end);
        await call("terminals.input", { id, text });
      }
    } catch (error) {
      typed = "";
      if (!["disconnected", "not-found", "conflict"].some((code) => isError(error, code))) events.onProblem(error);
    } finally { isSending = false; }
  };
  screen.onData((data) => { typed += data; void send(); });
  screen.onSelectionChange(() => events.onSelect(screen.getSelection()));
  let wasEscape = false;
  screen.attachCustomKeyEventHandler(({ type, key, shiftKey }) => {
    // Only the keys that scroll. All others stay with the browser, so that Tab goes on and Ctrl+C copies.
    if (isLines) return shiftKey && /^(PageUp|PageDown|Home|End)$/.test(key);
    if (type !== "keydown" || key === "Shift") return true;
    const leaves = key === "Tab" && wasEscape;
    wasEscape = key === "Escape";
    return !leaves;
  });
  const deaf = onOutput(id, take);

  return {
    attach,
    resized: (next) => { size = next; if (screen.cols !== next.cols || screen.rows !== next.rows) screen.resize(next.cols, next.rows); },
    setOpen: (open) => { screen.options.disableStdin = !open; },
    setReadAloud: (on) => { screen.options.screenReaderMode = on; },
    setColours: () => { screen.options.theme = coloursOf(place); },
    focus: () => screen.focus(),
    dispose: () => {
      isDisposed = true;
      clearTimeout(settling);
      observer.disconnect();
      deaf();
      screen.dispose();
      // Without a connection the server knows by itself that this page is gone.
      call("terminals.detach", { id }).catch(() => undefined);
    },
  };
}
