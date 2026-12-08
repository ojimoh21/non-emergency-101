import type { NextRequest } from 'next/server'
import { isRateLimited } from "@/lib/rate-limit";

// Each visitor can request up to 10 summaries a minute.
const REQUESTS_PER_MINUTE = 10;
// About an hour of conversation. Anything longer is refused, which caps the
// cost of a single summary.
const MAX_TRANSCRIPT_CHARACTERS = 60_000;

const SUMMARY_MODEL = 'qwen3.5-4b-32k-fast';
const SUMMARY_URL = 'https://llm-gateway.assemblyai.com/v1/chat/completions';
const SUMMARY_PROMPT = `
You summarise UK police 101 (non-emergency) calls for the call handler who took the call.

The transcript comes from live speech-to-text, so it may contain mistakes. Lines may start with a speaker label such as "Speaker A:"; the call handler usually speaks first. Personal details have been replaced with tags such as [PERSON_NAME], [PHONE_NUMBER] and [EMAIL_ADDRESS]. Keep those tags as they are and never guess the real details.

Write plain text, with no Markdown, using exactly these headings:

Reason for call: one sentence.
What happened: up to 4 short bullet points, each starting with "- ".
Location: the location if one was given, otherwise "Not given".
People and vehicles involved: brief descriptions, otherwise "None mentioned".
Risk: "Low", "Medium" or "High", with a short reason.
Action agreed: what the caller was told or what happens next, otherwise "None agreed".
Follow-up needed: anything still missing or to be done, otherwise "None".

Rules:
- Only use information stated in the transcript. If something is unclear, say "Unclear".
- Do not invent details, names, times or crime reference numbers.
- If anything suggests immediate danger, an injury or a crime in progress, start the summary with "URGENT: may need a 999 response" and say why.
- Keep the whole summary under 150 words.`

// Once a call has ended, we want to display a summary of the call to the call
// handler.
const getSummary = async (transcript: string) => {
  const api_key = process.env.ASSEMBLYAI_API_KEY;
  if (!api_key) throw new Error("Failed to generate summary - no AssemblyAI API key present");
  if (!transcript) throw new Error("Failed to generate summary - no transcript present");

  const response = await fetch(SUMMARY_URL, {
    method: "POST",
    headers: { authorization: api_key, "content-type": "application/json" },
    body: JSON.stringify({
      model: SUMMARY_MODEL,
      messages: [
        { role: "system", content: SUMMARY_PROMPT },
        { role: "user", content: transcript },
      ],
    }),
  });

  if (!response.ok) throw new Error(`Failed to get call summary: ${response.status} - ${await response.text()}`);

  const data = await response.json();
  return data.choices[0].message.content;
}

export async function POST(req: NextRequest) {
  const requestID = crypto.randomUUID()

  if (isRateLimited(req, "summary", REQUESTS_PER_MINUTE, 60_000)) {
    return Response.json(
      { error: "Too many summaries requested. Please wait a minute and try again." },
      { status: 429, headers: { "X-Request-Id": requestID } }
    );
  }

  const transcript = await req.text();
  if (transcript.length > MAX_TRANSCRIPT_CHARACTERS) {
    return Response.json(
      { error: "The transcript is too long to summarise." },
      { status: 413, headers: { "X-Request-Id": requestID } }
    );
  }

  try {
    const summary = await getSummary(transcript);
    return Response.json({ summary });
  } catch (error) {
    console.error(`Request ID: ${requestID}`, error);
    return Response.json(
      { error: "Failed to generate a summary in AssemblyAI" },
      { status: 500, headers: { "X-Request-Id": requestID } }
    )
  }
}
