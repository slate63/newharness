import { strings } from "../strings.ts";

const words = strings.voice;

/** Has to be called in the press itself, because phones start sound only then. Fails with words for the person. */
export async function record(onSound: (samples: Float32Array, rate: number) => void, onEnded: () => void): Promise<() => void> {
  const context = new AudioContext();
  let stream: MediaStream | null = null;
  const stop = (): void => {
    for (const track of stream?.getTracks() ?? []) track.stop();
    if (context.state !== "closed") void context.close();
  };
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    await context.audioWorklet.addModule("/recorder.js");
    const node = new AudioWorkletNode(context, "recorder", { channelCount: 1, channelCountMode: "explicit" });
    node.port.addEventListener("message", ({ data }: MessageEvent<Float32Array>) => onSound(data, context.sampleRate));
    node.port.start();
    context.createMediaStreamSource(stream).connect(node);
    // It gives out silence. Some browsers run only what leads to the loudspeaker.
    node.connect(context.destination);
    stream.getAudioTracks()[0]?.addEventListener("ended", onEnded);
    await context.resume();
    return stop;
  } catch (error) {
    stop();
    const name = error instanceof DOMException ? error.name : "";
    throw new Error(name === "NotAllowedError" ? words.microphoneBlocked : name === "NotFoundError" ? words.noMicrophone : words.microphoneFailed, { cause: error });
  }
}
