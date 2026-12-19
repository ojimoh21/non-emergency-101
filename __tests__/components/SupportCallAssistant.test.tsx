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
let sendClose: () => void;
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

  vi.mocked(startTranscriber).mockReset().mockImplementation(async (_token, onTurn, onLost) => {
    sendTurn = (order, turn) => act(() => onTurn(order, turn));
    sendTranscriberError = (message) => act(() => onLost(message));
    sendClose = () => sendTranscriberError("The connection closed, so the transcript has stopped.");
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
      respondWith({
        token: () => Response.json({ error: "Failed to fetch AssemblyAI token" }, { status: 500 }),
      });
      const view = renderAssistant();

      await view.user.click(view.startButton());

      expect(await screen.findByRole("alert")).toHaveTextContent("Could not start the call.");
      expect(view.status()).toHaveTextContent("Error");
      expect(startTranscriber).not.toHaveBeenCalled();
      expect(startMicrophone).not.toHaveBeenCalled();
      expect(view.startButton()).toBeEnabled();
    });

    it("explains that too many calls were started", async () => {
      const message = "Too many calls started. Please wait a minute and try again.";
      respondWith({ token: () => Response.json({ error: message }, { status: 429 }) });
      const view = renderAssistant();

      await view.user.click(view.startButton());

      expect(await screen.findByRole("alert")).toHaveTextContent(message);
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
      await waitFor(() => expect(view.status()).toHaveTextContent("Error"));
      expect(microphone.stop).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(transcriber.close).toHaveBeenCalledTimes(1));
      expect(view.startButton()).toBeEnabled();
    });
  });

  describe("when the session closes", () => {
    it("stops the call, says so and summarises what was said, if nobody ended it", async () => {
      const view = await startLiveCall();
      sendTurn(0, { text: "Hello", speaker: "A" });

      sendClose();

      expect(await screen.findByText("Reason for call: Noise complaint.")).toBeInTheDocument();
      expect(view.status()).toHaveTextContent("Error");
      expect(screen.getByRole("alert")).toHaveTextContent("the transcript has stopped");
      expect(microphone.stop).toHaveBeenCalledTimes(1);
      expect(view.startButton()).toBeEnabled();
      expect(screen.getByText("Hello")).toBeInTheDocument();
    });

    it("keeps the original error, and summarises once, if the session closes because of it", async () => {
      await startLiveCall();
      sendTurn(0, { text: "Hello", speaker: "A" });

      sendTranscriberError("Connection lost");
      sendClose();

      expect(await screen.findByText("Reason for call: Noise complaint.")).toBeInTheDocument();
      expect(screen.getByRole("alert")).toHaveTextContent("Connection lost");
      expect(
        fetchMock.mock.calls.filter(([url]) => url === "/api/get-call-summary"),
      ).toHaveLength(1);
    });

    it("shows both errors if the summary then fails too", async () => {
      respondWith({ summary: () => new Response(null, { status: 500 }) });
      const view = await startLiveCall();
      sendTurn(0, { text: "Hello", speaker: "A" });

      sendTranscriberError("Connection lost.");

      await waitFor(() =>
        expect(screen.getByRole("alert")).toHaveTextContent(
          "Connection lost. Whoops! Unable to generate a summary",
        ),
      );
      expect(view.status()).toHaveTextContent("Error");
    });

    it("doesn't allow a new call until a dropped one is summarised", async () => {
      let finishClosing!: () => void;
      transcriber.close.mockImplementation(
        () => new Promise<void>((resolve) => (finishClosing = resolve)),
      );
      const view = await startLiveCall();
      sendTurn(0, { text: "Hello", speaker: "A" });

      sendTranscriberError("Connection lost");

      expect(view.status()).toHaveTextContent("Ending");
      expect(view.startButton()).toBeDisabled();
      await act(async () => finishClosing());
      await screen.findByText("Reason for call: Noise complaint.");
      expect(view.startButton()).toBeEnabled();
    });

    it("isn't an error when the call handler ended the call", async () => {
      // Like the SDK, report the close before close() finishes.
      transcriber.close.mockImplementation(async () => sendClose());
      const view = await startLiveCall();
      sendTurn(0, { text: "Hello", speaker: "A" });

      await view.user.click(view.endButton());

      expect(await screen.findByText("Reason for call: Noise complaint.")).toBeInTheDocument();
      expect(view.status()).toHaveTextContent("Idle");
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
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

    it("carries on ending the call if the session fails while it is closing", async () => {
      let finishClosing!: () => void;
      transcriber.close.mockImplementation(
        () => new Promise<void>((resolve) => (finishClosing = resolve)),
      );
      const view = await startLiveCall();
      sendTurn(0, { text: "Hello", speaker: "A" });
      await view.user.click(view.endButton());

      sendTranscriberError("Connection lost");

      // Start call must stay off, or a new call could mix with this one.
      expect(view.status()).toHaveTextContent("Ending");
      expect(view.startButton()).toBeDisabled();

      await act(async () => finishClosing());
      expect(await screen.findByText("Reason for call: Noise complaint.")).toBeInTheDocument();
      expect(view.status()).toHaveTextContent("Idle");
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

    it.each([
      [429, "Too many summaries requested. Please wait a minute and try again."],
      [413, "The transcript is too long to summarise."],
    ])("explains why the summary was refused with a %i", async (status, message) => {
      respondWith({ summary: () => Response.json({ error: message }, { status }) });
      const view = await startLiveCall();
      sendTurn(0, { text: "Hello", speaker: "A" });

      await view.user.click(view.endButton());

      expect(await screen.findByRole("alert")).toHaveTextContent(message);
    });

    it("still finishes the call if closing the transcriber fails", async () => {
      transcriber.close.mockRejectedValue(new Error("already closed"));
      const view = await startLiveCall();
      sendTurn(0, { text: "Hello", speaker: "A" });

      await view.user.click(view.endButton());

      expect(await screen.findByText("Reason for call: Noise complaint.")).toBeInTheDocument();
    });
  });

  describe("when a call is abandoned while it is still connecting", () => {
    // Each of these holds one step of connecting open until the test releases it.
    function holdToken() {
      let release!: () => void;
      fetchMock.mockImplementation(
        () =>
          new Promise((resolve) => {
            release = () => resolve(Response.json({ token: "temp-token" }));
          }),
      );
      return () => act(async () => release());
    }

    function holdTranscriber() {
      let release!: () => void;
      vi.mocked(startTranscriber).mockImplementationOnce((_token, _onTurn, onLost) => {
        sendTranscriberError = (message) => act(() => onLost(message));
        return new Promise((resolve) => {
          release = () => resolve(transcriber as never);
        });
      });
      return () => act(async () => release());
    }

    function holdMicrophone() {
      let release!: () => void;
      let deny!: () => void;
      vi.mocked(startMicrophone).mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            release = () => resolve(microphone);
            deny = () => reject(new DOMException("denied", "NotAllowedError"));
          }),
      );
      return {
        release: () => act(async () => release()),
        deny: () => act(async () => deny()),
      };
    }

    it("doesn't open a session if the page is left while the token is fetched", async () => {
      const releaseToken = holdToken();
      const view = renderAssistant();
      await view.user.click(view.startButton());

      view.unmount();
      await releaseToken();

      expect(startTranscriber).not.toHaveBeenCalled();
      expect(startMicrophone).not.toHaveBeenCalled();
    });

    it("closes the session and leaves the microphone off if the page is left while connecting", async () => {
      const releaseTranscriber = holdTranscriber();
      const view = renderAssistant();
      await view.user.click(view.startButton());
      await waitFor(() => expect(startTranscriber).toHaveBeenCalled());

      view.unmount();
      await releaseTranscriber();

      expect(transcriber.close).toHaveBeenCalledTimes(1);
      expect(startMicrophone).not.toHaveBeenCalled();
    });

    it("turns the microphone off if the page is left while it is starting", async () => {
      const heldMicrophone = holdMicrophone();
      const view = renderAssistant();
      await view.user.click(view.startButton());
      await waitFor(() => expect(startMicrophone).toHaveBeenCalled());

      view.unmount();
      await heldMicrophone.release();

      expect(microphone.stop).toHaveBeenCalledTimes(1);
      expect(transcriber.close).toHaveBeenCalledTimes(1);
    });

    it("turns the microphone off and stays on the error if the session fails while it is starting", async () => {
      const heldMicrophone = holdMicrophone();
      const view = renderAssistant();
      await view.user.click(view.startButton());
      await waitFor(() => expect(startMicrophone).toHaveBeenCalled());

      sendTranscriberError("Connection lost");
      await heldMicrophone.release();

      expect(microphone.stop).toHaveBeenCalledTimes(1);
      expect(transcriber.close).toHaveBeenCalledTimes(1);
      expect(view.status()).toHaveTextContent("Error");
      expect(screen.getByRole("alert")).toHaveTextContent("Connection lost");
    });

    it("keeps the first error if the microphone is then denied", async () => {
      const heldMicrophone = holdMicrophone();
      const view = renderAssistant();
      await view.user.click(view.startButton());
      await waitFor(() => expect(startMicrophone).toHaveBeenCalled());

      sendTranscriberError("Connection lost");
      await heldMicrophone.deny();

      expect(screen.getByRole("alert")).toHaveTextContent("Connection lost");
    });

    it("doesn't let an abandoned attempt disturb the next call", async () => {
      const heldMicrophone = holdMicrophone();
      const view = renderAssistant();
      await view.user.click(view.startButton());
      await waitFor(() => expect(startMicrophone).toHaveBeenCalled());
      const sendOldError = sendTranscriberError;
      sendOldError("Connection lost");

      // The second call gets its own microphone, which must stay on.
      const secondMicrophone = { stop: vi.fn() };
      vi.mocked(startMicrophone).mockResolvedValueOnce(secondMicrophone);
      await view.user.click(view.startButton());
      await waitFor(() => expect(view.status()).toHaveTextContent("Live"));
      await heldMicrophone.release();
      sendOldError("Connection lost again");

      expect(microphone.stop).toHaveBeenCalledTimes(1);
      expect(secondMicrophone.stop).not.toHaveBeenCalled();
      expect(view.status()).toHaveTextContent("Live");
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });
  });

  it("turns the microphone off and closes the session if the page is left mid-call", async () => {
    const view = await startLiveCall();

    view.unmount();

    expect(microphone.stop).toHaveBeenCalledTimes(1);
    expect(transcriber.close).toHaveBeenCalledTimes(1);
  });
});
