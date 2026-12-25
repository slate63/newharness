import type { Result } from "@newharness/protocol";
import { useEffect } from "react";
import { call } from "../state/calls.ts";
import { preferences } from "../state/preferences.ts";
import { useIsAdministrator } from "../state/server-info.ts";
import { link, onLeft, onPushed } from "../state/session.ts";
import { createStore, useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { knowsLocalRecognition } from "./device-listen.ts";
import { canSpeak } from "./device-voice.ts";

type Status = Result<"voice.status">;
/** What the server has for speech. Null until it is known. */
export const voiceStatus = createStore<{ server: Status | null }>({ server: null });
const words = strings.voice;

const load = async (): Promise<void> => voiceStatus.set({ server: await call("voice.status", {}) });
// Without an answer the button says that it is still looking. The connection's own line tells why.
const reload = (): void => void load().catch(() => undefined);
let looking: Promise<void> | null = null;
/** Several parts of a page ask at the same moment. */
const look = (): void => { looking ??= load().catch(() => undefined).finally(() => { looking = null; }); };
onPushed((event) => { if (event.type === "models.changed" && voiceStatus.get().server) reload(); });
onLeft(() => voiceStatus.set({ server: null }));

export function useVoiceStatus(): Status | null {
  const status = useStore(voiceStatus, ({ server }) => server);
  const isOpen = useStore(link, (now) => now.status === "open");
  useEffect(() => { if (isOpen) look(); }, [isOpen]);
  return status;
}

export type Listening = { how: "server" | "device"; reason: null } | { how: null; reason: string };
/** Who turns speech into text here, or why nobody can. */
export function useListening(): Listening {
  const server = useVoiceStatus();
  const wanted = useStore(preferences, ({ settings }) => settings?.voice.dictateWith ?? "auto");
  const administrator = useIsAdministrator();
  // The types say that it is always there. At a plain address it is not.
  const devices = navigator.mediaDevices as MediaDevices | undefined;
  if (!isSecureContext || !devices) return { how: null, reason: words.unsafeAddress };
  if (wanted === "browser") return knowsLocalRecognition() ? { how: "device", reason: null } : { how: null, reason: words.noDevice };
  if (!server) return { how: null, reason: words.looking };
  if (server.listen.available) return { how: "server", reason: null };
  return { how: null, reason: administrator ? words.noListenerAdministrator : words.noListener };
}

/** Whether talking is offered, and why it cannot be used here. It never listens or speaks in another way than the person chose. */
export function useTalking(): { offered: boolean; reason: string | null } {
  const server = useVoiceStatus();
  const { how, reason } = useListening();
  const listensWith = useStore(preferences, ({ settings }) => settings?.voice.dictateWith);
  const readsWith = useStore(preferences, ({ settings }) => settings?.voice.readWith);
  const { needsServer, noServerVoice, noDeviceVoice } = words.talk;
  const noVoice = readsWith === "server" ? (server?.speak.available ? null : noServerVoice) : canSpeak() ? null : noDeviceVoice;
  return { offered: listensWith !== undefined && listensWith !== "off", reason: reason ?? (how === "device" ? needsServer : noVoice) };
}
