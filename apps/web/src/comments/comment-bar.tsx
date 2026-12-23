import type { LineComment } from "@newharness/protocol";
import { useState } from "react";
import { attempt, call } from "../state/calls.ts";
import { openComment } from "../state/comments.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { ConfirmDialog, Dialog } from "../ui/dialog.tsx";
import { placeOf, Quote } from "./comment-box.tsx";

const words = strings.comments;

/** Says above the message box how many comments wait. "Send" sends the message box, with which they go. `onGone`: the bar is about to disappear with the focus in it. */
export function CommentBar({ conversationId, waiting, blocked, onGone }: { conversationId: string; waiting: LineComment[]; blocked: string | null; onGone: () => void }) {
  const [isListed, setListed] = useState(false);
  const [removing, setRemoving] = useState<LineComment | "all" | null>(null);
  if (waiting.length === 0) return null;
  const { length } = waiting;
  const remove = (id: string | null): void => void attempt(async () => {
    await call("comments.remove", { conversationId, id });
    setRemoving(null);
    if (id === null || length === 1) onGone();
  });
  return (
    <div className="comment-bar" role="group" aria-label={words.bar}>
      <strong role="status">{words.count(length)}</strong>
      <Button small look="quiet" onClick={() => setListed(true)}>{words.show}</Button>
      <Button small look="quiet" needsServer onClick={() => setRemoving("all")}>{words.discard}</Button>
      <Button small type="submit" needsServer blocked={blocked} aria-label={words.sendNamed(length)} onClick={onGone}>{words.send}</Button>
      {isListed && (
        <Dialog wide title={words.count(length)} onClose={() => setListed(false)}>
          <ul className="comment-list">
            {waiting.map((comment) => {
              const place = placeOf(comment.target);
              return (
                <li key={comment.id}>
                  <p className="comment-place">{place}</p>
                  <Quote target={comment.target} />
                  <p className="pre-line">{comment.text}</p>
                  <div className="card-actions">
                    <Button small aria-label={words.of(words.edit, place)} onClick={() => openComment(comment.target, comment)}>{words.edit}</Button>
                    <Button small needsServer aria-label={words.of(words.remove, place)} onClick={() => setRemoving(comment)}>{words.remove}</Button>
                  </div>
                </li>
              );
            })}
          </ul>
        </Dialog>
      )}
      {removing === "all" && <ConfirmDialog danger title={words.discardTitle(length)} text={words.discardText} action={words.discard} onClose={() => setRemoving(null)} onConfirm={() => remove(null)} />}
      {removing !== null && removing !== "all" && <ConfirmDialog danger title={words.removeTitle} text={words.removeText} action={words.remove} onClose={() => setRemoving(null)} onConfirm={() => remove(removing.id)} />}
    </div>
  );
}
