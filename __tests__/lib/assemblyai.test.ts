import { beforeEach, describe, expect, it, vi } from "vitest";
import { startTranscriber } from "@/lib/assemblyai";
import { SAMPLE_RATE } from "@/lib/microphone";

// A stand-in for the SDK's StreamingTranscriber that records its settings and
// lets tests fire its events.
const fake = vi.hoisted(() => {
  type Handler = (...args: never[]) => void;

  class FakeStreamingTranscriber {
    static instances: FakeStreamingTranscriber[] = [];
    static connectError: Error | undefined;
    handlers: Record<string, Handler> = {};
    connect = vi.fn(() =>
      FakeStreamingTranscriber.connectError
        ? Promise.reject(FakeStreamingTranscriber.connectError)
        : Promise.resolve({}),
    );
    constructor(public params: Record<string, unknown>) {
      FakeStreamingTranscriber.instances.push(this);
    }
    on(event: string, handler: Handler) {
      this.handlers[event] = handler;
    }
    emit(event: string, ...args: unknown[]) {
      (this.handlers[event] as (...args: unknown[]) => void)(...args);
    }
  }

  return { FakeStreamingTranscriber };
});

vi.mock("assemblyai", () => ({ StreamingTranscriber: fake.FakeStreamingTranscriber }));

const { FakeStreamingTranscriber } = fake;

beforeEach(() => {
  FakeStreamingTranscriber.instances = [];
  FakeStreamingTranscriber.connectError = undefined;
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("startTranscriber", () => {
  it("connects with the token and returns the transcriber", async () => {
    const transcriber = await startTranscriber("temp-token", vi.fn(), vi.fn());

    const [instance] = FakeStreamingTranscriber.instances;
    expect(transcriber).toBe(instance);
    expect(instance.connect).toHaveBeenCalledTimes(1);
    expect(instance.params).toMatchObject({ token: "temp-token", sampleRate: SAMPLE_RATE });
  });

  it("asks for speaker labels and partial turns", async () => {
    await startTranscriber("temp-token", vi.fn(), vi.fn());

    expect(FakeStreamingTranscriber.instances[0].params).toMatchObject({
      speakerLabels: true,
      includePartialTurns: true,
    });
  });

  it("redacts names, phone numbers and email addresses", async () => {
    await startTranscriber("temp-token", vi.fn(), vi.fn());

    expect(FakeStreamingTranscriber.instances[0].params).toMatchObject({
      redactPii: true,
      redactPiiPolicies: ["person_name", "phone_number", "email_address"],
      redactPiiSub: "entity_name",
    });
  });

  it("passes each turn on with its order, text and speaker", async () => {
    const onTurn = vi.fn();
    await startTranscriber("temp-token", onTurn, vi.fn());

    FakeStreamingTranscriber.instances[0].emit("turn", {
      turn_order: 2,
      transcript: "There's a car blocking my drive.",
      speaker_label: "B",
    });

    expect(onTurn).toHaveBeenCalledWith(2, {
      text: "There's a car blocking my drive.",
      speaker: "B",
    });
  });

  it("passes a turn on without a speaker when none was detected", async () => {
    const onTurn = vi.fn();
    await startTranscriber("temp-token", onTurn, vi.fn());

    FakeStreamingTranscriber.instances[0].emit("turn", { turn_order: 0, transcript: "Hello" });

    expect(onTurn).toHaveBeenCalledWith(0, { text: "Hello", speaker: undefined });
  });

  it("reports a friendly message when the connection errors", async () => {
    const onLost = vi.fn();
    await startTranscriber("temp-token", vi.fn(), onLost);

    FakeStreamingTranscriber.instances[0].emit("error", new Error("socket closed"));

    expect(onLost).toHaveBeenCalledWith("Whoops, something went wrong! Please try again!");
  });

  it("reports when the session closes", async () => {
    const onLost = vi.fn();
    await startTranscriber("temp-token", vi.fn(), onLost);

    FakeStreamingTranscriber.instances[0].emit("close", 1006, "");

    expect(onLost).toHaveBeenCalledWith(
      expect.stringContaining("the transcript has stopped"),
    );
  });

  it("rejects if the connection can't be opened", async () => {
    FakeStreamingTranscriber.connectError = new Error("invalid token");

    await expect(startTranscriber("bad-token", vi.fn(), vi.fn())).rejects.toThrow(
      "invalid token",
    );
  });
});
