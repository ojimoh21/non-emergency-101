// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/get-streaming-token/route";

const fetchMock = vi.fn<typeof fetch>();

// The rate limiter is shared across the file, so each request comes from a
// new address unless a test wants to reuse one.
let visitor = 0;
function newRequest(ip = `192.0.2.${++visitor}`) {
  return new Request("http://localhost/api/get-streaming-token", {
    headers: { "x-forwarded-for": ip },
  });
}

beforeEach(() => {
  vi.stubEnv("ASSEMBLYAI_API_KEY", "test-api-key");
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  // A new Response each time: a body can only be read once.
  fetchMock.mockImplementation(async () => Response.json({ token: "temp-token" }));
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("GET /api/get-streaming-token", () => {
  it("returns a temporary streaming token", async () => {
    const response = await GET(newRequest());

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ token: "temp-token" });
  });

  it("requests a short-lived token with a one-hour session cap", async () => {
    await GET(newRequest());

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://token.assemblyai.com/v1/token");
    expect(init?.method).toBe("POST");
    expect(init?.headers).toMatchObject({ Authorization: "test-api-key" });
    expect(JSON.parse(init?.body as string)).toEqual({
      product: "streaming",
      expires_in_seconds: 120,
      max_session_duration_seconds: 3600,
    });
  });

  it("fails without calling AssemblyAI when no API key is set", async () => {
    vi.stubEnv("ASSEMBLYAI_API_KEY", "");

    const response = await GET(newRequest());

    expect(fetchMock).not.toHaveBeenCalled();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "Failed to fetch AssemblyAI token" });
    expect(response.headers.get("X-Request-Id")).toBeTruthy();
  });

  it("fails without leaking the upstream error when AssemblyAI refuses", async () => {
    fetchMock.mockResolvedValue(new Response("Invalid API key", { status: 401 }));

    const response = await GET(newRequest());

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "Failed to fetch AssemblyAI token" });
    expect(response.headers.get("X-Request-Id")).toBeTruthy();
  });

  it("fails when AssemblyAI can't be reached", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));

    const response = await GET(newRequest());

    expect(response.status).toBe(500);
  });

  it("allows 10 calls a minute per visitor", async () => {
    const ip = "198.51.100.1";
    for (let i = 0; i < 10; i++) {
      expect((await GET(newRequest(ip))).status).toBe(200);
    }

    const response = await GET(newRequest(ip));

    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({
      error: "Too many calls started. Please wait a minute and try again.",
    });
    expect(response.headers.get("X-Request-Id")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(10);
    // Other visitors are unaffected.
    expect((await GET(newRequest())).status).toBe(200);
  });
});
