"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { StreamingTranscriber } from "assemblyai";
import {
  describeMicrophoneError,
  startMicrophone,
  type Microphone,
  convert32ArrayTo16IntArray,
} from "@/lib/microphone";

import { startTranscriber, type Turn } from "@/lib/assemblyai";
import { AlertIcon, DocumentIcon, MicIcon, PhoneIcon, PhoneOffIcon } from "@/components/icons";
import { TranscriptBody } from "@/components/TranscriptBody";
import { responseError, UserFacingError } from "@/lib/user-facing-error";

export type CallStatus =
  | "idle"
  | "connecting"
  | "live"
  | "ending"
  | "summarising"
  | "error";

// How each status looks: the pill's colours, whether its dot pulses, and the
// hint shown next to the call buttons.
const STATUS_STYLES: Record<
  CallStatus,
  { label: string; pill: string; dot: string; pulse: boolean; hint: string }
> = {
  idle: {
    label: "Idle",
    pill: "bg-slate-100 text-slate-700 ring-slate-200",
    dot: "bg-slate-400",
    pulse: false,
    hint: "Press Start call when the caller is on the line.",
  },
  connecting: {
    label: "Connecting",
    pill: "bg-amber-50 text-amber-800 ring-amber-200",
    dot: "bg-amber-500",
    pulse: true,
    hint: "Connecting to the transcription service…",
  },
  live: {
    label: "Live",
    pill: "bg-emerald-50 text-emerald-800 ring-emerald-200",
    dot: "bg-emerald-500",
    pulse: true,
    hint: "Listening. The transcript updates as people speak.",
  },
  ending: {
    label: "Ending",
    pill: "bg-amber-50 text-amber-800 ring-amber-200",
    dot: "bg-amber-500",
    pulse: true,
    hint: "Finishing the last sentence…",
  },
  summarising: {
    label: "Summarising",
    pill: "bg-blue-50 text-blue-800 ring-blue-200",
    dot: "bg-blue-500",
    pulse: true,
    hint: "Writing the summary…",
  },
  error: {
    label: "Error",
    pill: "bg-red-50 text-red-800 ring-red-200",
    dot: "bg-red-500",
    pulse: false,
    hint: "Something went wrong. You can try again.",
  },
};

export function SupportCallAssistant() {
  const [status, setStatus] = useState<CallStatus>("idle");
  const [transcript, setTranscript] = useState<Record<number, Turn>>({});
  const [summary, setSummary] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [callEnded, setCallEnded] = useState(false);
  const microphoneRef = useRef<Microphone | null>(null);
  const transcriberRef = useRef< StreamingTranscriber | null>(null);
  // The same turns as `transcript`, but always the latest version, so code that
  // is still running after a wait (like endCall) doesn't read an old copy.
  const transcriptRef = useRef<Record<number, Turn>>({});
  // Goes up each time a call starts, ends or is abandoned. handleStartCall
  // compares it after each wait, to tell whether its call is still wanted, and
  // uses it to ignore errors from sessions we have finished with.
  const callIdRef = useRef(0);

  // ---------------------------------------------------------------------------
  // Audio: called about 16 times a second while the microphone is on.
  // The audio format is documented at the top of lib/microphone.ts.
  // ---------------------------------------------------------------------------

  function handleAudioChunk(chunk: Float32Array) {
    if (!transcriberRef.current) return;
    const convertedAudioChunk = convert32ArrayTo16IntArray(chunk);
    transcriberRef.current.sendAudio(convertedAudioChunk.buffer);
  }

  // Called by lib/assemblyai.ts each time a turn arrives. Saves the turn under
  // its turn number, so updates to the same turn replace it. The ref gets a new
  // object each time, and the state is set from it, so the page redraws.
  function handleTurn(order: number, turn: Turn) {
    transcriptRef.current = { ...transcriptRef.current, [order]: turn };
    setTranscript(transcriptRef.current);
  }

  // Called when the session fails or closes without us ending it. A live call is
  // ended, so what was said still gets summarised. A call that is still
  // connecting has nothing to summarise, so it just stops.
  function handleSessionLost(message: string) {
    setError(message);
    if (microphoneRef.current) {
      void endCall("error");
    } else {
      void stopCall();
      setStatus("error");
    }
  }

  // ---------------------------------------------------------------------------
  // Call controls
  // ---------------------------------------------------------------------------

  // Turns the microphone off, closes the session, and tells a call that is still
  // connecting to stop and clean up after itself. The refs are cleared and the
  // call ID goes up first, so nothing is closed twice and any more errors from
  // this session are ignored.
  async function stopCall() {
    callIdRef.current += 1;
    microphoneRef.current?.stop();
    microphoneRef.current = null;
    const transcriber = transcriberRef.current;
    transcriberRef.current = null;
    if (transcriber) await closeTranscriber(transcriber);
  }

  async function handleStartCall() {
    const callId = ++callIdRef.current;
    const isAbandoned = () => callIdRef.current !== callId;

    setError(null);
    transcriptRef.current = {};
    setTranscript({});
    setSummary("");
    setCallEnded(false);
    setStatus("connecting");

    try {
      const response = await fetch("/api/get-streaming-token");
      if (!response.ok) throw await responseError(response, "Token route");
      const { token } = await response.json();
      if (isAbandoned()) return;

      const transcriber = await startTranscriber(token, handleTurn, (message) => {
        if (!isAbandoned()) handleSessionLost(message);
      });
      if (isAbandoned()) {
        await closeTranscriber(transcriber);
        return;
      }
      transcriberRef.current = transcriber;

      const microphone = await startMicrophone(handleAudioChunk);
      if (isAbandoned()) {
        microphone.stop();
        return;
      }
      microphoneRef.current = microphone;
      setStatus("live");
    } catch (error) {
      console.error(error)
      // Whatever ended the call has already updated the page.
      if (isAbandoned()) return;
      void stopCall();
      setError(describeMicrophoneError(error) );
      setStatus("error");
    }
  }

  // Stops the call and summarises it, then settles on finalStatus: "idle", or
  // "error" if the call was cut off.
  async function endCall(finalStatus: "idle" | "error") {
    setStatus("ending");
    await stopCall();
    setCallEnded(true);

    // If nobody spoke, there's nothing to summarise, so skip the request.
    const transcriptText = formatTranscript(spokenTurns(transcriptRef.current));
    if (!transcriptText) {
      setSummary("Nothing was said during this call.");
      setStatus(finalStatus);
      return;
    }

    try {
      setStatus("summarising")
      const response = await fetch("/api/get-call-summary", {
        method: "POST",
        body: transcriptText
      });

      if (!response.ok) throw await responseError(response, "Summary route");

      const { summary } = await response.json();
      setSummary(summary);

    } catch (error) {
      console.error(error)
      const message =
        error instanceof UserFacingError ? error.message : "Whoops! Unable to generate a summary";
      // If the call was cut off, keep that error on screen too.
      setError((current) => (current ? `${current} ${message}` : message));
    }

    setStatus(finalStatus);
  }

  // Stop the call if the page is left part-way through. The braces make this
  // cleanup return nothing, which React requires, so it doesn't wait for close().
  useEffect(() => {
    return () => {
      void stopCall();
    };
  }, []);

  const canStart = status === "idle" || status === "error";
  const canEnd = status === "live";

  const style = STATUS_STYLES[status];
  const turns = spokenTurns(transcript);

  return (
    <main className="min-h-screen bg-gradient-to-b from-slate-100 to-white px-4 py-10 text-slate-900 sm:py-14">
      <div className="mx-auto flex max-w-3xl flex-col gap-6">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="grid size-11 place-items-center rounded-xl bg-blue-900 text-white shadow-sm">
              <PhoneIcon className="size-5" />
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-blue-800">
                101 · Non-emergency
              </p>
              <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">
                Call assistant
              </h1>
            </div>
          </div>

          <p
            role="status"
            className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-sm font-medium ring-1 ${style.pill}`}
          >
            <span aria-hidden className="relative flex size-2.5">
              {style.pulse && (
                <span
                  className={`absolute inline-flex size-full animate-ping rounded-full opacity-60 ${style.dot}`}
                />
              )}
              <span className={`relative inline-flex size-2.5 rounded-full ${style.dot}`} />
            </span>
            {style.label}
          </p>
        </header>

        {error && (
          <div
            role="alert"
            className="flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
          >
            <AlertIcon className="mt-0.5 size-4 shrink-0" />
            <p>{error}</p>
          </div>
        )}

        <section className="flex flex-wrap items-center justify-between gap-4 rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
          <p className="text-sm text-slate-600">{style.hint}</p>
          <div className="flex gap-3">
            <button
              type="button"
              onClick={handleStartCall}
              disabled={!canStart}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-800 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-800 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-400 disabled:shadow-none"
            >
              <PhoneIcon className="size-4" />
              {status === "connecting" ? "Connecting…" : "Start call"}
            </button>
            <button
              type="button"
              onClick={() => endCall("idle")}
              disabled={!canEnd}
              className="inline-flex items-center gap-2 rounded-lg bg-red-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-red-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-400 disabled:shadow-none"
            >
              <PhoneOffIcon className="size-4" />
              End call
            </button>
          </div>
        </section>

        <Card
          title="Live transcript"
          icon={<MicIcon className="size-4" />}
          aside={
            status === "live" && (
              <span className="text-xs font-medium text-emerald-700">Listening…</span>
            )
          }
        >
          <TranscriptBody turns={turns} />
        </Card>

        {callEnded && (
          <Card title="Summary" icon={<DocumentIcon className="size-4" />}>
            {summary ? (
              <p className="whitespace-pre-wrap text-sm leading-7 text-slate-800">{summary}</p>
            ) : (
              <p className="text-sm text-slate-500">
                {status === "summarising" ? "Summarising…" : "No summary yet."}
              </p>
            )}
          </Card>
        )}
      </div>
    </main>
  );
}

// ---------------------------------------------------------------------------
// Layout pieces
// ---------------------------------------------------------------------------

function Card(props: {
  title: string;
  icon: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-slate-200">
      <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-5 py-3.5">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-800">
          <span className="text-slate-400">{props.icon}</span>
          {props.title}
        </h2>
        {props.aside}
      </div>
      <div className="p-5">{props.children}</div>
    </section>
  );
}

// close() waits for the last turn to arrive.
async function closeTranscriber(transcriber: StreamingTranscriber) {
  try {
    await transcriber.close();
  } catch (error) {
    console.error("Could not close the transcriber", error);
  }
}

// The turns in order, leaving out any that have no words yet.
function spokenTurns(transcript: Record<number, Turn>): Turn[] {
  return Object.values(transcript).filter((turn) => turn.text);
}

// Turns the transcript into labelled lines for the summary, such as
// "Speaker A: Hello". Turns without a speaker are sent as plain text.
function formatTranscript(turns: Turn[]): string {
  return turns
    .map((turn) => (turn.speaker ? `Speaker ${turn.speaker}: ${turn.text}` : turn.text))
    .join("\n");
}
