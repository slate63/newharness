import { strings } from "../strings.ts";

/** Recognition that some browsers do on the device itself. Their usual one sends what is said to the browser's maker, so it is never started. */

type Recognition = EventTarget & { lang: string; continuous: boolean; interimResults: boolean; processLocally: boolean; start: () => void; stop: () => void; abort: () => void };
type RecognitionClass = { new (): Recognition; available?: (options: { langs: string[]; processLocally: boolean }) => Promise<string> };
type Heard = Event & { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0?: { transcript: string } }> };

const recognition = (): RecognitionClass | undefined => (globalThis as { SpeechRecognition?: RecognitionClass }).SpeechRecognition;
export const spokenLanguage = (chosen: string | null | undefined): string => chosen ?? navigator.language;

/** Whether this browser knows of recognition on the device. That it has it for a language only `deviceListens` tells. */
export function knowsLocalRecognition(): boolean {
  const found = recognition();
  return found?.available !== undefined && "processLocally" in found.prototype;
}
/** Only asked when the person presses the microphone, because a Chromium without the parts for speech crashes at the question, and with it the whole page. */
export async function deviceListens(language: string): Promise<boolean> {
  const found = recognition();
  if (!found?.available || !knowsLocalRecognition()) return false;
  return (await found.available({ langs: [language], processLocally: true }).catch(() => "")) === "available";
}

/** Gives the text of each sentence. Returns what ends it; `onEnded` is called once in any case, with words when something went wrong. */
export function listenOnDevice(language: string, onText: (text: string) => void, onEnded: (problem: string) => void): () => void {
  const Found = recognition();
  if (!Found) throw new Error(strings.voice.noDevice);
  const heard = new Found();
  heard.lang = language;
  heard.continuous = true;
  heard.interimResults = false;
  heard.processLocally = true;
  let problem = "";
  heard.addEventListener("result", (event) => {
    const { resultIndex, results } = event as Heard;
    for (let i = resultIndex; i < results.length; i++) if (results[i]?.isFinal) onText(results[i]?.[0]?.transcript.trim() ?? "");
  });
  heard.addEventListener("error", (event) => {
    const { error } = event as Event & { error?: string };
    if (error === "not-allowed") problem = strings.voice.microphoneBlocked;
    else if (error !== "no-speech" && error !== "aborted") problem = strings.voice.microphoneFailed;
  });
  heard.addEventListener("end", () => onEnded(problem), { once: true });
  heard.start();
  return () => heard.stop();
}
