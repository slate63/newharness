// Hands the sound of the microphone to the page in small pieces. It has a file of its own because the page's policy allows no script that is made in the page.
class Recorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.piece = new Float32Array(2048);
    this.at = 0;
  }
  process([input]) {
    for (const sample of input[0] ?? []) {
      this.piece[this.at++] = sample;
      if (this.at < this.piece.length) continue;
      this.port.postMessage(this.piece);
      this.at = 0;
    }
    return true;
  }
}
registerProcessor("recorder", Recorder);
