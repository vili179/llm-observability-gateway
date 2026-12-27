// Shared domain types. No runtime code lives here, so every other file imports it with `import type`.

/** Why a provider attempt did not produce an answer. */
export type ErrorType =
  | 'timeout' // we aborted the call, or the provider answered 408/504
  | 'rate_limited' // HTTP 429
  | 'auth' // HTTP 401/403: bad or missing key
  | 'not_found' // HTTP 404: usually a retired model id
  | 'bad_request' // other 4xx: the request itself was rejected
  | 'server_error' // HTTP 5xx
  | 'network' // DNS, TLS, connection reset
  | 'invalid_response' // HTTP 200 but no usable text
  | 'breaker_open'; // we never called the provider

export type AttemptStatus = 'success' | 'error' | 'skipped';
export type RequestStatus = 'success' | 'failed';
export type Source = 'api' | 'benchmark' | 'loadtest' | 'demo';

export interface TokenUsage {
  inputTokens: number;
  /** Includes hidden reasoning ("thinking") tokens, because providers bill them as output. */
  outputTokens: number;
}

/** What an adapter returns on success. */
export interface ProviderResult {
  text: string;
  model: string;
  usage: TokenUsage | null;
  /** Why the model stopped, in the provider's own words: "length" and "MAX_TOKENS" mean truncated. */
  finishReason: string | null;
}

export interface GenerateOptions {
  signal: AbortSignal;
  maxOutputTokens: number;
}

/** The only thing the service knows about a provider. Each adapter implements this. */
export interface Provider {
  readonly name: string;
  readonly model: string;
  generate(prompt: string, options: GenerateOptions): Promise<ProviderResult>;
}

/** One row per provider attempt. This is the grain the warehouse uses later. */
export interface Attempt {
  provider: string;
  model: string;
  status: AttemptStatus;
  errorType: ErrorType | null;
  httpStatus: number | null;
  errorMessage: string | null;
  startedAt: Date;
  latencyMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
  /** See ProviderResult. Null without an answer, and missing from records older than this field. */
  finishReason: string | null;
}

/** One document per request, successful or not. */
export interface RequestRecord {
  requestId: string;
  createdAt: Date;
  source: Source;
  status: RequestStatus;
  prompt: string;
  response: string | null;
  finalProvider: string | null;
  finalModel: string | null;
  /** Time spent waiting in the queue before the first attempt started. */
  queueWaitMs: number;
  /** Time from the first attempt starting to the last attempt ending. */
  latencyMs: number;
  attemptCount: number;
  attempts: Attempt[];
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  costUsd: number | null;
  /** Benchmark bookkeeping. Null for ordinary API traffic. */
  runId: string | null;
  promptId: string | null;
  requestedProviders: string[] | null;
}

export interface ProviderStats {
  provider: string;
  /** Attempts that actually reached the provider (skipped attempts are not counted). */
  attempts: number;
  errors: number;
  skipped: number;
  errorRate: number | null;
  avgLatencyMs: number | null;
  p95LatencyMs: number | null;
}

export interface TimelinePoint {
  bucketStart: Date;
  requests: number;
  failed: number;
  avgLatencyMs: number | null;
  /** Sum of the known counts only, so a lower bound when requestsWithUnknownTokens > 0. */
  totalTokens: number;
  requestsWithUnknownTokens: number;
}

export interface Stats {
  since: Date;
  totals: {
    requests: number;
    failed: number;
    errorRate: number | null;
    /** Requests that needed more than one attempt. */
    failovers: number;
    avgLatencyMs: number | null;
    p95LatencyMs: number | null;
    /** Sums of the known counts only, so lower bounds when requestsWithUnknownTokens > 0. */
    inputTokens: number;
    outputTokens: number;
    /** Requests without a complete token count, which includes every failed request. */
    requestsWithUnknownTokens: number;
    /** Sum of the known costs only, so a lower bound when requestsWithUnknownCost > 0. */
    costUsd: number;
    requestsWithUnknownCost: number;
  };
  providers: ProviderStats[];
  timeline: TimelinePoint[];
}
