import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SupportCallAssistant } from "@/components/SupportCallAssistant";
import { startTranscriber, type Turn } from "@/lib/assemblyai";
import { startMicrophone } from "@/lib/microphone";

// Keep the real audio conversion and error messages; fake the browser microphone.
vi.mock("@/lib/microphone", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/microphone")>()),
  startMicrophone: vi.fn(),
}));
vi.mock("@/lib/assemblyai", () => ({ startTranscriber: vi.fn() }));

const fetchMock = vi.fn<typeof fetch>();

// What the component handed to the fakes, so tests can play the other side.
let sendTurn: (order: number, turn: Turn) => void;
let sendTranscriberError: (message: string) => void;
let sendAudio: (chunk: Float32Array) => void;
const transcriber = { sendAudio: vi.fn(), close: vi.fn() };
const microphone = { stop: vi.fn() };

// Answers the two API routes. Each takes a function so every request gets a
// new Response, since a body can only be read once.
function respondWith({
  token = () => Response.json({ token: "temp-token" }),
  summary = () => Response.json({ summary: "Reason for call: Noise complaint." }),
}: { token?: () => Response; summary?: () => Response } = {}) {
  fetchMock.mockImplementation(async (url) =>
    url === "/api/get-streaming-token" ? token() : summary(),
  );
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  respondWith();
  transcriber.sendAudio.mockReset();
  transcriber.close.mockReset().mockResolvedValue(undefined);
  microphone.stop.mockReset();

  vi.mocked(startTranscriber).mockReset().mockImplementation(async (_token, onTurn, onError) => {
    sendTurn = (order, turn) => act(() => onTurn(order, turn));
    sendTranscriberError = (message) => act(() => onError(message));
    return transcriber as never;
  });
  vi.mocked(startMicrophone).mockReset().mockImplementation(async (onChunk) => {
    sendAudio = onChunk;
    return microphone;
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

function renderAssistant() {
  const user = userEvent.setup();
  const view = render(<SupportCallAssistant />);
  return {
    ...view,
    user,
    startButton: () => screen.getByRole("button", { name: /start call|connecting/i }),
    endButton: () => screen.getByRole("button", { name: "End call" }),
    status: () => screen.getByRole("status"),
  };
}

async function startLiveCall() {
  const view = renderAssistant();
  await view.user.click(view.startButton());
  await waitFor(() => expect(view.status()).toHaveTextContent("Live"));
  return view;
}

describe("SupportCallAssistant", () => {
  it("starts idle, ready to take a call", () => {
    const view = renderAssistant();

    expect(view.status()).toHaveTextContent("Idle");
    expect(view.startButton()).toBeEnabled();
    expect(view.endButton()).toBeDisabled();
    expect(screen.getByText("The transcript will appear here during the call.")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Summary" })).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  describe("starting a call", () => {
    it("shows that it is connecting while the token is fetched", async () => {
      let releaseToken!: () => void;
      fetchMock.mockImplementation(
        () =>
          new Promise((resolve) => {
            releaseToken = () => resolve(Response.json({ token: "temp-token" }));
          }),
      );
      const view = renderAssistant();

      await view.user.click(view.startButton());

      expect(view.status()).toHaveTextContent("Connecting");
      expect(view.startButton()).toHaveTextContent("Connecting…");
      expect(view.startButton()).toBeDisabled();
      expect(view.endButton()).toBeDisabled();

      await act(async () => releaseToken());
      await waitFor(() => expect(view.status()).toHaveTextContent("Live"));
    });

    it("connects the transcriber with the token, then turns on the microphone", async () => {
      const view = await startLiveCall();

      expect(fetchMock).toHaveBeenCalledWith("/api/get-streaming-token");
      expect(startTranscriber).toHaveBeenCalledWith(
        "temp-token",
        expect.any(Function),
        expect.any(Function),
      );
      expect(startMicrophone).toHaveBeenCalledTimes(1);
      expect(view.startButton()).toBeDisabled();
      expect(view.endButton()).toBeEnabled();
      expect(screen.getByText("Listening…")).toBeInTheDocument();
    });

    it("sends microphone audio to the transcriber as 16-bit PCM", async () => {
      await startLiveCall();

      sendAudio(new Float32Array([0, 1, -1]));

      expect(transcriber.sendAudio).toHaveBeenCalledTimes(1);
      const sent = transcriber.sendAudio.mock.calls[0][0] as ArrayBuffer;
      expect(Array.from(new Int16Array(sent))).toEqual([0, 32767, -32767]);
    });

    it("shows an error if the token can't be fetched", async () => {
      respondWith({ token: () => new Response(null, { status: 500 }) });
      const view = renderAssistant();

      await view.user.click(view.startButton());

      expect(await screen.findByRole("alert")).toHaveTextContent("Could not start the call.");
      expect(view.status()).toHaveTextContent("Error");
      expect(startTranscriber).not.toHaveBeenCalled();
      expect(startMicrophone).not.toHaveBeenCalled();
      expect(view.startButton()).toBeEnabled();
    });

    it("explains a denied microphone and closes the transcriber", async () => {
      vi.mocked(startMicrophone).mockRejectedValue(
        new DOMException("denied", "NotAllowedError"),
      );
      const view = renderAssistant();

      await view.user.click(view.startButton());

      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Microphone permission was denied. Allow it in your browser and try again.",
      );
      expect(view.status()).toHaveTextContent("Error");
      await waitFor(() => expect(transcriber.close).toHaveBeenCalledTimes(1));
    });

    it("clears the previous call when a new one starts", async () => {
      const view = await startLiveCall();
      sendTurn(0, { text: "First call", speaker: "A" });
      await view.user.click(view.endButton());
      await screen.findByText("Reason for call: Noise complaint.");

      await view.user.click(view.startButton());
      await waitFor(() => expect(view.status()).toHaveTextContent("Live"));

      expect(screen.queryByText("First call")).not.toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Summary" })).not.toBeInTheDocument();
    });
  });

  describe("live transcript", () => {
    it("shows each turn with its speaker", async () => {
      await startLiveCall();

      sendTurn(0, { text: "Police, how can I help?", speaker: "A" });
      sendTurn(1, { text: "My neighbour's music is very loud.", speaker: "B" });

      expect(screen.getByText("Police, how can I help?")).toBeInTheDocument();
      expect(screen.getByText("My neighbour's music is very loud.")).toBeInTheDocument();
      expect(screen.getByText("Speaker A")).toBeInTheDocument();
      expect(screen.getByText("Speaker B")).toBeInTheDocument();
      expect(
        screen.queryByText("The transcript will appear here during the call."),
      ).not.toBeInTheDocument();
    });

    it("replaces a turn as it is updated, rather than adding a new one", async () => {
      await startLiveCall();

      sendTurn(0, { text: "Police how", speaker: "A" });
      sendTurn(0, { text: "Police, how can I help?", speaker: "A" });

      expect(screen.queryByText("Police how")).not.toBeInTheDocument();
      expect(screen.getByText("Police, how can I help?")).toBeInTheDocument();
      expect(screen.getAllByText("Speaker A")).toHaveLength(1);
    });

    it("shows a turn without a speaker label when none was detected", async () => {
      await startLiveCall();

      sendTurn(0, { text: "Hello?" });

      expect(screen.getByText("Hello?")).toBeInTheDocument();
      expect(screen.queryByText(/^Speaker/)).not.toBeInTheDocument();
    });

    it("hides turns that have no words yet", async () => {
      await startLiveCall();

      sendTurn(0, { text: "", speaker: "A" });

      expect(screen.getByText("The transcript will appear here during the call.")).toBeInTheDocument();
    });

    it("stops the call and shows the error if the transcriber fails", async () => {
      const view = await startLiveCall();

      sendTranscriberError("Whoops, something went wrong! Please try again!");

      expect(screen.getByRole("alert")).toHaveTextContent(
        "Whoops, something went wrong! Please try again!",
      );
      expect(view.status()).toHaveTextContent("Error");
      expect(microphone.stop).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(transcriber.close).toHaveBeenCalledTimes(1));
      expect(view.startButton()).toBeEnabled();
    });
  });

  describe("ending a call", () => {
    it("stops the microphone, closes the transcriber and shows the summary", async () => {
      const view = await startLiveCall();
      sendTurn(0, { text: "Police, how can I help?", speaker: "A" });

      await view.user.click(view.endButton());

      expect(await screen.findByText("Reason for call: Noise complaint.")).toBeInTheDocument();
      expect(microphone.stop).toHaveBeenCalledTimes(1);
      expect(transcriber.close).toHaveBeenCalledTimes(1);
      expect(view.status()).toHaveTextContent("Idle");
      expect(view.startButton()).toBeEnabled();
      expect(view.endButton()).toBeDisabled();
      // The transcript stays visible after the call.
      expect(screen.getByText("Police, how can I help?")).toBeInTheDocument();
    });

    it("sends the transcript with speaker labels, in turn order", async () => {
      const view = await startLiveCall();
      sendTurn(1, { text: "My car has been scratched.", speaker: "B" });
      sendTurn(0, { text: "Police, how can I help?", speaker: "A" });
      sendTurn(2, { text: "Unlabelled words" });
      sendTurn(3, { text: "", speaker: "A" });

      await view.user.click(view.endButton());
      await screen.findByText("Reason for call: Noise complaint.");

      expect(fetchMock).toHaveBeenCalledWith("/api/get-call-summary", {
        method: "POST",
        body: "Speaker A: Police, how can I help?\nSpeaker B: My car has been scratched.\nUnlabelled words",
      });
    });

    it("includes turns that arrive while the transcriber is closing", async () => {
      let finishClosing!: () => void;
      transcriber.close.mockImplementation(
        () => new Promise<void>((resolve) => (finishClosing = resolve)),
      );
      const view = await startLiveCall();
      sendTurn(0, { text: "Hello", speaker: "A" });

      await view.user.click(view.endButton());
      expect(view.status()).toHaveTextContent("Ending");

      sendTurn(1, { text: "Last words", speaker: "B" });
      await act(async () => finishClosing());
      await screen.findByText("Reason for call: Noise complaint.");

      expect(fetchMock).toHaveBeenLastCalledWith("/api/get-call-summary", {
        method: "POST",
        body: "Speaker A: Hello\nSpeaker B: Last words",
      });
    });

    it("shows that it is summarising while waiting for the summary", async () => {
      let releaseSummary!: () => void;
      fetchMock.mockImplementation(async (url) => {
        if (url === "/api/get-streaming-token") return Response.json({ token: "temp-token" });
        return new Promise<Response>((resolve) => {
          releaseSummary = () => resolve(Response.json({ summary: "Done." }));
        });
      });
      const view = await startLiveCall();
      sendTurn(0, { text: "Hello", speaker: "A" });

      await view.user.click(view.endButton());

      await waitFor(() => expect(view.status()).toHaveTextContent("Summarising"));
      expect(screen.getByText("Summarising…")).toBeInTheDocument();

      await act(async () => releaseSummary());
      expect(await screen.findByText("Done.")).toBeInTheDocument();
    });

    it("skips the summary request when nobody spoke", async () => {
      const view = await startLiveCall();

      await view.user.click(view.endButton());

      expect(await screen.findByText("Nothing was said during this call.")).toBeInTheDocument();
      expect(fetchMock).not.toHaveBeenCalledWith("/api/get-call-summary", expect.anything());
      expect(view.status()).toHaveTextContent("Idle");
    });

    it("shows an error if the summary can't be generated", async () => {
      respondWith({ summary: () => new Response(null, { status: 500 }) });
      const view = await startLiveCall();
      sendTurn(0, { text: "Hello", speaker: "A" });

      await view.user.click(view.endButton());

      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Whoops! Unable to generate a summary",
      );
      expect(screen.getByText("No summary yet.")).toBeInTheDocument();
      expect(view.status()).toHaveTextContent("Idle");
    });

    it("still finishes the call if closing the transcriber fails", async () => {
      transcriber.close.mockRejectedValue(new Error("already closed"));
      const view = await startLiveCall();
      sendTurn(0, { text: "Hello", speaker: "A" });

      await view.user.click(view.endButton());

      expect(await screen.findByText("Reason for call: Noise complaint.")).toBeInTheDocument();
    });
  });

  it("turns the microphone off and closes the session if the page is left mid-call", async () => {
    const view = await startLiveCall();

    view.unmount();

    expect(microphone.stop).toHaveBeenCalledTimes(1);
    expect(transcriber.close).toHaveBeenCalledTimes(1);
  });
});
