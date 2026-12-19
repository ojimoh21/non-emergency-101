import { useEffect, useRef } from "react";
import { MicIcon } from "@/components/icons";
import type { Turn } from "@/lib/assemblyai";

// Shows each turn as its own paragraph, with its speaker, and keeps the newest
// one in view.
export function TranscriptBody({ turns }: { turns: Turn[] }) {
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
