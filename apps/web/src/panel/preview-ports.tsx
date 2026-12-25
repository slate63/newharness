import { useState } from "react";
import { attempt } from "../state/calls.ts";
import { isAt, offers, openProgram, type ProgramPlace } from "../state/previews.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { useAttemptHere } from "../ui/attempt-here.tsx";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { TextField } from "../ui/field.tsx";
import { ActionButton } from "../ui/parts.tsx";
import "../styles/previews.css";

const words = strings.previews;

/** A button for each port that one of these programs has opened. */
export function PortOffers({ of }: { of: (ProgramPlace & { command?: string })[] }) {
  const all = useStore(offers);
  const found = of.flatMap((place) => all.filter((offer) => isAt(offer, place)).map(({ port }) => ({ place, port })));
  if (found.length === 0) return null;
  return (
    <div className="preview-offers" role="group" aria-label={words.offers}>
      {found.map(({ place, port }) => <ActionButton key={`${place.handle}:${port}`} small icon="play" {...(place.command && { hint: place.command })} action={() => attempt(() => openProgram(place, port))}>{words.offer(port)}</ActionButton>)}
    </div>
  );
}

/** For a port that was not found by itself. Without a place it only says why there is none. */
export function PortButton({ place, label, blocked }: { place: ProgramPlace | null; label?: string; blocked: string | null }) {
  const [isAsking, setAsking] = useState(false);
  return (
    <>
      <Button small needsServer icon="play" aria-label={label} blocked={blocked} onClick={() => setAsking(true)}>{words.openPort}</Button>
      {isAsking && place && <PortDialog place={place} onClose={() => setAsking(false)} />}
    </>
  );
}

function PortDialog({ place, onClose }: { place: ProgramPlace; onClose: () => void }) {
  const [text, setText] = useState("");
  const [isRefused, setRefused] = useState(false);
  const [isOpening, setOpening] = useState(false);
  const [problem, attemptHere] = useAttemptHere();
  const port = /^\d{4,5}$/.test(text.trim()) ? Number(text) : 0;
  const open = async (): Promise<void> => {
    if (isOpening) return;
    if (port < 1024 || port > 65_535) return setRefused(true);
    setOpening(true);
    await attemptHere(() => openProgram(place, port, onClose));
    setOpening(false);
  };
  return (
    <Dialog title={words.portTitle} onClose={onClose}>
      <form onSubmit={(event) => { event.preventDefault(); void open(); }}>
        <TextField label={words.port} help={words.portHelp} problem={isRefused ? words.badPort : undefined} inputMode="numeric" autoComplete="off" maxLength={10} autoFocus value={text} onChange={(next) => { setText(next); setRefused(false); }} />
        {problem}
        <div className="dialog-actions">
          <Button onClick={onClose}>{strings.cancel}</Button>
          <Button type="submit" look="primary" needsServer blocked={isOpening ? words.opening : null}>{words.open}</Button>
        </div>
      </form>
    </Dialog>
  );
}
