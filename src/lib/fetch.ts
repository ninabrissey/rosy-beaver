/**
 * Fetch helpers: per-request timeout via AbortSignal, and a small retry-wrapper
 * used by the LLM path.
 *
 * Timeout policy (per project plan):
 * - Source APIs: 30s
 * - LLM SDK:     300s (5 min)
 * - LLM CLI:     600s (10 min)
 *
 * Retry policy: source APIs never retry; LLM retries only on explicit
 * "try again" signals (529, 502, 503, network errors). Never on timeout.
 */

/**
 * Options for `withRetry`. Every field is required so callers make the
 * retry policy explicit at each call site.
 */
export type RetryOptions = {
  readonly attempts: number;
  readonly backoffMs: number;
  readonly isRetryable: (err: unknown) => boolean;
};

/**
 * Perform `fetch` with a hard timeout enforced via `AbortSignal`. If the
 * timeout fires, the returned Response promise rejects with an
 * `AbortError`.
 *
 * @param url - target URL
 * @param init - standard fetch init; a `signal` here is composed with the timeout
 * @param timeoutMs - hard timeout in milliseconds (default 30_000)
 * @returns the `Response` if it arrives before the timeout
 * @throws `AbortError` if the timeout elapses; whatever `fetch` throws otherwise
 */
export async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 30_000,
): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Run `fn`, retrying on failures the caller classifies as retryable.
 * Backoff is exponential: `backoffMs * 2^attempt`.
 *
 * @param fn - the async operation to attempt
 * @param opts - number of attempts, base backoff, and retryable-error predicate
 * @returns the resolved value from `fn` on success
 * @throws the last error if all attempts fail, or immediately if
 *   `isRetryable` returns false
 */
export async function withRetry<T>(fn: () => Promise<T>, opts: RetryOptions): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < opts.attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const isLastAttempt = i === opts.attempts - 1;
      if (!opts.isRetryable(err) || isLastAttempt) throw err;
      await new Promise((resolve) => setTimeout(resolve, opts.backoffMs * 2 ** i));
    }
  }
  throw lastErr;
}
