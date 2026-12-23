import type { CommentTarget } from "@newharness/protocol";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { call, explain } from "../state/calls.ts";
import { closeComment, commentBox, comments, loadComments, type OpenComment } from "../state/comments.ts";
import { createStore, useStore } from "../state/store.ts";
import { showToast } from "../state/toasts.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { TextArea } from "../ui/field.tsx";
import { useNarrow } from "../ui/narrow.ts";

const words = strings.comments;
const longest = 2000;

/** `at` is the line that has the focus or would get it, `anchor` the one the choice began at. */
type Picking = { at: number | null; anchor: number | null };
const Place = createContext(createStore<Picking>({ at: null, anchor: null }));

/**
 * Makes the line numbers in it, each a `LineNumber`, ways to choose lines: a tap for one, a drag or Shift and an arrow key for several.
 * `lines` are all that can be chosen, in order. A choice reaches only over lines that follow each other, so a number left out ends it.
 */
export function LinePicker({ lines, onPick, children }: { lines: readonly number[]; onPick: (from: number, to: number) => void; children: ReactNode }) {
  const element = useRef<HTMLDivElement>(null);
  const [place] = useState(() => createStore<Picking>({ at: lines[0] ?? null, anchor: lines[0] ?? null }));
  const known = useMemo(() => new Map(lines.map((line, index) => [line, index])), [lines]);
  /** Where a drag began, across. A finger may slip sideways off the numbers. */
  const drag = useRef<{ x: number } | null>(null);
  /** A drag has opened the box already, so the click that ends it does not. */
  const done = useRef(false);

  useEffect(() => {
    const { at } = place.get();
    if (at === null || !known.has(at)) place.set({ at: lines[0] ?? null, anchor: lines[0] ?? null });
  }, [place, lines, known]);

  const numberOf = (target: EventTarget | null): { line: number; button: HTMLElement } | null => {
    const button = target instanceof Element ? target.closest<HTMLElement>("[data-line]") : null;
    return button && element.current?.contains(button) ? { line: Number(button.dataset.line), button } : null;
  };
  const focus = (line: number): boolean => {
    const button = element.current?.querySelector<HTMLElement>(`[data-line="${line}"]`);
    button?.focus();
    return button != null;
  };
  /** The line nearest to `to` that a choice from `anchor` can reach. */
  const reach = (anchor: number, to: number): number => {
    const step = Math.sign(to - anchor);
    let at = anchor;
    while (at !== to && known.has(at + step)) at += step;
    return at;
  };
  const extend = (to: number): void => place.set((state) => (state.anchor === null ? state : { ...state, at: reach(state.anchor, to) }));
  const pick = (): void => {
    const { at, anchor } = place.get();
    if (at === null || anchor === null) return;
    // Safari gives a button that is clicked no focus, and the box gives it back to whatever has it now.
    focus(at);
    place.set({ at, anchor: at });
    onPick(Math.min(at, anchor), Math.max(at, anchor));
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    done.current = false;
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    const from = numberOf(event.target);
    if (!step || !from) return;
    event.preventDefault();
    const next = lines[(known.get(from.line) ?? 0) + step];
    if (next === undefined || (event.shiftKey && next !== from.line + step)) return;
    const { anchor } = place.get();
    place.set({ at: next, anchor: event.shiftKey ? anchor : next });
    // Far down in a long text the next one may not be drawn yet.
    if (!focus(next)) place.set({ at: from.line, anchor });
  };
  const onPointerDown = (event: PointerEvent): void => {
    done.current = false;
    const pressed = numberOf(event.target);
    if (!pressed || event.button !== 0 || !event.isPrimary) return;
    if (event.shiftKey) return extend(pressed.line);
    place.set({ at: pressed.line, anchor: pressed.line });
    drag.current = { x: event.clientX };
    pressed.button.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent): void => {
    const over = drag.current && numberOf(document.elementFromPoint(drag.current.x, event.clientY));
    if (over) extend(over.line);
  };
  return (
    <div
      ref={element} onKeyDown={onKeyDown} onPointerDown={onPointerDown} onPointerMove={onPointerMove}
      onPointerUp={() => {
        const { at, anchor } = place.get();
        if (drag.current && at !== anchor) { done.current = true; pick(); }
        drag.current = null;
      }}
      onPointerCancel={() => { drag.current = null; place.set(({ at }) => ({ at, anchor: at })); }}
      onFocus={({ target }) => { const own = numberOf(target); if (own && own.line !== place.get().at) place.set({ at: own.line, anchor: own.line }); }}
      // One tap opens the box here and not when the finger is lifted, or the click that follows would land in the box.
      onClick={({ target }) => {
        const own = numberOf(target);
        if (!own || done.current) { done.current = false; return; }
        if (own.line !== place.get().at) place.set({ at: own.line, anchor: own.line });
        pick();
      }}
    >
      <Place value={place}>{children}</Place>
    </div>
  );
}

/** The number of a line in a `LinePicker`. Only one of them is reached with Tab; arrow keys lead to the others. */
export function LineNumber({ line, label = words.line(line), children = line }: { line: number; label?: string; children?: ReactNode }) {
  const place = useContext(Place);
  const isStop = useStore(place, ({ at }) => at === line);
  const isPicked = useStore(place, ({ at, anchor }) => at !== null && anchor !== null && at !== anchor && line >= Math.min(at, anchor) && line <= Math.max(at, anchor));
  return <button type="button" className={isPicked ? "line-number line-picked" : "line-number"} data-line={line} tabIndex={isStop ? 0 : -1} aria-label={label} title={label}>{children}</button>;
}

/** Which lines a comment is about, in words. */
export const placeOf = ({ kind, path, side, from, to }: CommentTarget): string => words.place(kind === "plan" ? words.plan : path, kind !== "plan" && side === "old", from, to);
export const Quote = ({ target }: { target: CommentTarget }) => <pre className="subject comment-quote" tabIndex={0} role="region" aria-label={words.quote}><code>{target.quote}</code></pre>;

/** The box for a comment, wherever its lines were chosen. It belongs to the conversation on screen. */
export function CommentBox({ conversationId }: { conversationId: string }) {
  const open = useStore(commentBox);
  useEffect(() => closeComment, []);
  return open?.conversationId === conversationId ? <CommentForm open={open} /> : null;
}

function CommentForm({ open: { conversationId, target, shortened, comment } }: { open: OpenComment }) {
  const [text, setText] = useState(comment?.text ?? "");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const isNarrow = useNarrow();
  const { length } = text.trim();
  const tooLong = length > longest ? words.tooLong(length.toLocaleString("en-US")) : null;
  const reason = busy ? words.saving : length === 0 ? words.missing : tooLong;
  const save = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      await call("comments.save", { conversationId, target, text, ...(comment && { id: comment.id, version: comment.version }) });
      closeComment();
      if (comment || !isNarrow) return;
      // On a phone the side panel covers the place where the comments wait.
      await loadComments(conversationId);
      showToast("info", words.added(comments.get().list.filter((each) => each.state === "draft").length));
    } catch (error) {
      setProblem(explain(error));
      setBusy(false);
    }
  };
  return (
    <Dialog title={words.title} onClose={closeComment} unsaved={text.trim() !== (comment?.text ?? "")}>
      <form onSubmit={(event) => { event.preventDefault(); if (!reason) void save(); }}>
        <p className="comment-place">{placeOf(target)}</p>
        <Quote target={target} />
        {shortened && <p className="help">{words.shortened(target.from, target.to)}</p>}
        <TextArea data-autofocus label={words.text} rows={4} value={text} onChange={setText} problem={tooLong} />
        <p role="alert" className="problem">{problem}</p>
        <div className="dialog-actions">
          <Button onClick={closeComment}>{strings.cancel}</Button>
          <Button type="submit" look="primary" needsServer blocked={reason}>{busy ? words.saving : comment ? words.save : words.add}</Button>
        </div>
      </form>
    </Dialog>
  );
}
