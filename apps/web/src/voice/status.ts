import type { Result } from "@newharness/protocol";
import { useEffect } from "react";
import { call } from "../state/calls.ts";
import { preferences } from "../state/preferences.ts";
import { useIsAdministrator } from "../state/server-info.ts";
import { link, onLeft, onPushed } from "../state/session.ts";
import { createStore, useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { deviceListens, spokenLanguage } from "./device-listen.ts";

type Status = Result<"voice.status">;
/** What the server has for speech, and whether this browser can recognise speech on the device. Null until it is known. */
export const voiceStatus = createStore<{ server: Status | null; onDevice: boolean }>({ server: null, onDevice: false });
const words = strings.voice;

async function load(): Promise<void> {
  const language = spokenLanguage(preferences.get().settings?.voice.language);
  const [server, onDevice] = await Promise.all([call("voice.status", {}), deviceListens(language)]);
  voiceStatus.set({ server, onDevice });
}
// Without an answer the button says that it is still looking. The connection's own line tells why.
const reload = (): void => void load().catch(() => undefined);
let looking: Promise<void> | null = null;
/** Several parts of a page ask at the same moment. */
const look = (): void => { looking ??= load().catch(() => undefined).finally(() => { looking = null; }); };
onPushed((event) => { if (event.type === "models.changed" && voiceStatus.get().server) reload(); });
onLeft(() => voiceStatus.set({ server: null, onDevice: false }));

export function useVoiceStatus(): { server: Status | null; onDevice: boolean } {
  const status = useStore(voiceStatus);
  const isOpen = useStore(link, (now) => now.status === "open");
  const language = useStore(preferences, ({ settings }) => settings?.voice.language);
  useEffect(() => { if (isOpen && language !== undefined) look(); }, [isOpen, language]);
  return status;
}

export type Listening = { how: "server" | "device"; reason: null } | { how: null; reason: string };
/** Who turns speech into text here, or why nobody can. */
export function useListening(): Listening {
  const { server, onDevice } = useVoiceStatus();
  const wanted = useStore(preferences, ({ settings }) => settings?.voice.dictateWith ?? "auto");
  const administrator = useIsAdministrator();
  // The types say that it is always there. At a plain address it is not.
  const devices = navigator.mediaDevices as MediaDevices | undefined;
  if (!isSecureContext || !devices) return { how: null, reason: words.unsafeAddress };
  if (!server) return { how: null, reason: words.looking };
  if (server.listen.available && (wanted === "auto" || wanted === "server")) return { how: "server", reason: null };
  if (onDevice && (wanted === "auto" || wanted === "browser")) return { how: "device", reason: null };
  return { how: null, reason: wanted === "browser" ? words.noDevice : administrator ? words.noListenerAdministrator : words.noListener };
}
