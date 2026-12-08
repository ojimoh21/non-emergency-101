
// Runs on the browser's audio thread. Audio arrives 128 samples at a time, so
// this groups it into larger chunks before handing it to lib/microphone.ts.
const CHUNK_SIZE = 1024;

class MicrophoneProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.chunk = new Float32Array(CHUNK_SIZE);
    this.length = 0;
  }

  process(inputs) {
    const samples = inputs[0][0];
    if (samples) {
      this.chunk.set(samples, this.length);
      this.length += samples.length;

      if (this.length === CHUNK_SIZE) {
        this.port.postMessage(this.chunk, [this.chunk.buffer]);
        this.chunk = new Float32Array(CHUNK_SIZE);
        this.length = 0;
      }
    }
    return true;
  }
}

registerProcessor("microphone-processor", MicrophoneProcessor);
