import { compactionLevels } from "@newharness/protocol";
import { type CSSProperties, useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { attempt } from "../state/calls.ts";
import { preferences, updatePreferences } from "../state/preferences.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { useServerBlock } from "../ui/button.tsx";
import { Switch } from "../ui/field.tsx";

const words = strings.general;
const percent = (share: number): number => Math.round(share * 100);

/** Whether conversations are compacted by themselves, and at which level. */
export function AutoCompact() {
  const chosen = useStore(preferences, (state) => state.settings?.compaction);
  if (!chosen) return null;
  const save = (change: Partial<typeof chosen>): Promise<unknown> => attempt(() => updatePreferences({ compaction: { ...chosen, ...change } }));
  return (
    <div className="auto-compact">
      <Switch label={words.automatic} help={words.automaticHelp} checked={chosen.automatic} onChange={(automatic) => save({ automatic })} />
      {chosen.automatic && <Level saved={percent(chosen.at)} save={(level) => save({ at: level / 100 })} />}
      <p className="help">{words.everywhere}</p>
    </div>
  );
}

function Level({ saved, save }: { saved: number; save: (level: number) => Promise<unknown> }) {
  const id = useId();
  const away = useServerBlock();
  const slider = useRef<HTMLInputElement>(null);
  // What is under the finger, until the server has it.
  const [draft, setDraft] = useState<number | null>(null);
  const level = draft ?? saved;
  const commit = useEffectEvent((next: number): void => {
    void save(next).finally(() => { if (Number(slider.current?.value ?? next) === next) setDraft(null); });
  });
  useEffect(() => {
    const element = slider.current;
    // React's own change event fires all the way along a drag. The browser's fires once, when the level is chosen.
    const chosen = (): void => commit(Number(element?.value));
    element?.addEventListener("change", chosen);
    return () => element?.removeEventListener("change", chosen);
  }, []);
  const said = words.percent(level);
  const [lowest, highest] = [percent(compactionLevels.lowest), percent(compactionLevels.highest)];
  return (
    <div className="level">
      <div className="level-head"><label htmlFor={id}>{words.at}</label><output htmlFor={id}>{said}</output></div>
      <input
        ref={slider} id={id} type="range" min={lowest} max={highest} step={percent(compactionLevels.step)} value={level} disabled={away !== null} title={away ?? undefined}
        style={{ "--chosen": `${((level - lowest) / (highest - lowest)) * 100}%` } as CSSProperties} aria-valuetext={said} aria-describedby={`${id}-help`} onChange={(event) => setDraft(Number(event.target.value))}
      />
      <div className="level-ends" aria-hidden="true"><span>{words.percent(lowest)}</span><span>{words.percent(highest)}</span></div>
      <p className="help" id={`${id}-help`}>{words.atHelp}</p>
    </div>
  );
}
