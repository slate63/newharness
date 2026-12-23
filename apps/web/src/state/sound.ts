/** Two short tones for a notification, made here so that no file is needed. */
const tones = [660, 880];
const seconds = 0.12;
const loudness = 0.15;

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

/** Plays the tones, or nothing where the browser does not allow it now. Never later: a sound that is late tells of nothing. */
export async function playSound(): Promise<void> {
  playing++;
  try {
    const audio = context ??= new AudioContext();
    await Promise.race([audio.resume(), new Promise((resolve) => { setTimeout(resolve, 1000); })]);
    if (audio.state !== "running") return;
    const begin = audio.currentTime + 0.02;
    await Promise.all(tones.map((frequency, index) => playTone(audio, frequency, begin + index * seconds)));
  } catch {
    // Silence is all there is to say here.
  } finally {
    playing--;
    rest();
  }
}

function playTone(audio: AudioContext, frequency: number, begin: number): Promise<void> {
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
