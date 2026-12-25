import { strings } from "../strings.ts";
import type { Speaker } from "./player.ts";

/** Speaks with the voices of this device. It needs no server, no model and no https. */

const longestWaitForVoices = 2000;
const longestSilence = 5000;
/** Chromium now and then loses a piece in the middle of a text. A voice that has spoken before begins at once, so it is asked again sooner. */
const silenceBeforeAgain = 2000;
/** Chromium loses what is said right after a cancel, and Safari sometimes passes over it. */
const restAfterCancel = 100;
const words = strings.voice;

export const canSpeak = (): boolean => typeof speechSynthesis !== "undefined" && typeof SpeechSynthesisUtterance !== "undefined";

/** Only voices that work on the device itself. A browser's others send the text to its maker, so they are never used, whatever the settings say. */
export const localVoices = (): SpeechSynthesisVoice[] => (canSpeak() ? speechSynthesis.getVoices().filter((voice) => voice.localService) : []);
/** Calls back whenever the browser has other voices. Older browsers do not say so, but have them all from the start. */
export function onVoices(listener: () => void): () => void {
  if (!canSpeak()) return () => undefined;
  speechSynthesis.addEventListener?.("voiceschanged", listener);
  return () => speechSynthesis.removeEventListener?.("voiceschanged", listener);
}

/** Android writes `de_DE`. */
const tagOf = (language: string): string => language.replaceAll("_", "-").toLowerCase();
export const mainLanguage = (language: string): string => tagOf(language).split("-")[0] ?? "";
export function languageName(language: string): string {
  try {
    return new Intl.DisplayNames(document.documentElement.lang || "en", { type: "language" }).of(mainLanguage(language)) ?? language;
  } catch {
    return language;
  }
}

/** Voices of Apple's systems that are jokes or sound like machines, and often stand first in the list. They can still be chosen. */
const odd = /^(Albert|Bad News|Bahh|Bells|Boing|Bubbles|Cellos|Eddy|Flo|Fred|Good News|Grandma|Grandpa|Jester|Junior|Kathy|Organ|Ralph|Reed|Rocko|Sandy|Shelley|Superstar|Trinoids|Whisper|Wobble|Zarvox)\b/;

function voiceFor(language: string, chosen: string): SpeechSynthesisVoice | null {
  const own = navigator.languages.map(tagOf);
  const rank = (voice: SpeechSynthesisVoice): number =>
    (voice.voiceURI === chosen ? 16 : 0) + (voice.default ? 8 : 0) + (odd.test(voice.name) ? 0 : 4) + (tagOf(voice.lang) === tagOf(language) ? 2 : 0) + (own.includes(tagOf(voice.lang)) ? 1 : 0);
  return localVoices().filter((voice) => mainLanguage(voice.lang) === mainLanguage(language)).toSorted((a, b) => rank(b) - rank(a))[0] ?? null;
}

/** Ends what is being said or waited for. It also holds on to the utterance, because a browser forgets one that nothing holds and then never says that it ended. */
let current: (() => void) | null = null;
let restedAt = 0;
/** Whether anything has been heard since the page was opened. */
let hasSpoken = false;

function cancel(): void {
  speechSynthesis.cancel();
  restedAt = Date.now() + restAfterCancel;
}

// Asked for early, because browsers load their voices only then, and the first press should find them there.
localVoices();

export const deviceVoice: Speaker = {
  say: ({ text }, { language, voice: chosen, speed, onStart }) => new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let again: ReturnType<typeof setTimeout> | undefined;
    let stopListening = (): void => undefined;
    let utterance: SpeechSynthesisUtterance | null = null;
    const done = (problem?: string): void => {
      if (current !== finish) return;
      current = null;
      utterance = null;
      clearTimeout(timer);
      clearTimeout(again);
      stopListening();
      if (problem === undefined) resolve();
      else reject(new Error(problem));
    };
    const finish = (): void => done();
    current = finish;

    const speak = (voice: SpeechSynthesisVoice): void => {
      clearTimeout(timer);
      stopListening();
      timer = setTimeout(() => done(words.silent), longestSilence);
      if (hasSpoken) {
        again = setTimeout(() => {
          utterance = null;
          cancel();
          say(voice);
        }, silenceBeforeAgain);
      }
      say(voice);
    };
    const say = (voice: SpeechSynthesisVoice): void => {
      // Never longer, also when the clock was set back.
      const rest = Math.min(restedAt - Date.now(), restAfterCancel);
      if (rest > 0) return void setTimeout(() => { if (current === finish) say(voice); }, rest);
      const mine = new SpeechSynthesisUtterance(text);
      utterance = mine;
      mine.voice = voice;
      mine.lang = voice.lang;
      mine.rate = speed;
      // One that was given up for another still tells that it was cut off.
      mine.onstart = () => {
        if (utterance !== mine) return;
        hasSpoken = true;
        clearTimeout(timer);
        clearTimeout(again);
        onStart?.();
      };
      mine.onend = () => { if (utterance === mine) finish(); };
      mine.onerror = ({ error }) => { if (utterance === mine) done(error === "not-allowed" ? words.silent : words.stopped); };
      speechSynthesis.speak(mine);
    };
    const now = voiceFor(language, chosen);
    if (now) return speak(now);
    stopListening = onVoices(() => {
      const come = voiceFor(language, chosen);
      if (come) speak(come);
    });
    timer = setTimeout(() => {
      const come = voiceFor(language, chosen);
      if (come) speak(come);
      else done(words.noVoice(languageName(language)));
    }, longestWaitForVoices);
  }),
  unlock() {
    if (hasSpoken || !canSpeak()) return;
    const nothing = new SpeechSynthesisUtterance(" ");
    nothing.volume = 0;
    speechSynthesis.speak(nothing);
  },
  stop() {
    current?.();
    if (canSpeak() && (speechSynthesis.speaking || speechSynthesis.pending)) cancel();
  },
};
