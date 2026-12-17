// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import { POST } from "@/app/api/get-call-summary/route";

const fetchMock = vi.fn<typeof fetch>();

const TRANSCRIPT = "Speaker A: Police, how can I help?\nSpeaker B: Someone has scratched my car.";

// The rate limiter is shared across the file, so each request comes from a
// new address unless a test wants to reuse one.
let visitor = 0;
function newRequest(body: string, ip = `192.0.2.${++visitor}`) {
  return new Request("http://localhost/api/get-call-summary", {
    method: "POST",
    headers: { "x-forwarded-for": ip },
    body,
  }) as NextRequest;
}

function llmReply(content: string) {
  return Response.json({ choices: [{ message: { content } }] });
}

beforeEach(() => {
  vi.stubEnv("ASSEMBLYAI_API_KEY", "test-api-key");
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  // A new Response each time: a body can only be read once.
  fetchMock.mockImplementation(async () => llmReply("Reason for call: Criminal damage to a car."));
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("POST /api/get-call-summary", () => {
  it("returns the summary written by the model", async () => {
    const response = await POST(newRequest(TRANSCRIPT));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      summary: "Reason for call: Criminal damage to a car.",
    });
  });

  it("sends the transcript to the LLM gateway with the summary instructions", async () => {
    await POST(newRequest(TRANSCRIPT));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://llm-gateway.assemblyai.com/v1/chat/completions");
    expect(init?.method).toBe("POST");
    expect(init?.headers).toMatchObject({ authorization: "test-api-key" });

    const body = JSON.parse(init?.body as string);
    expect(body.messages).toHaveLength(2);
    expect(body.messages[0].role).toBe("system");
    expect(body.messages[0].content).toContain("UK police 101 (non-emergency) calls");
    expect(body.messages[0].content).toContain("URGENT: may need a 999 response");
    expect(body.messages[1]).toEqual({ role: "user", content: TRANSCRIPT });
  });

  it("accepts a transcript of exactly 60,000 characters", async () => {
    const response = await POST(newRequest("a".repeat(60_000)));

    expect(response.status).toBe(200);
  });

  it("refuses a transcript over 60,000 characters without calling the model", async () => {
    const response = await POST(newRequest("a".repeat(60_001)));

    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: "The transcript is too long to summarise." });
    expect(response.headers.get("X-Request-Id")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fails on an empty transcript without calling the model", async () => {
    const response = await POST(newRequest(""));

    expect(response.status).toBe(500);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fails without calling the model when no API key is set", async () => {
    vi.stubEnv("ASSEMBLYAI_API_KEY", "");

    const response = await POST(newRequest(TRANSCRIPT));

    expect(response.status).toBe(500);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fails without leaking the upstream error when the gateway refuses", async () => {
    fetchMock.mockResolvedValue(new Response("model overloaded", { status: 503 }));

    const response = await POST(newRequest(TRANSCRIPT));

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: "Failed to generate a summary in AssemblyAI",
    });
    expect(response.headers.get("X-Request-Id")).toBeTruthy();
  });

  it("fails when the gateway returns no choices", async () => {
    fetchMock.mockResolvedValue(Response.json({ choices: [] }));

    const response = await POST(newRequest(TRANSCRIPT));

    expect(response.status).toBe(500);
  });

  it("allows 10 summaries a minute per visitor", async () => {
    const ip = "198.51.100.1";
    for (let i = 0; i < 10; i++) {
      expect((await POST(newRequest(TRANSCRIPT, ip))).status).toBe(200);
    }

    const response = await POST(newRequest(TRANSCRIPT, ip));

    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({
      error: "Too many summaries requested. Please wait a minute and try again.",
    });
    expect(fetchMock).toHaveBeenCalledTimes(10);
  });
});
