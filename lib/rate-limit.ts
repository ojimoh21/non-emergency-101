// A simple limit on how often each visitor can call a route.
//
// It's kept in the server's memory, so it resets when the server restarts and
// isn't shared if the app runs on several servers. That's fine for a demo; a
// real deployment would keep the counts in a shared store such as Redis.

const hits = new Map<string, { count: number; resetAt: number }>();

// Returns true if this visitor has made more than `limit` requests to this
// route in the last `windowMs` milliseconds.
export function isRateLimited(
  request: Request,
  route: string,
  limit: number,
  windowMs: number,
): boolean {
  const now = Date.now();
  const key = `${route}:${visitorId(request)}`;
  const entry = hits.get(key);

  if (!entry || now > entry.resetAt) {
    hits.set(key, { count: 1, resetAt: now + windowMs });
    removeExpired(now);
    return false;
  }

  entry.count += 1;
  return entry.count > limit;
}

// The visitor's IP address, as passed on by the hosting provider.
function visitorId(request: Request): string {
  return request.headers.get("x-forwarded-for")?.split(",")[0].trim() || "local";
}

// Stops the map growing forever.
function removeExpired(now: number) {
  if (hits.size < 1000) return;
  for (const [key, entry] of hits) {
    if (now > entry.resetAt) hits.delete(key);
  }
}
