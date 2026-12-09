// Error messages and stack traces may contain URLs, page content, or credentials.
// Only fixed descriptions and explicitly selected numeric metadata belong in logs.
export function errorType(error: unknown): string {
  if (error instanceof SyntaxError) return "SyntaxError";
  if (error instanceof TypeError) return "TypeError";
  if (error instanceof Error) return "Error";
  return "unknown";
}

export function retryDetails(
  retryable: boolean,
  delay: number,
  retryAt: number | null,
  attempt: number,
  maxAttempts: number | null,
) {
  return {
    attempt,
    maxAttempts,
    retryable,
    retryDelaySeconds: retryable ? delay : null,
    retryAt: retryAt === null ? null : new Date(retryAt * 1000).toISOString(),
    nextAction: retryable
      ? "Retry after the recorded time."
      : "Automatic retries stopped; inspect the cause before manually retrying.",
  };
}
