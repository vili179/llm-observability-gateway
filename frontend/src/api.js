/** What the reader can do about an error, by the code that the API sends with it. */
const NEXT_STEPS = {
  unauthorized: "Check the API key below the prompt, then send again.",
  all_providers_failed: "Open the failed request in the log to see the error of each provider.",
  no_provider_available: "Wait until a provider's breaker allows a trial call, then send again.",
  queue_full: "Wait a few seconds, then send again.",
};

/** Paths are same-origin: the dev server and nginx both proxy /api, so no host is baked in. */
export async function callApi(path, { apiKey, ...options } = {}) {
  const headers = {
    ...(options.body && { "Content-Type": "application/json" }),
    ...(apiKey && { "x-api-key": apiKey }),
  };
  const res = await fetch(path, { ...options, headers });
  // A proxy in front of a stopped backend answers with text, not JSON.
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const reason = `HTTP ${res.status}: ${body?.error?.message ?? "the API is unreachable"}.`;
    const nextStep = NEXT_STEPS[body?.error?.code];
    throw new Error(nextStep ? `${reason} ${nextStep}` : reason);
  }
  return body;
}
