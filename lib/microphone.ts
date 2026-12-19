import { UserFacingError } from "@/lib/user-facing-error";

// AUDIO FORMAT PRODUCED BY THIS FILE
//   Sample rate: 16,000 Hz (SAMPLE_RATE below)
//   Encoding:    32-bit float PCM (Float32Array, values from -1 to 1)
//   Channels:    1 (mono)
//   Chunk size:  1,024 samples (about 64 ms), set in public/microphone-worklet.js
//
// AssemblyAI expects 16-bit PCM, so each chunk is converted with
// convert32ArrayTo16IntArray before it is sent.
export const SAMPLE_RATE = 16_000;

export const convert32ArrayTo16IntArray = (floatArray: Float32Array): Int16Array => {
  const clamp = (val: number) => Math.min(Math.max(val, -1), 1);
  const int16Array = new Int16Array(floatArray.length);

  floatArray.forEach((val, index) => {
    int16Array[index] = clamp(val) * 32767;
  });

  return int16Array;
};

export type Microphone = { stop: () => void };

/**
 * Asks for microphone permission, then calls onChunk with each chunk of audio
 * until stop() is called. An incomplete final chunk (under 64 ms) is dropped.
 */
export async function startMicrophone(
  onChunk: (chunk: Float32Array) => void,
): Promise<Microphone> {
  // Browsers only expose the microphone on https:// or localhost.
  if (!navigator.mediaDevices) {
    throw new UserFacingError("Microphone access needs https:// or localhost.");
  }

  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  let context: AudioContext | undefined;

  function stop() {
    stream.getTracks().forEach((track) => track.stop());
    if (context && context.state !== "closed") void context.close();
  }

  try {
    context = new AudioContext({ sampleRate: SAMPLE_RATE });
    await context.audioWorklet.addModule("/microphone-worklet.js");

    const source = context.createMediaStreamSource(stream);
    const processor = new AudioWorkletNode(context, "microphone-processor", {
      numberOfOutputs: 0,
      // Mix stereo microphones down to mono.
      channelCount: 1,
      channelCountMode: "explicit",
    });
    processor.port.onmessage = (event: MessageEvent<Float32Array>) =>
      onChunk(event.data);
    source.connect(processor);
    await context.resume();

    return {
      stop() {
        processor.port.onmessage = null;
        stop();
      },
    };
  } catch (error) {
    // Don't leave the microphone on if setup fails part-way.
    stop();
    throw error;
  }
}

export function describeMicrophoneError(error: unknown): string {
  if (error instanceof DOMException && error.name === "NotAllowedError") {
    return "Microphone permission was denied. Allow it in your browser and try again.";
  }
  if (error instanceof DOMException && error.name === "NotFoundError") {
    return "No microphone was found.";
  }
  if (error instanceof UserFacingError) return error.message;
  return "Could not start the call.";
}
