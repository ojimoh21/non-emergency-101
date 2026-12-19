// The JSON error every API route returns, with a request ID to quote when
// reporting a problem. Server errors are logged under the same ID.
export function errorResponse(message: string, status: number, requestID: string): Response {
  return Response.json(
    { error: message },
    { status, headers: { "X-Request-Id": requestID } },
  );
}
