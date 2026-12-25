import type { Review } from "@newharness/protocol";
import { useId, useState } from "react";
import { attempt, explain } from "../state/calls.ts";
import { startReview, type Starting, starting } from "../state/reviews.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { TextField } from "../ui/field.tsx";
import { ActionButton } from "../ui/parts.tsx";
import "../styles/reviews.css";

const words = strings.reviews;
/** The server's limits. It counts by itself and leaves out what nobody wrote by hand, so what is ticked here is never refused here. */
const mostLines = 3000, longestWish = 500;
const depths = ["quick", "full"] as const;
const count = (lines: number): string => lines.toLocaleString("en");

/** The choice that was asked for last, wherever that was. */
export function StartReview() {
  const asked = useStore(starting);
  return asked && <StartDialog key={`${asked.workspaceId} ${asked.conversationId}`} asked={asked} onClose={() => starting.set(null)} />;
}

function StartDialog({ asked, onClose }: { asked: Starting; onClose: () => void }) {
  const group = useId();
  const [depth, setDepth] = useState<Review["depth"]>("quick");
  const [wish, setWish] = useState(asked.wish);
  const [problem, setProblem] = useState<string | null>(null);
  const [ticked, setTicked] = useState<readonly string[]>([]);
  const all = asked.files.reduce((sum, { lines }) => sum + lines, 0), isLarge = all > mostLines;
  const chosen = asked.files.filter(({ path }) => ticked.includes(path)).reduce((sum, { lines }) => sum + lines, 0);
  const isTooLong = wish.trim().length > longestWish;
  const start = (): Promise<unknown> => attempt(async () => {
    setProblem(null);
    await startReview({ ...asked, wish }, depth, isLarge ? [...ticked] : undefined);
    onClose();
  }, (text) => setProblem(text));
  return (
    <Dialog title={words.title} onClose={onClose}>
      <p>{words.lead}</p>
      <div className="review-depths" role="radiogroup" aria-label={words.depth}>
        {depths.map((each) => (
          <label key={each} className="radio-card">
            <input type="radio" name={group} checked={each === depth} onChange={() => setDepth(each)} />
            <span><strong>{words[each]}</strong><small>{words[`${each}Text`]}</small></span>
          </label>
        ))}
      </div>
      <TextField label={words.wish} help={words.wishHelp} value={wish} problem={isTooLong ? words.wishTooLong : null} onChange={setWish} />
      {isLarge && (
        <fieldset className="commit-files">
          <legend>{words.tooMany(count(all))} <span className="help" role="status">{words.chosen(count(chosen))}</span></legend>
          <ul>
            {asked.files.map(({ path, lines }) => (
              <li key={path}><label className="radio"><input type="checkbox" checked={ticked.includes(path)} onChange={(event) => setTicked(event.target.checked ? [...ticked, path] : ticked.filter((each) => each !== path))} /><span><code>{path}</code> <small>{words.changedLines(count(lines))}</small></span></label></li>
            ))}
          </ul>
        </fieldset>
      )}
      {problem && <p className="problem" role="alert">{problem}</p>}
      <div className="dialog-actions">
        <Button onClick={onClose}>{strings.cancel}</Button>
        <ActionButton look="primary" needsServer busyLabel={words.starting} blocked={isTooLong ? words.wishTooLong : isLarge && !ticked.length ? words.noFiles : null} action={start}>{words.start}</ActionButton>
      </div>
    </Dialog>
  );
}

/** `/review`, with what to look for especially. With such words it starts at once; without them the person chooses. */
export async function reviewCommand(asked: Starting | null, refuse: (text: string) => void): Promise<void> {
  if (!asked) return refuse(words.noWorkspace);
  if (!asked.wish || asked.wish.length > longestWish) return starting.set(asked);
  await startReview(asked, "quick").catch((error: unknown) => {
    // Perhaps only some of the files can be read. The choice says so, and keeps the words.
    starting.set(asked);
    refuse(explain(error));
  });
}
