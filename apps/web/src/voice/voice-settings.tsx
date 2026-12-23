import type { UserSettings } from "@newharness/protocol";
import { useEffect, useMemo, useState } from "react";
import { attempt } from "../state/calls.ts";
import { preferences, updatePreferences } from "../state/preferences.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { useServerBlock } from "../ui/button.tsx";
import { SelectField } from "../ui/field.tsx";
import { canSpeak, languageName, localVoices, onVoices } from "./device-voice.ts";
import { sayAgain } from "./player.ts";

const words = strings.voice;
type Voice = UserSettings["voice"];
const usualSpeeds = [0.7, 0.8, 0.9, 1, 1.1, 1.25, 1.5];
/** Another program can have saved one between these. */
const speedsWith = (speed: number): number[] => [...new Set([...usualSpeeds, speed])].toSorted((a, b) => a - b);

function useVoice(): { voice: Voice | undefined; save: (change: Partial<Voice>) => Promise<unknown> } {
  const saved = useStore(preferences, ({ settings }) => settings?.voice);
  // What was picked, until the server has it. All is saved together, so a second choice builds on the first.
  const [picked, setPicked] = useState<Voice | null>(null);
  const voice = picked ?? saved;
  const save = async (change: Partial<Voice>): Promise<void> => {
    if (!voice) return;
    const next = { ...voice, ...change };
    setPicked(next);
    await attempt(() => updatePreferences({ voice: next }));
    setPicked((now) => (now === next ? null : now));
  };
  return { voice, save };
}

const speedOptions = (speed: number) => speedsWith(speed).map((each) => <option key={each} value={each}>{words.times(each)}</option>);

/** The speed in the bar. What is being said begins again with it. */
export function SpeedSelect() {
  const { voice, save } = useVoice();
  const away = useServerBlock();
  if (!voice) return null;
  return (
    <select className="reading-speed" aria-label={words.speed} title={away ?? words.speed} disabled={away !== null} value={voice.speed} onChange={(event) => void save({ speed: Number(event.target.value) }).then(sayAgain)}>
      {speedOptions(voice.speed)}
    </select>
  );
}

/** The voices of this device by language, which some browsers know only a moment after the page is there. */
function useLocalVoices(): [language: string, voices: SpeechSynthesisVoice[]][] {
  const [voices, setVoices] = useState(localVoices);
  useEffect(() => onVoices(() => setVoices(localVoices())), []);
  return useMemo(() => {
    const byName = new Map<string, SpeechSynthesisVoice[]>();
    for (const voice of voices) {
      const name = languageName(voice.lang);
      byName.set(name, [...(byName.get(name) ?? []), voice]);
    }
    return [...byName].toSorted(([a], [b]) => a.localeCompare(b));
  }, [voices]);
}

export function SpeakingAndListening() {
  const { voice, save } = useVoice();
  const languages = useLocalVoices();
  if (!canSpeak()) return <p className="help">{words.cannot}</p>;
  if (!voice) return null;
  const isHere = languages.some(([, voices]) => voices.some(({ voiceURI }) => voiceURI === voice.voice));
  return (
    <>
      <SelectField label={words.voice} help={words.voiceHelp} value={voice.voice} onChange={(chosen) => void save({ voice: chosen })}>
        <option value="">{words.anyVoice}</option>
        {voice.voice !== "" && !isHere && <option value={voice.voice}>{words.voiceAway}</option>}
        {languages.map(([language, voices]) => (
          <optgroup key={language} label={language}>
            {voices.map(({ voiceURI, name }) => <option key={voiceURI} value={voiceURI}>{name}</option>)}
          </optgroup>
        ))}
      </SelectField>
      <SelectField label={words.speed} help={words.speedHelp} value={voice.speed} onChange={(speed) => void save({ speed: Number(speed) })}>{speedOptions(voice.speed)}</SelectField>
    </>
  );
}
