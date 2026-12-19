import { SAMPLE_RATE } from "./microphone";
import { StreamingTranscriber } from "assemblyai";
const STT_MODEL = 'assemblyai-stt-3-7-realtime';

// One turn of the conversation. speaker is a label such as "A" or "B", and is
// missing when AssemblyAI couldn't tell who was speaking.
export type Turn = { text: string; speaker?: string };

// Create a transcriber with the assemblyAI token, set up the event handlers,
// then connect it and return it.
export const startTranscriber = async(
  token: string,
  onTurn: (order: number, turn: Turn) => void,
  // Called if the session fails, and whenever it closes, even if we closed it.
  onLost: (message: string) => void
): Promise<StreamingTranscriber>  => {
  const transcriber = new StreamingTranscriber({
    token,
    sampleRate: SAMPLE_RATE,
    speechModel: STT_MODEL,
    speakerLabels: true,
    maxSpeakers: 3,
    includePartialTurns: true,
    redactPii: true,
    redactPiiPolicies: ["person_name", "phone_number", "email_address"],
    redactPiiSub: "entity_name",
  });

  transcriber.on("open", ({ id, expires_at }) => console.log('Session ID:', id, 'Expires at:', expires_at));
  transcriber.on("close", (code: number, reason: string) => {
    console.log('Closed', code, reason);
    onLost("The connection closed, so the transcript has stopped. Copy anything you need before starting a new call.");
  });
  transcriber.on("turn", ({ turn_order, transcript, speaker_label }) => {
    onTurn(turn_order, { text: transcript, speaker: speaker_label });
  });
  transcriber.on("error", (error: Error) => {
      console.error('Error', error);
      onLost("Whoops, something went wrong! Please try again!")
    }
  );

  await transcriber.connect();

  return transcriber;
}
