// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The limiter keeps its counts in module state, so each test imports a fresh copy.
let isRateLimited: typeof import("@/lib/rate-limit").isRateLimited;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  ({ isRateLimited } = await import("@/lib/rate-limit"));
});

afterEach(() => {
  vi.useRealTimers();
});

const WINDOW = 60_000;

function requestFrom(forwardedFor?: string) {
  return new Request("http://localhost/api/test", {
    headers: forwardedFor ? { "x-forwarded-for": forwardedFor } : {},
  });
}

function hit(times: number, request: Request, route = "token", limit = 3) {
  return Array.from({ length: times }, () => isRateLimited(request, route, limit, WINDOW));
}

describe("isRateLimited", () => {
  it("allows up to the limit, then blocks", () => {
    expect(hit(5, requestFrom("1.1.1.1"))).toEqual([false, false, false, true, true]);
  });

  it("counts each visitor separately", () => {
    hit(3, requestFrom("1.1.1.1"));

    expect(isRateLimited(requestFrom("1.1.1.1"), "token", 3, WINDOW)).toBe(true);
    expect(isRateLimited(requestFrom("2.2.2.2"), "token", 3, WINDOW)).toBe(false);
  });

  it("counts each route separately", () => {
    hit(3, requestFrom("1.1.1.1"), "token");

    expect(isRateLimited(requestFrom("1.1.1.1"), "token", 3, WINDOW)).toBe(true);
    expect(isRateLimited(requestFrom("1.1.1.1"), "summary", 3, WINDOW)).toBe(false);
  });

  it("identifies the visitor by the first x-forwarded-for address", () => {
    hit(3, requestFrom("1.1.1.1, 10.0.0.1"));

    // Same client behind a different proxy, with stray whitespace.
    expect(isRateLimited(requestFrom(" 1.1.1.1 , 10.0.0.2"), "token", 3, WINDOW)).toBe(true);
  });

  it("groups requests without x-forwarded-for together", () => {
    hit(3, requestFrom());

    expect(isRateLimited(requestFrom(), "token", 3, WINDOW)).toBe(true);
  });

  it("starts counting again once the window has passed", () => {
    hit(4, requestFrom("1.1.1.1"));

    vi.advanceTimersByTime(WINDOW + 1);

    expect(hit(4, requestFrom("1.1.1.1"))).toEqual([false, false, false, true]);
  });

  it("keeps blocking until the window has fully passed", () => {
    hit(4, requestFrom("1.1.1.1"));

    vi.advanceTimersByTime(WINDOW - 1);

    expect(isRateLimited(requestFrom("1.1.1.1"), "token", 3, WINDOW)).toBe(true);
  });

  it("keeps counting correctly after clearing out expired visitors", () => {
    // Enough visitors to trigger the clean-up of expired entries.
    for (let i = 0; i < 1000; i++) isRateLimited(requestFrom(`10.0.${i >> 8}.${i & 255}`), "token", 3, WINDOW);
    hit(2, requestFrom("1.1.1.1"));

    vi.advanceTimersByTime(WINDOW + 1);
    // This visitor's first request after the window triggers the clean-up.
    isRateLimited(requestFrom("9.9.9.9"), "token", 3, WINDOW);

    expect(hit(4, requestFrom("1.1.1.1"))).toEqual([false, false, false, true]);
  });
});
