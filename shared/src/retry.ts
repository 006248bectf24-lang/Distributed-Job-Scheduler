/**
 * Computes retry delay using exponential backoff with full jitter to avoid
 * synchronized retry storms across worker nodes.
 */
export function calculateBackoffDelayMs(
  attempt: number,
  baseDelayMs = 1_000,
  maxDelayMs = 60_000,
  jitterFactor = 0.3,
  randomFn: () => number = Math.random,
): number {
  const safeAttempt = Math.max(1, Math.floor(attempt));
  const exponential = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, safeAttempt - 1));
  const clampedJitter = Math.max(0, Math.min(1, jitterFactor));
  const jitterSpread = exponential * clampedJitter;
  // Center jitter around exponential * (1 - jitterFactor/2) while keeping delay positive
  const delay = exponential - jitterSpread / 2 + randomFn() * jitterSpread;
  return Math.max(100, Math.round(delay));
}

/**
 * Determines whether a failed execution has exhausted all configured retries
 * and should be routed to the Dead-Letter Queue (DLQ).
 */
export function shouldSendToDlq(attempt: number, maxRetries: number): boolean {
  return attempt > maxRetries;
}
