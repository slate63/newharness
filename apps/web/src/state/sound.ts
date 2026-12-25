/** Short tones, made here so that no file is needed. */
const forNotice = { tones: [660, 880], loudness: 0.15 };
/** One soft tone: what was said has arrived, and the answer takes a moment. */
const forWaiting = { tones: [440], loudness: 0.05 };
const seconds = 0.12;

let context: AudioContext | undefined;
let unlocked = false;
let playing = 0;

/** A context that runs keeps the loudspeaker busy, so it sleeps between notifications. */
function rest(): void {
  if (playing === 0) void context?.suspend().catch(() => undefined);
}

/** Browsers play nothing before a click or a key. Called straight from one, this makes later sounds possible. */
export function unlockSound(): void {
  if (unlocked) return;
  try {
    context ??= new AudioContext();
    void context.resume().then(() => { unlocked = true; rest(); }, () => undefined);
  } catch {
    // A browser without it stays silent.
  }
}

export const playSound = (): Promise<void> => play(forNotice);
export const playWaiting = (): Promise<void> => play(forWaiting);

/** Plays the tones, or nothing where the browser does not allow it now. Never later: a sound that is late tells of nothing. */
async function play({ tones, loudness }: typeof forNotice): Promise<void> {
  playing++;
  try {
    const audio = context ??= new AudioContext();
    await Promise.race([audio.resume(), new Promise((resolve) => { setTimeout(resolve, 1000); })]);
    if (audio.state !== "running") return;
    const begin = audio.currentTime + 0.02;
    await Promise.all(tones.map((frequency, index) => playTone(audio, frequency, loudness, begin + index * seconds)));
  } catch {
    // Silence is all there is to say here.
  } finally {
    playing--;
    rest();
  }
}

function playTone(audio: AudioContext, frequency: number, loudness: number, begin: number): Promise<void> {
  const tone = new OscillatorNode(audio, { frequency });
  const volume = new GainNode(audio, { gain: 0 });
  // Begins and ends softly, because a sudden start is heard as a crack.
  volume.gain.setValueAtTime(0, begin);
  volume.gain.linearRampToValueAtTime(loudness, begin + 0.01);
  volume.gain.setValueAtTime(loudness, begin + seconds - 0.03);
  volume.gain.linearRampToValueAtTime(0, begin + seconds);
  tone.connect(volume).connect(audio.destination);
  tone.start(begin);
  tone.stop(begin + seconds);
  return new Promise((resolve) => { tone.addEventListener("ended", () => resolve()); });
}
