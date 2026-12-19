import { describe, expect, it, vi } from "vitest";
import {
  SAMPLE_RATE,
  convert32ArrayTo16IntArray,
  describeMicrophoneError,
  startMicrophone,
} from "@/lib/microphone";
import { UserFacingError } from "@/lib/user-facing-error";

describe("convert32ArrayTo16IntArray", () => {
  it("scales float samples to 16-bit integers", () => {
    const result = convert32ArrayTo16IntArray(new Float32Array([0, 1, -1, 0.5, -0.5]));

    expect(result).toBeInstanceOf(Int16Array);
    // Int16Array truncates towards zero, so ±16383.5 becomes ±16383.
    expect(Array.from(result)).toEqual([0, 32767, -32767, 16383, -16383]);
  });

  it("clamps samples outside -1 to 1 instead of wrapping around", () => {
    const result = convert32ArrayTo16IntArray(new Float32Array([1.5, -2, 100]));

    expect(Array.from(result)).toEqual([32767, -32767, 32767]);
  });

  it("keeps the chunk length, including an empty chunk", () => {
    expect(convert32ArrayTo16IntArray(new Float32Array(1024))).toHaveLength(1024);
    expect(convert32ArrayTo16IntArray(new Float32Array(0))).toHaveLength(0);
  });
});

describe("describeMicrophoneError", () => {
  it("explains a denied permission", () => {
    expect(describeMicrophoneError(new DOMException("denied", "NotAllowedError"))).toBe(
      "Microphone permission was denied. Allow it in your browser and try again.",
    );
  });

  it("explains a missing microphone", () => {
    expect(describeMicrophoneError(new DOMException("none", "NotFoundError"))).toBe(
      "No microphone was found.",
    );
  });

  it("shows a message that was written for the user", () => {
    expect(describeMicrophoneError(new UserFacingError("Please wait a minute."))).toBe(
      "Please wait a minute.",
    );
  });

  it.each([
    ["another DOMException", new DOMException("busy", "NotReadableError")],
    ["a plain Error", new Error("Token route returned 500")],
    ["a non-error value", "oops"],
  ])("falls back to a generic message for %s", (_, error) => {
    expect(describeMicrophoneError(error)).toBe("Could not start the call.");
  });
});

// Minimal stand-ins for the Web Audio and media APIs, which jsdom doesn't have.
function setUpFakeAudio({ addModuleError }: { addModuleError?: Error } = {}) {
  const track = { stop: vi.fn() };
  const stream = { getTracks: () => [track] };
  const getUserMedia = vi.fn().mockResolvedValue(stream);
  const source = { connect: vi.fn() };
  const contexts: FakeAudioContext[] = [];
  const nodes: FakeAudioWorkletNode[] = [];

  class FakeAudioContext {
    state = "running";
    audioWorklet = {
      addModule: vi.fn(() =>
        addModuleError ? Promise.reject(addModuleError) : Promise.resolve(),
      ),
    };
    createMediaStreamSource = vi.fn(() => source);
    resume = vi.fn().mockResolvedValue(undefined);
    close = vi.fn(() => {
      this.state = "closed";
      return Promise.resolve();
    });
    constructor(public options: AudioContextOptions) {
      contexts.push(this);
    }
  }

  class FakeAudioWorkletNode {
    port: { onmessage: ((event: MessageEvent) => void) | null } = { onmessage: null };
    constructor(
      public context: FakeAudioContext,
      public name: string,
      public options: AudioWorkletNodeOptions,
    ) {
      nodes.push(this);
    }
  }

  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  vi.stubGlobal("AudioContext", FakeAudioContext);
  vi.stubGlobal("AudioWorkletNode", FakeAudioWorkletNode);

  return { track, getUserMedia, source, contexts, nodes };
}

describe("startMicrophone", () => {
  it("refuses to start when the page isn't on https:// or localhost", async () => {
    vi.stubGlobal("navigator", {});

    await expect(startMicrophone(vi.fn())).rejects.toThrow(
      "Microphone access needs https:// or localhost.",
    );
    await expect(startMicrophone(vi.fn())).rejects.toBeInstanceOf(UserFacingError);
  });

  it("captures mono audio at 16 kHz through the worklet", async () => {
    const audio = setUpFakeAudio();

    await startMicrophone(vi.fn());

    expect(audio.getUserMedia).toHaveBeenCalledWith({ audio: true });
    const [context] = audio.contexts;
    expect(context.options).toEqual({ sampleRate: SAMPLE_RATE });
    expect(context.audioWorklet.addModule).toHaveBeenCalledWith("/microphone-worklet.js");
    const [node] = audio.nodes;
    expect(node.name).toBe("microphone-processor");
    expect(node.options).toMatchObject({
      numberOfOutputs: 0,
      channelCount: 1,
      channelCountMode: "explicit",
    });
    expect(audio.source.connect).toHaveBeenCalledWith(node);
    expect(context.resume).toHaveBeenCalled();
  });

  it("passes each chunk from the worklet to onChunk", async () => {
    const audio = setUpFakeAudio();
    const onChunk = vi.fn();

    await startMicrophone(onChunk);
    const chunk = new Float32Array([0.1, 0.2]);
    audio.nodes[0].port.onmessage?.(new MessageEvent("message", { data: chunk }));

    expect(onChunk).toHaveBeenCalledWith(chunk);
  });

  it("stop() releases the microphone and stops delivering chunks", async () => {
    const audio = setUpFakeAudio();

    const microphone = await startMicrophone(vi.fn());
    microphone.stop();

    expect(audio.track.stop).toHaveBeenCalled();
    expect(audio.contexts[0].close).toHaveBeenCalled();
    expect(audio.nodes[0].port.onmessage).toBeNull();
  });

  it("doesn't close the audio context twice", async () => {
    const audio = setUpFakeAudio();

    const microphone = await startMicrophone(vi.fn());
    microphone.stop();
    microphone.stop();

    expect(audio.contexts[0].close).toHaveBeenCalledTimes(1);
  });

  it("turns the microphone off if setup fails part-way", async () => {
    const failure = new Error("worklet failed to load");
    const audio = setUpFakeAudio({ addModuleError: failure });

    await expect(startMicrophone(vi.fn())).rejects.toBe(failure);

    expect(audio.track.stop).toHaveBeenCalled();
    expect(audio.contexts[0].close).toHaveBeenCalled();
  });

  it("passes on a denied permission so it can be described", async () => {
    const audio = setUpFakeAudio();
    const denied = new DOMException("denied", "NotAllowedError");
    audio.getUserMedia.mockRejectedValue(denied);

    await expect(startMicrophone(vi.fn())).rejects.toBe(denied);
    expect(audio.contexts).toHaveLength(0);
  });
});
