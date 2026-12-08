import { isRateLimited } from "@/lib/rate-limit";

// Each visitor can start up to 10 calls a minute.
const REQUESTS_PER_MINUTE = 10;
// Caps how long a call made with one token can last, which caps its cost.
const MAX_CALL_SECONDS = 60 * 60;

const getToken = async () => {
  // If there is no API key, do not even run this function
  if (!process.env.ASSEMBLYAI_API_KEY) {
    throw new Error("There is no AssemblyAI API key present.");
  }

  // Make a request to AssemblyAI to mint a token the browser can use. This
  // token is specifically for streaming which is real-time stt. It expires after
  // 120 seconds.
  // If there is an error, return early otherwise return the token.
  const response = await fetch("https://token.assemblyai.com/v1/token", {
    method: "POST",
    headers: {
      Authorization: process.env.ASSEMBLYAI_API_KEY,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      product: "streaming",
      expires_in_seconds: 120,
      max_session_duration_seconds: MAX_CALL_SECONDS,
    }),
  });
  if (!response.ok) throw new Error(`Token request failed: ${response.status} - ${await response.text()}`);
  const { token } = await response.json();
  return token;
}

// This function will be used to get a token from assemblyAI when a agent
// clicks "Start call"
export async function GET(request: Request) {
  const requestID = crypto.randomUUID()

  if (isRateLimited(request, "token", REQUESTS_PER_MINUTE, 60_000)) {
    return Response.json(
      { error: "Too many calls started. Please wait a minute and try again." },
      { status: 429, headers: { "X-Request-Id": requestID } }
    );
  }

  try {
    const token = await getToken();
    return Response.json({ token });
  } catch (error) {
    console.error(`Request ID: ${requestID}`, error);
    return Response.json(
      { error: "Failed to fetch AssemblyAI token" },
      { status: 500, headers: { "X-Request-Id": requestID } }
    );
  }
}
