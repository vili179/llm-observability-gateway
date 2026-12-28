import { useCallback, useEffect, useRef, useState } from "react";
import {
  AreaChart, Area, BarChart, Bar,
  XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer
} from "recharts";

const POLL_MS = 10_000;
const REQUESTS_SHOWN = 50;
const WINDOWS = ["15m", "1h", "24h", "7d"];

// Text colors keep a contrast of at least 4.5:1 on every background they are used on (WCAG 2.2 AA).
const DARK = {
  bg: "#16181d", panel: "#1e2127", panelBorder: "#343942",
  accent: "#7ab0f0", green: "#6cc08b", red: "#f28b82", amber: "#e0b252",
  text: "#e6e8eb", textDim: "#a3abb6", inputBg: "#16181d", rowHover: "#272b33",
};

const LIGHT = {
  bg: "#f6f7f8", panel: "#ffffff", panelBorder: "#d9dde2",
  accent: "#1f5fa8", green: "#1d6b3f", red: "#b3261e", amber: "#7a5200",
  text: "#1d2126", textDim: "#58616c", inputBg: "#ffffff", rowHover: "#eef1f4",
};

/** What the reader can do about an error, by the code that the API sends with it. */
const NEXT_STEPS = {
  unauthorized: "Check the API key below the prompt, then send again.",
  all_providers_failed: "Open the failed request in the log to see the error of each provider.",
  no_provider_available: "Wait until a provider's breaker allows a trial call, then send again.",
  queue_full: "Wait a few seconds, then send again.",
};

/** Paths are same-origin: the dev server and nginx both proxy /api, so no host is baked in. */
async function callApi(path, { apiKey, ...options } = {}) {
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

// Null means "not known". Showing it as 0 would claim the request was free or instant.
const formatMs = (ms) => (ms == null ? "–" : Math.round(ms).toLocaleString());
const formatCost = (usd) => (usd == null ? "unknown" : `$${usd.toFixed(6)}`);
const formatTokens = (tokens) => (tokens == null ? "unknown" : tokens.toLocaleString());
const formatPercent = (rate) => (rate == null ? "–" : `${(rate * 100).toFixed(1)}%`);

/** A breaker leaves "open" only when a request arrives, so its time left can stay at 0 for a while. */
function describeBreaker({ state, retryInMs }) {
  if (state === "closed") return "✓ breaker closed";
  if (state === "half_open") return "◐ breaker half open · trial running";
  return `✕ breaker open · ${retryInMs > 0 ? `next try in ${Math.ceil(retryInMs / 1000)} s` : "next request is the trial"}`;
}

/** The OpenAI dialect and Gemini name the same finish reason differently. */
const TRUNCATED = new Set(["length", "MAX_TOKENS"]);

function formatBucket(bucketStart, window) {
  const date = new Date(bucketStart);
  const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return window === "7d" ? `${date.toLocaleDateString([], { month: "short", day: "numeric" })} ${time}` : time;
}

function Stat({ label, value, unit, color, sub, C }) {
  return (
    <div>
      <div style={{ fontSize: 13, color: C.textDim }}>{label}</div>
      <div style={{ display: "flex", alignItems: "baseline", gap: 5, marginTop: 4 }}>
        <span style={{ fontSize: String(value).length > 8 ? 20 : 26, fontWeight: 600, color: color ?? C.text, fontVariantNumeric: "tabular-nums" }}>{value}</span>
        {unit && <span style={{ fontSize: 13, color: C.textDim }}>{unit}</span>}
      </div>
      {sub && <div style={{ fontSize: 13, color: C.textDim, marginTop: 4 }}>{sub}</div>}
    </div>
  );
}

/** `finding` is the one sentence that the data below it supports, so a reader can stop there. */
function Panel({ title, finding, children, style = {}, C }) {
  return (
    <section style={{ background: C.panel, border: `1px solid ${C.panelBorder}`, borderRadius: 6, padding: "14px 16px", minWidth: 0, ...style }}>
      <h2 style={{ margin: 0, fontWeight: 600, fontSize: 15, color: C.text }}>{finding ?? title}</h2>
      <div style={{ fontSize: 13, color: C.textDim, margin: "2px 0 12px" }}>{finding && title}</div>
      {children}
    </section>
  );
}

/** Tells "no data" apart from "not loaded yet" and "could not load": only the first is an all-clear. */
function EmptyState({ loaded, error, children, C }) {
  return (
    <div style={{ color: C.textDim, fontSize: 13, textAlign: "center", padding: "32px 0" }}>
      {loaded ? children : error ? "Not available until the API answers." : "Loading…"}
    </div>
  );
}

/** A screen reader gets the summary, because the drawing itself has no readable content. */
function Chart({ summary, height, children }) {
  return (
    <div role="img" aria-label={summary}>
      <ResponsiveContainer width="100%" height={height}>{children}</ResponsiveContainer>
    </div>
  );
}

function ErrorBanner({ children, style = {}, C }) {
  return (
    <div role="alert" style={{
      padding: "10px 14px", marginBottom: 16, borderRadius: 4, fontSize: 13,
      background: `${C.red}18`, color: C.red, border: `1px solid ${C.red}55`,
      ...style,
    }}>
      {children}
    </div>
  );
}

export default function App() {
  const [dark, setDark]             = useState(() => window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false);
  const [statsWindow, setWindow]    = useState("1h");
  const [stats, setStats]           = useState(null);
  const [requests, setRequests]     = useState([]);
  const [live, setLive]             = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [prompt, setPrompt]         = useState("");
  const [sending, setSending]       = useState(false);
  const [liveFlash, setLiveFlash]   = useState(false);
  const [loadError, setLoadError]   = useState(null);
  const [loadedAt, setLoadedAt]     = useState(null);
  const [sendError, setSendError]   = useState(null);
  // In memory only: anything in localStorage can be read by every script on the page.
  const [keyDraft, setKeyDraft]     = useState("");
  // Applied on blur or send, so half-typed keys are not sent to the server.
  const [apiKey, setApiKey]         = useState("");
  const latestLoad = useRef(0);
  const loadNow = useRef(null);

  const C = dark ? DARK : LIGHT;

  const load = useCallback(async () => {
    latestLoad.current += 1;
    const thisLoad = latestLoad.current;
    // A slow answer for an old key or window must not overwrite a newer one.
    const isStale = () => thisLoad !== latestLoad.current;
    try {
      const [nextStats, page, nextLive] = await Promise.all([
        callApi(`/api/stats?window=${statsWindow}`),
        callApi(`/api/requests?limit=${REQUESTS_SHOWN}`, { apiKey }),
        callApi("/api/providers"),
      ]);
      if (isStale()) return;
      setStats(nextStats);
      setRequests(page.items);
      setLive(nextLive);
      setLoadedAt(new Date());
      setLoadError(null);
    } catch (e) {
      if (!isStale()) setLoadError(e.message);
    }
  }, [statsWindow, apiKey]);

  // A slow send outlives the render that started it, and with it the window and key of that render.
  useEffect(() => { loadNow.current = load; }, [load]);

  useEffect(() => {
    let timer = null;
    const syncWithVisibility = () => {
      clearInterval(timer);
      if (document.hidden) return;
      load();
      timer = setInterval(load, POLL_MS);
    };
    syncWithVisibility();
    document.addEventListener("visibilitychange", syncWithVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", syncWithVisibility);
    };
  }, [load]);

  const handleSend = async () => {
    if (!prompt.trim() || sending) return;
    setSending(true);
    setSendError(null);
    setApiKey(keyDraft);
    try {
      await callApi("/api/generate", { method: "POST", body: JSON.stringify({ prompt }), apiKey: keyDraft });
      setPrompt("");
      setLiveFlash(true);
      setTimeout(() => setLiveFlash(false), 1500);
    } catch (e) {
      setSendError(e.message);
    } finally {
      setSending(false);
      // Also after a failure, because failed requests are recorded too.
      loadNow.current();
    }
  };

  const totals      = stats?.totals;
  const providers   = stats?.providers ?? [];
  const loaded      = loadedAt !== null;
  const total       = totals?.requests ?? 0;
  const totalTokens = (totals?.inputTokens ?? 0) + (totals?.outputTokens ?? 0);
  const tokenSum    = totalTokens > 1000 ? `${(totalTokens / 1000).toFixed(1)}K` : totalTokens;
  const unknownCost = totals?.requestsWithUnknownCost ?? 0;
  const unknownTokens = totals?.requestsWithUnknownTokens ?? 0;
  // The server adds up known values only, so with some unknown each sum is a minimum.
  const tokenTotal  = total > 0 && unknownTokens === total
    ? "unknown"
    : `${unknownTokens > 0 ? "≥ " : ""}${tokenSum}`;
  const totalCost   = total > 0 && unknownCost === total
    ? "unknown"
    : `${unknownCost > 0 ? "≥ " : ""}${formatCost(totals?.costUsd ?? 0)}`;
  const timeSeries  = (stats?.timeline ?? []).map(b => ({
    time: formatBucket(b.bucketStart, statsWindow),
    latency: Math.round(b.avgLatencyMs), answered: b.requests - b.failed, failed: b.failed, requests: b.requests,
    // A gap in the chart: when no count is known, the sum of 0 is not a measurement.
    tokens: b.requestsWithUnknownTokens === b.requests ? null : b.totalTokens,
    unknownTokens: b.requestsWithUnknownTokens,
  }));
  const slowest     = Math.max(1, ...providers.map(p => p.avgLatencyMs ?? 0));
  // Providers that served requests earlier but are no longer configured still explain the numbers.
  const providerRows = [
    ...(live?.providers ?? []).map((p, i) => ({ ...p, order: i + 1, stats: providers.find(({ provider }) => provider === p.name) })),
    ...providers.filter(p => !live?.providers.some(({ name }) => name === p.provider)).map(p => ({ name: p.provider, stats: p })),
  ];
  const mostErrors  = [...providers].sort((a, b) => b.errors - a.errors)[0];
  const providerFinding = !(mostErrors?.errors > 0) ? undefined
    : `${mostErrors.provider} had the most failed attempts: ${mostErrors.errors} of ${mostErrors.attempts}`;
  const selected    = requests.find(r => r.id === selectedId);
  const axis = { tick: { fontSize: 13, fill: C.textDim }, stroke: C.textDim };
  const unknownCostNote = unknownCost < total ? `Unknown for ${unknownCost} of ${total}`
    : totals?.failed === total ? "No request was answered" : "No list price for these models";
  // The server leaves prompts out unless the key is valid, so this also covers a wrong key.
  const contentHidden = requests.length > 0 && !("prompt" in requests[0]);

  const TT = ({ active, payload, label, note }) => {
    if (!active || !payload?.length) return null;
    return (
      <div style={{ background: C.panel, border: `1px solid ${C.panelBorder}`, borderRadius: 4, padding: "10px 14px", fontSize: 13 }}>
        <div style={{ color: C.textDim, marginBottom: 6 }}>{label}</div>
        {payload.map((p, i) => (
          <div key={i} style={{ color: C.text }}>
            {p.name}: <strong>{typeof p.value === "number" ? p.value.toLocaleString() : p.value ?? "unknown"}</strong>
          </div>
        ))}
        {note && <div style={{ color: C.textDim, marginTop: 6 }}>{note(payload[0].payload)}</div>}
      </div>
    );
  };

  return (
    <div style={{
      minHeight: "100vh", background: C.bg, color: C.text,
      fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif", fontSize: 14, lineHeight: 1.45,
      padding: "24px",
    }}>
      <style>{`
        * { box-sizing: border-box; }
        ::-webkit-scrollbar { width: 4px; }
        ::-webkit-scrollbar-thumb { border-radius: 4px; background: ${C.panelBorder}; }
        .req-row:hover { background: ${C.rowHover} !important; cursor: pointer; }
        .send-btn:disabled { opacity: 0.4; cursor: not-allowed; }
        :focus-visible { outline: 2px solid ${C.accent}; outline-offset: 2px; }
        ::placeholder { color: ${C.textDim}; opacity: 1; }
      `}</style>

      {/* Header */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 14, justifyContent: "space-between", alignItems: "center", marginBottom: 28 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 22, fontWeight: 600 }}>LLM Observability Gateway</h1>
          <div style={{ fontSize: 13, color: C.textDim, marginTop: 3 }}>
            See which LLM provider is failing, how slow each one is and what the calls cost.
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
          <div role="status" style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
            <span style={{ color: loadError ? C.red : C.textDim }}>
              {loadError ? "Not updating" : liveFlash ? "Request recorded" : loaded ? `Updates every ${POLL_MS / 1000} s` : "Loading…"}
            </span>
          </div>
          <select
            aria-label="Time window"
            value={statsWindow}
            onChange={e => setWindow(e.target.value)}
            style={{ background: C.inputBg, color: C.text, border: `1px solid ${C.panelBorder}`, borderRadius: 4, padding: "7px 10px", font: "inherit" }}
          >
            {WINDOWS.map(w => <option key={w} value={w}>Last {w}</option>)}
          </select>
          <button
            onClick={() => setDark(d => !d)}
            aria-label={dark ? "Switch to light theme" : "Switch to dark theme"}
            style={{ background: C.inputBg, color: C.text, border: `1px solid ${C.panelBorder}`, borderRadius: 4, padding: "6px 10px", font: "inherit", cursor: "pointer" }}
          >
            {dark ? "Light" : "Dark"}
          </button>
        </div>
      </div>

      {loadError && (
        <ErrorBanner C={C}>
          Could not load the dashboard. {loadError}{" "}
          {loaded && `The numbers below are from ${loadedAt.toLocaleTimeString()}. `}Trying again every {POLL_MS / 1000} seconds.
        </ErrorBanner>
      )}

      {/* Failures first, because they are the reason to open this page. */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 20, marginBottom: 24 }}>
        <Stat C={C} label="Failed" value={formatPercent(totals?.errorRate)} color={!loaded ? C.textDim : totals.failed > 0 ? C.red : C.green} sub={loaded ? `${totals.failed} of ${total} requests` : "–"} />
        <Stat C={C} label="Average latency" value={formatMs(totals?.avgLatencyMs)} unit="ms" sub={`95th percentile: ${formatMs(totals?.p95LatencyMs)} ms`} />
        <Stat C={C} label="Tokens" value={loaded ? tokenTotal : "–"} sub={unknownTokens > 0 ? `Unknown for ${unknownTokens} of ${total}` : "Input plus output"} />
        <Stat C={C} label="Estimated cost" value={loaded ? totalCost : "–"} color={totalCost === "unknown" ? C.textDim : undefined} sub={unknownCost > 0 ? unknownCostNote : "USD at list price"} />
        <Stat C={C} label="Failovers" value={totals?.failovers ?? "–"} sub="Needed a second attempt" />
      </div>

      <Panel title="Providers, in failover order. An open breaker skips a provider that keeps failing." finding={providerFinding} C={C} style={{ marginBottom: 16 }}>
        {providerRows.length === 0 ? <EmptyState {...{ loaded, C }} error={loadError}>No provider is configured.</EmptyState> : (
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
              <thead>
                <tr style={{ color: C.textDim, borderBottom: `1px solid ${C.panelBorder}` }}>
                  {["Provider", "Circuit breaker", "Failed attempts", "Skipped", "Average latency"].map(h => (
                    <th key={h} style={{ padding: "6px 12px 6px 0", textAlign: "left", fontWeight: 400 }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {providerRows.map(({ order, name, model, breaker, stats: p }) => (
                  <tr key={name} data-testid="provider-status" style={{ borderBottom: `1px solid ${C.panelBorder}` }}>
                    <td style={{ padding: "8px 12px 8px 0" }}>{order && `${order}. `}{name}{model && <div style={{ color: C.textDim, whiteSpace: "nowrap" }}>{model}</div>}</td>
                    <td style={{ padding: "8px 12px 8px 0", color: breaker ? { closed: C.green, open: C.red, half_open: C.amber }[breaker.state] : C.textDim }}>
                      {breaker ? describeBreaker(breaker) : "not in use now"}
                    </td>
                    <td style={{ padding: "8px 12px 8px 0" }}>{p ? `${p.errors} of ${p.attempts}` : "–"}</td>
                    <td style={{ padding: "8px 12px 8px 0" }}>{p ? p.skipped : "–"}</td>
                    <td style={{ padding: "8px 0", minWidth: 160 }}>
                      {formatMs(p?.avgLatencyMs)} ms
                      <div style={{ height: 4, marginTop: 4, width: `${((p?.avgLatencyMs ?? 0) / slowest) * 100}%`, background: C.accent }} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {live && (
          <div style={{ fontSize: 13, color: C.textDim, marginTop: 12 }}>
            {/* Each instance has its own queue, and the API answers for the one that got the request. */}
            {live.coordination === "off" ? "Queue" : "Queue of one instance"}: <span style={{ color: live.queue.rejected > 0 ? C.red : C.text }}>{live.queue.active} running · {live.queue.queued} waiting · {live.queue.rejected} rejected since start</span>
          </div>
        )}
        {live?.coordination === "degraded" && (
          <div style={{ fontSize: 13, color: C.amber, marginTop: 6 }}>
            Redis is unavailable. Breaker states and rate limits apply to each instance separately.
          </div>
        )}
      </Panel>

      {/* Charts */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(360px, 100%), 1fr))", gap: 16, marginBottom: 16 }}>
        <Panel title="Average latency per request, in ms" finding={total > 0 && totals.p95LatencyMs != null ? `95% of requests finished within ${formatMs(totals.p95LatencyMs)} ms` : undefined} C={C}>
          {total === 0 ? <EmptyState {...{ loaded, C }} error={loadError}>No requests in the last {statsWindow}.</EmptyState> : (
            <Chart height={200} summary={`Average latency over the last ${statsWindow}: ${formatMs(totals.avgLatencyMs)} ms, 95th percentile ${formatMs(totals.p95LatencyMs)} ms.`}>
              <AreaChart data={timeSeries} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid stroke={C.panelBorder} strokeDasharray="3 3" />
                <XAxis dataKey="time" {...axis} interval="preserveStartEnd" />
                <YAxis {...axis} />
                <Tooltip content={<TT />} />
                <Area type="linear" dataKey="latency" name="Average latency (ms)" stroke={C.accent} fill={C.accent} fillOpacity={0.12} strokeWidth={2} dot={{ r: 2 }} />
              </AreaChart>
            </Chart>
          )}
        </Panel>

        <Panel title="Number of requests, answered and failed" finding={total > 0 ? (totals.failed > 0 ? `${totals.failed} of ${total} requests failed` : `All ${total} requests were answered`) : undefined} C={C}>
          {total === 0 ? <EmptyState {...{ loaded, C }} error={loadError}>No requests in the last {statsWindow}.</EmptyState> : (
            <Chart height={200} summary={`${total} requests over the last ${statsWindow}, ${totals.failed} of them failed.`}>
              <BarChart data={timeSeries} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <defs>
                  {/* Stripes, so that failures stand out without color. */}
                  <pattern id="failed" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                    <rect width="6" height="6" fill={C.red} /><rect width="2" height="6" fill={C.panel} />
                  </pattern>
                </defs>
                <CartesianGrid stroke={C.panelBorder} strokeDasharray="3 3" />
                <XAxis dataKey="time" {...axis} interval="preserveStartEnd" />
                <YAxis allowDecimals={false} {...axis} />
                <Tooltip cursor={{ fill: C.rowHover }} content={<TT />} />
                <Legend wrapperStyle={{ fontSize: 13 }} formatter={name => <span style={{ color: C.text }}>{name}</span>} />
                <Bar stackId="r" dataKey="answered" name="Answered" fill={C.accent} />
                <Bar stackId="r" dataKey="failed" name="Failed" fill="url(#failed)" />
              </BarChart>
            </Chart>
          )}
        </Panel>

        <Panel title="Tokens, input plus output" finding={total > 0 && tokenTotal !== "unknown" ? `${tokenTotal} tokens used` : undefined} C={C}>
          {total === 0 ? <EmptyState {...{ loaded, C }} error={loadError}>No requests in the last {statsWindow}.</EmptyState> : (
            <Chart height={200} summary={`Tokens over the last ${statsWindow}: ${tokenTotal}.`}>
              <AreaChart data={timeSeries} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid stroke={C.panelBorder} strokeDasharray="3 3" />
                <XAxis dataKey="time" {...axis} interval="preserveStartEnd" />
                <YAxis {...axis} />
                <Tooltip
                  filterNull={false}
                  content={<TT note={b => b.unknownTokens > 0 && `Unknown for ${b.unknownTokens} of ${b.requests} requests`} />}
                />
                <Area type="linear" dataKey="tokens" name="Tokens" stroke={C.accent} fill={C.accent} fillOpacity={0.12} strokeWidth={2} dot={{ r: 2 }} />
              </AreaChart>
            </Chart>
          )}
          {unknownTokens > 0 && (
            <div style={{ fontSize: 13, color: C.textDim, marginTop: 8 }}>
              Known tokens only. {unknownTokens} of {total} requests are missing here.
            </div>
          )}
        </Panel>
      </div>

      {/* Send Prompt */}
      <Panel title="Send a test prompt" C={C} style={{ marginBottom: 16 }}>
        <div style={{ display: "flex", gap: 12, alignItems: "flex-end" }}>
          <textarea
            aria-label="Prompt"
            value={prompt}
            onChange={e => setPrompt(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); handleSend(); } }}
            placeholder="Type a prompt"
            disabled={sending}
            rows={2}
            style={{
              flex: 1, background: C.inputBg,
              border: `1px solid ${C.panelBorder}`,
              borderRadius: 4, padding: "12px 16px", color: C.text,
             font: "inherit", resize: "none",
            }}
          />
          <button
            className="send-btn"
            onClick={handleSend}
            disabled={sending || !prompt.trim()}
            style={{
              background: C.accent,
              border: "none", borderRadius: 4, padding: "12px 28px",
              color: dark ? "#000" : "#fff", font: "inherit", fontWeight: 600,
              fontSize: 13, cursor: "pointer",
            }}
          >
            {sending ? "Sending…" : "Send"}
          </button>
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10, marginTop: 10 }}>
          <input
            type="password"
            aria-label="API key"
            autoComplete="off"
            value={keyDraft}
            onChange={e => setKeyDraft(e.target.value)}
            onBlur={() => setApiKey(keyDraft)}
            placeholder="API key"
            style={{ width: 280, background: C.inputBg, border: `1px solid ${C.panelBorder}`, borderRadius: 4, padding: "8px 12px", color: C.text, font: "inherit" }}
          />
          <span style={{ fontSize: 13, color: C.textDim }}>Needed to send prompts and to read them. Kept in memory until you reload.</span>
        </div>
        {sendError && <ErrorBanner C={C} style={{ margin: "12px 0 0" }}>{sendError}</ErrorBanner>}
        <div style={{ fontSize: 13, color: C.textDim, marginTop: 8 }}>
          Enter sends, Shift+Enter starts a new line.
        </div>
      </Panel>

      {/* Request Log */}
      <Panel title="Latest requests, select one for details" C={C}>
        {contentHidden && (
          <div style={{ fontSize: 13, color: C.amber, marginBottom: 10 }}>
            Prompts and responses are hidden. {apiKey ? "This API key was not accepted." : "Enter the API key above to see them."}
          </div>
        )}
        <div style={{ maxHeight: 300, overflowY: "auto" }}>
          {requests.length === 0 ? (
            <EmptyState {...{ loaded, C }} error={loadError}>No requests yet. Send a test prompt above.</EmptyState>
          ) : (
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
              <thead>
                <tr style={{ color: C.textDim, borderBottom: `1px solid ${C.panelBorder}` }}>
                  {["Time", "Provider", "Status", "Latency", "Tokens", "Cost", "Prompt"].map(h => (
                    <th key={h} style={{ padding: "8px 12px", textAlign: "left", fontWeight: 400, position: "sticky", top: 0, background: C.panel }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {requests.map(r => {
                  const failed = r.status === "failed";
                  const statusColor = failed ? C.red : C.green;
                  return (
                    <tr
                      key={r.id}
                      className="req-row"
                      onClick={() => setSelectedId(selectedId === r.id ? null : r.id)}
                      style={{
                        borderBottom: `1px solid ${C.panelBorder}44`,
                        background: selectedId === r.id ? C.rowHover : "transparent",
                      }}
                    >
                      <td style={{ padding: "9px 12px", whiteSpace: "nowrap" }}>
                        {/* The row takes clicks from anywhere. This button gives the keyboard the same action. */}
                        <button
                          aria-expanded={selectedId === r.id}
                          aria-label={`Details of the request at ${new Date(r.createdAt).toLocaleTimeString()}`}
                          style={{ background: "none", border: "none", padding: 0, color: C.accent, font: "inherit", cursor: "pointer", textDecoration: "underline" }}
                        >
                          {new Date(r.createdAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" })}
                        </button>
                      </td>
                      <td style={{ padding: "9px 12px" }}>
                        {r.finalProvider ?? "none answered"}
                      </td>
                      <td style={{ padding: "9px 12px", whiteSpace: "nowrap" }}>
                        <span style={{ padding: "2px 8px", borderRadius: 4, fontSize: 13, background: `${statusColor}14`, color: statusColor, border: `1px solid ${statusColor}44` }}>
                          <span aria-hidden="true">{failed ? "✕ " : "✓ "}</span><span>{r.status}</span>
                        </span>
                      </td>
                      <td style={{ padding: "9px 12px", color: r.latencyMs > 2000 ? C.amber : C.text }}>{formatMs(r.latencyMs)} ms</td>
                      <td style={{ padding: "9px 12px", color: C.text }}>{formatTokens(r.totalTokens)}</td>
                      <td style={{ padding: "9px 12px", color: C.text }}>{formatCost(r.costUsd)}</td>
                      <td style={{ padding: "9px 12px", color: C.textDim, maxWidth: 220, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.prompt ?? "hidden"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {selected && (
          <div style={{ marginTop: 16, padding: 16, background: C.inputBg, border: `1px solid ${C.accent}30`, borderRadius: 4 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
              <span style={{ fontSize: 13, color: C.accent }}>Request details</span>
              <button aria-label="Close details" onClick={() => setSelectedId(null)} style={{ background: "none", border: "none", color: C.textDim, cursor: "pointer", fontSize: 16 }}>✕</button>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12, marginBottom: 14 }}>
              {[
                ["Provider", selected.finalProvider ?? "none answered"], ["Model", selected.finalModel ?? "–"],
                ["Status", selected.status], ["Time", new Date(selected.createdAt).toLocaleString()],
                ["Latency", `${formatMs(selected.latencyMs)} ms`], ["Queue wait", `${formatMs(selected.queueWaitMs)} ms`],
                ["Tokens", formatTokens(selected.totalTokens)], ["Estimated cost", formatCost(selected.costUsd)],
              ].map(([k, v]) => (
                <div key={k}>
                  <div style={{ fontSize: 13, color: C.textDim, marginBottom: 3 }}>{k}</div>
                  <div style={{ fontSize: 13, color: C.text }}>{v}</div>
                </div>
              ))}
            </div>
            <div style={{ fontSize: 13, color: C.textDim, marginBottom: 4 }}>Attempts</div>
            <ol style={{ fontSize: 13, margin: "0 0 12px", paddingLeft: 20 }}>
              {selected.attempts.map((a, i) => (
                <li key={i} style={{ color: a.status === "success" ? C.green : a.status === "skipped" ? C.amber : C.red, marginBottom: 2 }}>
                  {a.provider} · {a.status}{a.errorType && ` · ${a.errorType}`}{a.httpStatus && ` · HTTP ${a.httpStatus}`} · {formatMs(a.latencyMs)} ms{TRUNCATED.has(a.finishReason) && " · answer cut off at the token limit"}
                </li>
              ))}
            </ol>
            <div style={{ fontSize: 13, color: C.textDim, marginBottom: 4 }}>Prompt</div>
            <div style={{ fontSize: 13, color: C.accent, padding: "10px 14px", background: C.bg, borderRadius: 6, marginBottom: 12, whiteSpace: "pre-wrap" }}>{selected.prompt ?? "hidden"}</div>
            {selected.response && (
              <>
                <div style={{ fontSize: 13, color: C.textDim, marginBottom: 4 }}>Response</div>
                <div style={{ fontSize: 13, color: C.text, padding: "10px 14px", background: C.bg, borderRadius: 6, maxHeight: 200, overflowY: "auto", whiteSpace: "pre-wrap", border: `1px solid ${C.panelBorder}` }}>{selected.response}</div>
              </>
            )}
          </div>
        )}
      </Panel>

      <div style={{ marginTop: 16, display: "flex", justifyContent: "space-between", fontSize: 13, color: C.textDim }}>
        <span>Costs are estimates at list price, not billed amounts.</span>
      </div>
    </div>
  );
}
