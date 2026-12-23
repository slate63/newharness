import type { BackgroundCommand, Result } from "@newharness/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { call } from "../state/calls.ts";
import { strings } from "../strings.ts";
import { useAttemptHere } from "../ui/attempt-here.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { ActionButton, CopyButton, Loading } from "../ui/parts.tsx";
import { useStillHere } from "../ui/still-here.ts";

const words = strings.commands;

/** What a command in the background has printed. It is read when the dialog opens, when the command ends, and when asked. */
export function OutputDialog({ conversationId, command, onClose }: { conversationId: string; command: BackgroundCommand; onClose: () => void }) {
  const { handle, running } = command;
  const [output, setOutput] = useState<Result<"background.output"> | null>(null);
  const [problem, attemptHere] = useAttemptHere();
  const here = useStillHere();
  const end = useRef<HTMLPreElement>(null);
  const load = useCallback(async () => {
    const found = await call("background.output", { conversationId, handle });
    if (here()) setOutput(found);
  }, [conversationId, handle, here]);
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- attemptHere is a new one at each drawing
  useEffect(() => void attemptHere(load), [load, running]);
  // The newest is at the end.
  useEffect(() => { if (end.current) end.current.scrollTop = end.current.scrollHeight; }, [output]);
  return (
    <Dialog wide title={words.outputTitle} onClose={onClose}>
      <p><code className="full-address">{command.command}</code></p>
      {problem}
      {!output ? !problem && <Loading /> : output.text === "" ? <p className="help">{running ? words.nothing : words.nothingPrinted}</p> : (
        <>
          {output.more && <p className="help">{words.cut}</p>}
          <pre ref={end} className="subject command-output" tabIndex={0} role="region" aria-label={words.output}><code>{output.text}</code></pre>
        </>
      )}
      <div className="dialog-actions">
        {output?.text && <CopyButton text={output.text} />}
        {(running || problem) && <ActionButton icon="retry" action={() => attemptHere(load)}>{words.again}</ActionButton>}
      </div>
    </Dialog>
  );
}
