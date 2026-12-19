// An error whose message is written for the call handler, so it can be shown on
// the page. Any other error gets a general message instead.
export class UserFacingError extends Error {}

// Turns a failed response from one of our API routes into an error. A 4xx
// message, such as "Too many calls started", tells the call handler what to do.
// A 5xx message describes a server problem, so it's only logged.
export async function responseError(response: Response, route: string): Promise<Error> {
  const details = new Error(
    `RequestID: ${response.headers.get("X-Request-Id")} - ${route} returned ${response.status}`,
  );
  if (response.status >= 500) return details;

  const body = await response.json().catch(() => null);
  return typeof body?.error === "string"
    ? new UserFacingError(body.error, { cause: details })
    : details;
}
