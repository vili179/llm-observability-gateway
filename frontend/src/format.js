// Null means "not known". Showing it as 0 would claim the request was free or instant.
export const formatMs = (ms) => (ms == null ? "–" : Math.round(ms).toLocaleString());
export const formatCost = (usd) => (usd == null ? "unknown" : `$${usd.toFixed(6)}`);
export const formatTokens = (tokens) => (tokens == null ? "unknown" : tokens.toLocaleString());
export const formatPercent = (rate) => (rate == null ? "–" : `${(rate * 100).toFixed(1)}%`);

/** A breaker leaves "open" only when a request arrives, so its time left can stay at 0 for a while. */
export function describeBreaker({ state, retryInMs }) {
  if (state === "closed") return "✓ breaker closed";
  if (state === "half_open") return "◐ breaker half open · trial running";
  return `✕ breaker open · ${retryInMs > 0 ? `next try in ${Math.ceil(retryInMs / 1000)} s` : "next request is the trial"}`;
}

/** The OpenAI dialect and Gemini name the same finish reason differently. */
export const TRUNCATED = new Set(["length", "MAX_TOKENS"]);

export function formatBucket(bucketStart, window) {
  const date = new Date(bucketStart);
  const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return window === "7d" ? `${date.toLocaleDateString([], { month: "short", day: "numeric" })} ${time}` : time;
}
