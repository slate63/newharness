import type { UserSettings } from "@newharness/protocol";
import { useEffect, useMemo, useState } from "react";
import { attempt } from "../state/calls.ts";
import { preferences, updatePreferences } from "../state/preferences.ts";
import { routeAddress } from "../state/route.ts";
import { useIsAdministrator } from "../state/server-info.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { useServerBlock } from "../ui/button.tsx";
import { useDraft } from "../ui/draft.ts";
import { SelectField, Switch, TextField } from "../ui/field.tsx";
import { canSpeak, languageName, localVoices, onVoices } from "./device-voice.ts";
import { knowsLocalRecognition } from "./device-listen.ts";
import { sayAgain } from "./player.ts";
import { useListening, useVoiceStatus } from "./status.ts";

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

const usualPauses = [600, 900, 1200, 1500, 2000];
const pausesWith = (pause: number): number[] => [...new Set([...usualPauses, pause])].toSorted((a, b) => a - b);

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

/** Whether a reply can be read aloud, by this device or by the server. */
export const useCanRead = (): boolean => useStore(preferences, ({ settings }) => settings?.voice.readWith === "server") || canSpeak();

const languageCodes = ["ar", "cs", "da", "de", "el", "en", "es", "fi", "fr", "hi", "hu", "it", "ja", "ko", "nl", "no", "pl", "pt", "ro", "ru", "sv", "tr", "uk", "vi", "zh"];

export function SpeakingAndListening() {
  const { voice, save } = useVoice();
  const server = useVoiceStatus();
  if (!voice) return null;
  const fromServer = voice.readWith === "server";
  const speak = server?.speak;
  const languages = [...new Set([...languageCodes, ...(voice.language ? [voice.language] : [])])].map((code) => [code, languageName(code)] as const).toSorted(([, a], [, b]) => a.localeCompare(b));
  return (
    <>
      {(speak?.available || fromServer) && (
        <SelectField label={words.readWith} help={!fromServer ? words.deviceHelp : speak?.available ? words.serverHelp(speak.machine) : words.serverGone} value={voice.readWith} onChange={(chosen) => void save({ readWith: chosen === "server" ? "server" : "device", voice: "" })}>
          <option value="device">{words.device}</option>
          <option value="server">{words.server}</option>
        </SelectField>
      )}
      {fromServer ? <ServerVoice names={speak?.voices ?? []} chosen={voice.voice} save={save} /> : canSpeak() ? <DeviceVoice chosen={voice.voice} save={save} /> : <p className="help">{words.cannot}</p>}
      {(fromServer || canSpeak()) && <SelectField label={words.speed} help={words.speedHelp} value={voice.speed} onChange={(speed) => void save({ speed: Number(speed) })}>{speedOptions(voice.speed)}</SelectField>}
      <DictateWith chosen={voice.dictateWith} save={save} />
      <SelectField label={words.turnPause} help={words.turnPauseHelp} value={voice.pause} onChange={(pause) => void save({ pause: Number(pause) })}>
        {pausesWith(voice.pause).map((pause) => <option key={pause} value={pause}>{words.seconds(pause / 1000)}</option>)}
      </SelectField>
      <Switch label={words.interrupt} help={words.interruptHelp} checked={voice.interrupt} onChange={(interrupt) => void save({ interrupt })} />
      <SelectField label={words.language} help={words.languageHelp} value={voice.language ?? ""} onChange={(language) => void save({ language: language || null })}>
        <option value="">{words.anyLanguage}</option>
        {languages.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
      </SelectField>
    </>
  );
}

type Choice = { save: (change: Partial<Voice>) => Promise<unknown> };

function DeviceVoice({ chosen, save }: Choice & { chosen: string }) {
  const languages = useLocalVoices();
  const isHere = languages.some(([, voices]) => voices.some(({ voiceURI }) => voiceURI === chosen));
  return (
    <SelectField label={words.voice} help={words.voiceHelp} value={chosen} onChange={(voice) => void save({ voice })}>
      <option value="">{words.anyVoice}</option>
      {chosen !== "" && !isHere && <option value={chosen}>{words.voiceAway}</option>}
      {languages.map(([language, voices]) => (
        <optgroup key={language} label={language}>
          {voices.map(({ voiceURI, name }) => <option key={voiceURI} value={voiceURI}>{name}</option>)}
        </optgroup>
      ))}
    </SelectField>
  );
}

function ServerVoice({ names, chosen, save }: Choice & { names: string[]; chosen: string }) {
  const [typed, setTyped] = useDraft(chosen);
  if (names.length === 0) return <TextField label={words.voice} help={words.serverVoiceHelp} maxLength={200} value={typed} onChange={setTyped} onBlur={() => { if (typed !== chosen) void save({ voice: typed.trim() }); }} />;
  return (
    <SelectField label={words.voice} value={chosen} onChange={(voice) => void save({ voice })}>
      <option value="">{words.firstVoice}</option>
      {[...new Set([...names, ...(chosen ? [chosen] : [])])].map((name) => <option key={name} value={name}>{name}</option>)}
    </SelectField>
  );
}

function DictateWith({ chosen, save }: Choice & { chosen: Voice["dictateWith"] }) {
  const server = useVoiceStatus();
  const { how, reason } = useListening();
  const administrator = useIsAdministrator();
  const help = chosen === "off" ? undefined : how === "server" ? words.hears(server?.listen.machine ?? "") : how === "device" ? words.hearsHere : reason;
  const section = isSecureContext ? "models" : "address";
  return (
    <>
      <SelectField label={words.dictateWith} help={help} value={chosen === "server" ? "auto" : chosen} onChange={(way) => void save({ dictateWith: way as Voice["dictateWith"] })}>
        <option value="auto">{words.dictateServer}</option>
        {(knowsLocalRecognition() || chosen === "browser") && <option value="browser">{words.dictateDevice}</option>}
        <option value="off">{words.dictateOff}</option>
      </SelectField>
      {administrator && how === null && server && chosen !== "off" && <p><a className="button button-small" href={routeAddress({ screen: "settings", section })}>{isSecureContext ? words.toModels : words.toAddress}</a></p>}
    </>
  );
}
