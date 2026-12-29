import { useCallback, useEffect, useRef, useState } from "react";
import {
  AreaChart, Area, BarChart, Bar,
  XAxis, YAxis, CartesianGrid, Tooltip, Legend
} from "recharts";
import { callApi } from "./api";
import { Chart, EmptyState, ErrorBanner, Panel, Stat } from "./components";
import { describeBreaker, formatBucket, formatCost, formatMs, formatPercent } from "./format";
import { RequestLog } from "./RequestLog";
import { DARK, LIGHT } from "./theme";

const POLL_MS = 10_000;
const REQUESTS_SHOWN = 50;
const WINDOWS = ["15m", "1h", "24h", "7d"];

export default function App() {
  const [dark, setDark]             = useState(() => window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false);
  const [statsWindow, setWindow]    = useState("1h");
  const [stats, setStats]           = useState(null);
  const [requests, setRequests]     = useState([]);
  const [live, setLive]             = useState(null);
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
  const axis = { tick: { fontSize: 13, fill: C.textDim }, stroke: C.textDim };
  const unknownCostNote = unknownCost < total ? `Unknown for ${unknownCost} of ${total}`
    : totals?.failed === total ? "No request was answered" : "No list price for these models";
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

      <RequestLog {...{ requests, apiKey, loaded, loadError, C }} />

      <div style={{ marginTop: 16, display: "flex", justifyContent: "space-between", fontSize: 13, color: C.textDim }}>
        <span>Costs are estimates at list price, not billed amounts.</span>
      </div>
    </div>
  );
}
