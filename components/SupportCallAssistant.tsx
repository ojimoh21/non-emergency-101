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
  // is still running after a wait (like handleEndCall) doesn't read an old copy.
  const transcriptRef = useRef<Record<number, Turn>>({});

  // ---------------------------------------------------------------------------
  // UI updates: call these from your integration code.
  // ---------------------------------------------------------------------------

  function updateStatus(next: CallStatus) {
    // Setting "error" also turns the microphone off (see the effect below).
    setStatus(next);
  }

  function updateSummary(next: string) {
    setSummary(next);
  }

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

  // Called by lib/assemblyai.ts if the connection fails mid-call. Setting the
  // status to "error" also turns the microphone off (see the effect below).
  function handleTranscriberError(message: string) {
    setError(message);
    updateStatus("error");
  }

  // ---------------------------------------------------------------------------
  // Call controls
  // ---------------------------------------------------------------------------

  function stopMicrophone() {
    microphoneRef.current?.stop();
    microphoneRef.current = null;
  }

  // Closes the AssemblyAI session. close() waits for the last turn to arrive.
  // The ref is cleared first, so a second call can't close the same session twice.
  async function stopTranscriber() {
    const transcriber = transcriberRef.current;
    transcriberRef.current = null;
    if (!transcriber) return;

    try {
      await transcriber.close();
    } catch (error) {
      console.error("Could not close the transcriber", error);
    }
  }

  async function handleStartCall() {
    setError(null);
    transcriptRef.current = {};
    setTranscript({});
    updateSummary("");
    setCallEnded(false);
    updateStatus("connecting");

    try {
      const response = await fetch("/api/get-streaming-token");
      if (!response.ok) throw new Error(
        `RequestID: ${response.headers.get("X-Request-Id")} - Token route returned ${response.status}`
      );
      const { token } = await response.json();
      transcriberRef.current = await startTranscriber(token, handleTurn, handleTranscriberError);

      microphoneRef.current = await startMicrophone(handleAudioChunk);
      updateStatus("live");
    } catch (error) {
      console.error(error)
      setError(describeMicrophoneError(error) );
      updateStatus("error");
    }
  }

  async function handleEndCall() {
    updateStatus("ending");
    stopMicrophone();
    await stopTranscriber();
    setCallEnded(true);

    // If nobody spoke, there's nothing to summarise, so skip the request.
    const transcriptText = formatTranscript(transcriptRef.current);
    if (!transcriptText) {
      updateSummary("Nothing was said during this call.");
      updateStatus("idle");
      return;
    }

    try {
      updateStatus("summarising")
      const response = await fetch("/api/get-call-summary", {
        method: "POST",
        body: transcriptText
      });

      if (!response.ok) throw new Error(
        `RequestID: ${response.headers.get("X-Request-Id")} - Summary route returned ${response.status}`
      );

      const { summary } = await response.json();
      updateSummary(summary);

    } catch (error) {
      console.error(error)
      setError("Whoops! Unable to generate a summary");
    }

    updateStatus("idle");
  }

  // If anything fails, turn the microphone off and close the session.
  useEffect(() => {
    if (status === "error") {
      stopMicrophone();
      void stopTranscriber();
    }
  }, [status]);

  // Do the same if the page is left mid-call. The braces make this cleanup
  // return nothing, which React requires, so it doesn't wait for close().
  useEffect(() => {
    return () => {
      stopMicrophone();
      void stopTranscriber();
    };
  }, []);

  const canStart = status === "idle" || status === "error";
  const canEnd = status === "live";

  const style = STATUS_STYLES[status];
  const turns = Object.values(transcript).filter((turn) => turn.text);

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
              onClick={handleEndCall}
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

// Turns the transcript into labelled lines for the summary, such as
// "Speaker A: Hello". Turns without a speaker are sent as plain text.
function formatTranscript(transcript: Record<number, Turn>): string {
  return Object.values(transcript)
    .filter((turn) => turn.text)
    .map((turn) => (turn.speaker ? `Speaker ${turn.speaker}: ${turn.text}` : turn.text))
    .join("\n");
}

// Shows each turn as its own paragraph, with its speaker, and keeps the newest
// one in view.
function TranscriptBody({ turns }: { turns: Turn[] }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const latest = turns[turns.length - 1]?.text;

  useEffect(() => {
    const element = scrollRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [turns.length, latest]);

  if (turns.length === 0) {
    return (
      <div className="flex min-h-40 flex-col items-center justify-center gap-2 text-center text-sm text-slate-500">
        <MicIcon className="size-6 text-slate-300" />
        The transcript will appear here during the call.
      </div>
    );
  }

  return (
    <div ref={scrollRef} className="max-h-96 min-h-40 space-y-3 overflow-y-auto pr-1">
      {turns.map((turn, index) => (
        <div key={index} className="flex gap-3">
          {turn.speaker && (
            <span
              className={`mt-1 h-fit shrink-0 rounded-md px-2 py-0.5 text-xs font-semibold ${speakerColour(turn.speaker)}`}
            >
              Speaker {turn.speaker}
            </span>
          )}
          <p className="text-[15px] leading-7 text-slate-800">{turn.text}</p>
        </div>
      ))}
    </div>
  );
}

// Gives each speaker a consistent colour: "A" is always blue, "B" always violet.
function speakerColour(speaker: string): string {
  const colours = [
    "bg-blue-50 text-blue-800",
    "bg-violet-50 text-violet-800",
    "bg-teal-50 text-teal-800",
    "bg-orange-50 text-orange-800",
  ];
  return colours[(speaker.charCodeAt(0) - 65 + colours.length) % colours.length];
}

// ---------------------------------------------------------------------------
// Icons (outline style, sized with className)
// ---------------------------------------------------------------------------

function Icon({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      {children}
    </svg>
  );
}

function PhoneIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z" />
    </Icon>
  );
}

function PhoneOffIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <path d="M10.68 13.31a16 16 0 0 0 3.41 2.6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7 2 2 0 0 1 1.72 2v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.42 19.42 0 0 1-3.33-2.67m-2.67-3.34a19.79 19.79 0 0 1-3.07-8.63A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91" />
      <path d="M22 2 2 22" />
    </Icon>
  );
}

function MicIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
      <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
      <path d="M12 19v3" />
    </Icon>
  );
}

function AlertIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <circle cx="12" cy="12" r="10" />
      <path d="M12 8v4" />
      <path d="M12 16h.01" />
    </Icon>
  );
}

function DocumentIcon({ className }: { className?: string }) {
  return (
    <Icon className={className}>
      <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
      <path d="M14 2v4a2 2 0 0 0 2 2h4" />
      <path d="M16 13H8" />
      <path d="M16 17H8" />
      <path d="M10 9H8" />
    </Icon>
  );
}
