export const FAST_RETRY_ATTEMPTS = 5;

// Equal jitter avoids synchronized retries while preserving a minimum delay.
export function retryDelay(attempts: number, random = Math.random()): number {
  // After the initial burst, probe at most roughly four times per day per task.
  if (attempts >= FAST_RETRY_ATTEMPTS - 1)
    return 21600 + Math.floor(3600 * random);
  const base = Math.min(60 * 2 ** Math.min(attempts, 8), 21600);
  return Math.min(21600, base + Math.floor(base * random));
}

export function nextUtcDay(timestamp = Date.now()): number {
  const date = new Date(timestamp);
  return Math.floor(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1) /
      1000,
  );
}
