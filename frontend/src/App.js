import { useCallback, useEffect, useRef, useState } from "react";
import {
  AreaChart, Area, BarChart, Bar, LineChart, Line,
  XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell
} from "recharts";

const POLL_MS = 10_000;
const REQUESTS_SHOWN = 50;
const WINDOWS = ["15m", "1h", "24h", "7d"];

const PROVIDER_COLORS = { groq: "#f59e0b", gemini: "#00b8d4", openrouter: "#8b5cf6" };

const DARK = {
  bg: "#050810", panel: "#080d1a", panelBorder: "#0e1a2e",
  cyan: "#00f5ff", violet: "#8b5cf6", violet2: "#a78bfa",
  green: "#10b981", red: "#f43f5e", amber: "#f59e0b",
  text: "#c9d6f0", textDim: "#4e637a", gridLine: "#0e1a2e",
  inputBg: "#06101e", rowHover: "#0d1627",
};

const LIGHT = {
  bg: "#eef2fa", panel: "#ffffff", panelBorder: "#d4ddef",
  cyan: "#0077aa", violet: "#6d28d9", violet2: "#7c3aed",
  green: "#059669", red: "#dc2626", amber: "#b45309",
  text: "#1e2d45", textDim: "#7a90aa", gridLine: "#e5eaf3",
  inputBg: "#f5f8ff", rowHover: "#f0f5ff",
};

const providerColor = (provider) => PROVIDER_COLORS[provider] || "#10b981";

/** Paths are same-origin: the dev server and nginx both proxy /api, so no host is baked in. */
async function callApi(path, { apiKey, ...options } = {}) {
  const headers = {
    ...(options.body && { "Content-Type": "application/json" }),
    ...(apiKey && { "x-api-key": apiKey }),
  };
  const res = await fetch(path, { ...options, headers });
  // A proxy in front of a stopped backend answers with text, not JSON.
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${body?.error?.message ?? "the API is unreachable"}`);
  return body;
}

// Null means "not known". Showing it as 0 would claim the request was free or instant.
const formatMs = (ms) => (ms == null ? "–" : Math.round(ms).toLocaleString());
const formatCost = (usd) => (usd == null ? "unknown" : `$${usd.toFixed(6)}`);
const formatTokens = (tokens) => (tokens == null ? "unknown" : tokens.toLocaleString());
const formatPercent = (rate) => (rate == null ? "–" : `${(rate * 100).toFixed(1)}%`);

/** A breaker leaves "open" only when a request arrives, so its time left can stay at 0 for a while. */
function describeBreaker({ state, retryInMs }) {
  if (state === "closed") return "breaker closed";
  if (state === "half_open") return "breaker half open · trial running";
  return `breaker open · ${retryInMs > 0 ? `next try in ${Math.ceil(retryInMs / 1000)} s` : "next request is the trial"}`;
}

/** The OpenAI dialect and Gemini name the same finish reason differently. */
const TRUNCATED = new Set(["length", "MAX_TOKENS"]);

function formatBucket(bucketStart, window) {
  const date = new Date(bucketStart);
  const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return window === "7d" ? `${date.toLocaleDateString([], { month: "short", day: "numeric" })} ${time}` : time;
}

function ThemeToggle({ dark, onToggle }) {
  return (
    <button
      onClick={onToggle}
      style={{
        background: dark ? "#0e1a2e" : "#dde6f5",
        border: `1px solid ${dark ? "#1a2e4a" : "#c0d0ea"}`,
        borderRadius: 24, padding: "7px 16px",
        cursor: "pointer", display: "flex", alignItems: "center", gap: 8,
        color: dark ? "#c9d6f0" : "#1e2d45",
        fontFamily: "monospace", fontSize: 12,
        transition: "all 0.3s ease",
        boxShadow: dark ? "0 0 12px #00f5ff18" : "0 2px 8px #0002",
      }}
    >
      <span style={{ fontSize: 16 }}>{dark ? "🌙" : "☀️"}</span>
      <span style={{ letterSpacing: "0.08em" }}>{dark ? "DARK" : "LIGHT"}</span>
    </button>
  );
}

function GlowDot({ color }) {
  return (
    <span style={{
      display: "inline-block", width: 8, height: 8, borderRadius: "50%",
      background: color, boxShadow: `0 0 6px ${color}`, marginRight: 6,
      animation: "pulse 2s ease-in-out infinite",
    }} />
  );
}

function StatCard({ label, value, unit, color, sub, C }) {
  return (
    <div style={{
      background: C.panel, border: `1px solid ${C.panelBorder}`,
      borderRadius: 12, padding: "20px 24px",
      borderTop: `2px solid ${color}`,
      boxShadow: `0 0 24px ${color}14`,
      transition: "background 0.3s, border-color 0.3s",
    }}>
      <div style={{ fontSize: 11, letterSpacing: "0.15em", textTransform: "uppercase", color: C.textDim, fontFamily: "monospace" }}>{label}</div>
      <div style={{ display: "flex", alignItems: "baseline", gap: 6, marginTop: 6 }}>
        <span style={{ fontSize: String(value).length > 8 ? 20 : 30, fontWeight: 700, color, fontFamily: "'Space Mono', monospace", lineHeight: 1 }}>{value}</span>
        {unit && <span style={{ fontSize: 13, color: C.textDim }}>{unit}</span>}
      </div>
      {sub && <div style={{ fontSize: 12, color: C.textDim, marginTop: 4 }}>{sub}</div>}
    </div>
  );
}

function Panel({ title, children, style = {}, accent, C }) {
  return (
    <div style={{
      background: C.panel, border: `1px solid ${C.panelBorder}`,
      borderRadius: 12, overflow: "hidden",
      transition: "background 0.3s, border-color 0.3s",
      ...style,
    }}>
      {title && (
        <div style={{ padding: "14px 20px", borderBottom: `1px solid ${C.panelBorder}`, display: "flex", alignItems: "center", gap: 10 }}>
          <span style={{ display: "inline-block", width: 3, height: 14, borderRadius: 2, background: accent, boxShadow: `0 0 8px ${accent}` }} />
          <span style={{ fontSize: 12, letterSpacing: "0.12em", textTransform: "uppercase", color: C.textDim, fontFamily: "monospace" }}>{title}</span>
        </div>
      )}
      <div style={{ padding: "16px 20px" }}>{children}</div>
    </div>
  );
}

function ErrorBanner({ children, style = {}, C }) {
  return (
    <div role="alert" style={{
      padding: "10px 14px", marginBottom: 16, borderRadius: 8, fontSize: 12,
      background: `${C.red}18`, color: C.red, border: `1px solid ${C.red}55`,
      ...style,
    }}>
      {children}
    </div>
  );
}

export default function App() {
  const [dark, setDark]             = useState(true);
  const [statsWindow, setWindow]    = useState("1h");
  const [stats, setStats]           = useState(null);
  const [requests, setRequests]     = useState([]);
  const [live, setLive]             = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [prompt, setPrompt]         = useState("");
  const [sending, setSending]       = useState(false);
  const [liveFlash, setLiveFlash]   = useState(false);
  const [loadError, setLoadError]   = useState(null);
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
    latency: Math.round(b.avgLatencyMs), requests: b.requests, failed: b.failed,
    // A gap in the chart: when no count is known, the sum of 0 is not a measurement.
    tokens: b.requestsWithUnknownTokens === b.requests ? null : b.totalTokens,
    unknownTokens: b.requestsWithUnknownTokens,
  }));
  const slowest     = Math.max(1, ...providers.map(p => p.avgLatencyMs ?? 0));
  const selected    = requests.find(r => r.id === selectedId);
  // The server leaves prompts out unless the key is valid, so this also covers a wrong key.
  const contentHidden = requests.length > 0 && !("prompt" in requests[0]);

  const TT = ({ active, payload, label, note }) => {
    if (!active || !payload?.length) return null;
    return (
      <div style={{ background: C.panel, border: `1px solid ${C.panelBorder}`, borderRadius: 8, padding: "10px 14px", fontSize: 12, fontFamily: "monospace", boxShadow: "0 4px 20px #0004" }}>
        <div style={{ color: C.textDim, marginBottom: 6 }}>{label}</div>
        {payload.map((p, i) => (
          <div key={i} style={{ color: p.color || C.cyan }}>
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
      fontFamily: "'Space Mono', 'Courier New', monospace",
      padding: "24px", transition: "background 0.3s, color 0.3s",
    }}>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Space+Mono:wght@400;700&family=Syne:wght@700;800&display=swap');
        * { box-sizing: border-box; }
        ::-webkit-scrollbar { width: 4px; }
        ::-webkit-scrollbar-thumb { border-radius: 4px; background: ${C.panelBorder}; }
        @keyframes pulse { 0%,100%{opacity:1} 50%{opacity:0.4} }
        @keyframes slideIn { from{opacity:0;transform:translateY(-6px)} to{opacity:1;transform:translateY(0)} }
        .req-row:hover { background: ${C.rowHover} !important; cursor: pointer; }
        .req-row { transition: background 0.15s; }
        .send-btn:hover:not(:disabled) { opacity: 0.85; transform: translateY(-1px); }
        .send-btn { transition: all 0.2s; }
        .send-btn:disabled { opacity: 0.4; cursor: not-allowed; }
        textarea:focus { outline: none; }
      `}</style>

      {/* Header */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 28 }}>
        <div>
          <h1 key={dark ? "dark" : "light"} style={{
            margin: 0, fontSize: 26, fontWeight: 800, fontFamily: "'Syne', sans-serif",
            background: dark
              ? `linear-gradient(90deg, #00f5ff, #a78bfa)`
              : `linear-gradient(90deg, #0055aa, #6d28d9)`,
            WebkitBackgroundClip: "text",
            WebkitTextFillColor: "transparent",
            backgroundClip: "text",
            display: "inline-block",
            letterSpacing: "-0.02em",
          }}>LLM OBSERVATORY</h1>
          <div style={{ fontSize: 11, color: C.textDim, letterSpacing: "0.2em", marginTop: 3 }}>
            MULTI-PROVIDER · LLM OBSERVABILITY PLATFORM
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 11 }}>
            <GlowDot color={loadError ? C.red : liveFlash ? C.amber : C.green} />
            <span style={{ color: loadError ? C.red : liveFlash ? C.amber : C.green }}>
              {loadError ? "DISCONNECTED" : liveFlash ? "NEW REQUEST" : `AUTO REFRESH ${POLL_MS / 1000}s`}
            </span>
          </div>
          <select
            aria-label="Time window"
            value={statsWindow}
            onChange={e => setWindow(e.target.value)}
            style={{ background: C.inputBg, color: C.text, border: `1px solid ${C.panelBorder}`, borderRadius: 8, padding: "7px 10px", fontFamily: "monospace", fontSize: 12 }}
          >
            {WINDOWS.map(w => <option key={w} value={w}>Last {w}</option>)}
          </select>
          <ThemeToggle dark={dark} onToggle={() => setDark(d => !d)} />
        </div>
      </div>

      {loadError && <ErrorBanner C={C}>Could not load the dashboard. {loadError}</ErrorBanner>}

      {/* Stat Cards */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(6, 1fr)", gap: 14, marginBottom: 20 }}>
        <StatCard C={C} label="Requests" value={total.toLocaleString()} color={C.cyan} sub={`Last ${statsWindow}`} />
        <StatCard C={C} label="Avg Latency" value={formatMs(totals?.avgLatencyMs)} unit="ms" color={C.violet} sub={`P95: ${formatMs(totals?.p95LatencyMs)} ms`} />
        <StatCard C={C} label="Error Rate" value={formatPercent(totals?.errorRate)} color={totals?.failed > 0 ? C.red : C.green} sub={`${totals?.failed ?? 0} of ${total} failed`} />
        <StatCard C={C} label="Total Tokens" value={tokenTotal} color={C.amber} sub={unknownTokens > 0 ? `Unknown for ${unknownTokens} of ${total}` : "Input plus output"} />
        <StatCard C={C} label="Est. Cost" value={totalCost} color={C.green} sub={unknownCost > 0 ? `Unknown for ${unknownCost} of ${total}` : "USD at list price"} />
        <StatCard C={C} label="Failovers" value={totals?.failovers ?? 0} color={C.violet2} sub="Needed a second attempt" />
      </div>

      {live && (
        <Panel title="Providers in Failover Order" accent={C.cyan} C={C} style={{ marginBottom: 16 }}>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 14 }}>
            {live.providers.map(({ name, model, breaker }, i) => {
              const color = { closed: C.green, open: C.red, half_open: C.amber }[breaker.state];
              return (
                <div key={name} data-testid="provider-status" style={{ flex: "1 1 220px", padding: "10px 14px", borderRadius: 8, background: C.inputBg, borderLeft: `3px solid ${color}` }}>
                  <div style={{ fontSize: 13, color: C.text }}>{i + 1}. {name}</div>
                  <div style={{ fontSize: 10, color: C.textDim, margin: "3px 0 6px" }}>{model}</div>
                  <div style={{ fontSize: 11, color }}>{describeBreaker(breaker)}</div>
                </div>
              );
            })}
          </div>
          <div style={{ fontSize: 11, color: C.textDim, marginTop: 12 }}>
            {/* Each instance has its own queue, and the API answers for the one that got the request. */}
            {live.coordination === "off" ? "Queue" : "Queue of one instance"}: <span style={{ color: live.queue.rejected > 0 ? C.red : C.text }}>{live.queue.active} running · {live.queue.queued} waiting · {live.queue.rejected} rejected since start</span>
          </div>
          {live.coordination === "degraded" && (
            <div style={{ fontSize: 11, color: C.amber, marginTop: 6 }}>
              Redis is unavailable. Breaker states and rate limits apply to each instance separately.
            </div>
          )}
        </Panel>
      )}

      {/* Send Prompt */}
      <Panel title="Send Test Prompt" accent={C.amber} C={C} style={{ marginBottom: 16 }}>
        <div style={{ display: "flex", gap: 12, alignItems: "flex-end" }}>
          <textarea
            aria-label="Prompt"
            value={prompt}
            onChange={e => setPrompt(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); handleSend(); } }}
            placeholder="Enter a prompt and press Enter or click Send..."
            disabled={sending}
            rows={2}
            style={{
              flex: 1, background: C.inputBg,
              border: `1px solid ${C.panelBorder}`,
              borderRadius: 8, padding: "12px 16px", color: C.text,
              fontFamily: "monospace", fontSize: 13, resize: "none",
              transition: "all 0.2s",
            }}
          />
          <button
            className="send-btn"
            onClick={handleSend}
            disabled={sending || !prompt.trim()}
            style={{
              background: `linear-gradient(135deg, ${C.cyan}, ${C.violet})`,
              border: "none", borderRadius: 8, padding: "12px 28px",
              color: dark ? "#000" : "#fff", fontWeight: 700, fontFamily: "monospace",
              fontSize: 13, cursor: "pointer", letterSpacing: "0.05em",
              boxShadow: `0 0 20px ${C.cyan}40`,
            }}
          >
            {sending ? "SENDING..." : "SEND →"}
          </button>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 10 }}>
          <input
            type="password"
            aria-label="API key"
            autoComplete="off"
            value={keyDraft}
            onChange={e => setKeyDraft(e.target.value)}
            onBlur={() => setApiKey(keyDraft)}
            placeholder="API key"
            style={{ width: 280, background: C.inputBg, border: `1px solid ${C.panelBorder}`, borderRadius: 8, padding: "8px 12px", color: C.text, fontFamily: "monospace", fontSize: 12 }}
          />
          <span style={{ fontSize: 10, color: C.textDim }}>Needed to send prompts and to read them. Kept in memory until you reload.</span>
        </div>
        {sendError && <ErrorBanner C={C} style={{ margin: "12px 0 0" }}>{sendError}</ErrorBanner>}
        <div style={{ fontSize: 10, color: C.textDim, marginTop: 8 }}>
          Press Enter to send · Shift+Enter for new line · POST /api/generate
        </div>
      </Panel>

      {/* Charts Row 1 */}
      <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr", gap: 16, marginBottom: 16 }}>
        <Panel title="Latency & Request Volume" accent={C.cyan} C={C}>
          <ResponsiveContainer width="100%" height={200}>
            <AreaChart data={timeSeries} margin={{ top: 8, right: 8, left: -20, bottom: 0 }}>
              <defs>
                <linearGradient id="gC" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor={C.cyan} stopOpacity={0.3} /><stop offset="95%" stopColor={C.cyan} stopOpacity={0} />
                </linearGradient>
                <linearGradient id="gV" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor={C.violet} stopOpacity={0.3} /><stop offset="95%" stopColor={C.violet} stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke={C.gridLine} strokeDasharray="3 3" />
              <XAxis dataKey="time" tick={{ fontSize: 9, fill: C.textDim }} interval="preserveStartEnd" />
              <YAxis yAxisId="l" tick={{ fontSize: 9, fill: C.textDim }} />
              <YAxis yAxisId="r" orientation="right" allowDecimals={false} tick={{ fontSize: 9, fill: C.textDim }} />
              <Tooltip content={<TT />} />
              <Area yAxisId="l" type="monotone" dataKey="latency" name="Latency (ms)" stroke={C.cyan} fill="url(#gC)" strokeWidth={2} dot={{ r: 2 }} />
              <Area yAxisId="r" type="monotone" dataKey="requests" name="Requests" stroke={C.violet} fill="url(#gV)" strokeWidth={1.5} dot={{ r: 2 }} />
            </AreaChart>
          </ResponsiveContainer>
        </Panel>

        <Panel title="Attempts by Provider" accent={C.violet} C={C}>
          <ResponsiveContainer width="100%" height={200}>
            <BarChart data={providers} layout="vertical" margin={{ top: 4, right: 16, left: 20, bottom: 4 }}>
              <CartesianGrid stroke={C.gridLine} strokeDasharray="3 3" horizontal={false} />
              <XAxis type="number" allowDecimals={false} tick={{ fontSize: 9, fill: C.textDim }} />
              <YAxis dataKey="provider" type="category" tick={{ fontSize: 9, fill: C.textDim }} width={110} />
              <Tooltip content={<TT />} />
              <Bar dataKey="attempts" name="Attempts" radius={[0, 4, 4, 0]}>
                {providers.map(p => <Cell key={p.provider} fill={providerColor(p.provider)} />)}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </Panel>
      </div>

      {/* Charts Row 2 */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 16, marginBottom: 16 }}>
        <Panel title="Token Throughput" accent={C.amber} C={C}>
          <ResponsiveContainer width="100%" height={160}>
            <AreaChart data={timeSeries} margin={{ top: 4, right: 4, left: -24, bottom: 0 }}>
              <defs>
                <linearGradient id="gA" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor={C.amber} stopOpacity={0.4} /><stop offset="95%" stopColor={C.amber} stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke={C.gridLine} strokeDasharray="3 3" />
              <XAxis dataKey="time" tick={{ fontSize: 8, fill: C.textDim }} interval="preserveStartEnd" />
              <YAxis tick={{ fontSize: 8, fill: C.textDim }} />
              <Tooltip
                filterNull={false}
                content={<TT note={b => b.unknownTokens > 0 && `Unknown for ${b.unknownTokens} of ${b.requests} requests`} />}
              />
              <Area type="monotone" dataKey="tokens" name="Tokens" stroke={C.amber} fill="url(#gA)" strokeWidth={2} dot={{ r: 2 }} />
            </AreaChart>
          </ResponsiveContainer>
          {unknownTokens > 0 && (
            <div style={{ fontSize: 11, color: C.textDim, marginTop: 8 }}>
              Known tokens only. {unknownTokens} of {total} requests are missing here.
            </div>
          )}
        </Panel>

        <Panel title="Failed Requests Over Time" accent={C.red} C={C}>
          <ResponsiveContainer width="100%" height={160}>
            <LineChart data={timeSeries} margin={{ top: 4, right: 4, left: -24, bottom: 0 }}>
              <CartesianGrid stroke={C.gridLine} strokeDasharray="3 3" />
              <XAxis dataKey="time" tick={{ fontSize: 8, fill: C.textDim }} interval="preserveStartEnd" />
              <YAxis allowDecimals={false} tick={{ fontSize: 8, fill: C.textDim }} />
              <Tooltip content={<TT />} />
              <Line type="monotone" dataKey="failed" name="Failed" stroke={C.red} strokeWidth={2} dot={{ r: 2 }} />
            </LineChart>
          </ResponsiveContainer>
        </Panel>

        <Panel title="Avg Latency by Provider" accent={C.violet2} C={C}>
          <div style={{ display: "flex", flexDirection: "column", gap: 10, padding: "8px 0" }}>
            {providers.length === 0 && (
              <div style={{ color: C.textDim, fontSize: 12, textAlign: "center", paddingTop: 20 }}>No data yet. Send a prompt!</div>
            )}
            {providers.map(p => (
              <div key={p.provider}>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, marginBottom: 4 }}>
                  <span style={{ color: providerColor(p.provider) }}>{p.provider}</span>
                  <span style={{ color: C.text }}>{formatMs(p.avgLatencyMs)} ms</span>
                </div>
                <div style={{ height: 4, borderRadius: 2, background: C.panelBorder }}>
                  <div style={{ height: 4, borderRadius: 2, width: `${((p.avgLatencyMs ?? 0) / slowest) * 100}%`, background: providerColor(p.provider), transition: "width 0.6s ease" }} />
                </div>
                <div style={{ fontSize: 10, color: p.errors > 0 ? C.red : C.textDim, marginTop: 4 }}>
                  {p.errors} of {p.attempts} attempts failed · {p.skipped} skipped
                </div>
              </div>
            ))}
          </div>
        </Panel>
      </div>

      {/* Request Log */}
      <Panel title="Live Request Log · Click any row for details" accent={C.green} C={C}>
        {contentHidden && (
          <div style={{ fontSize: 11, color: C.amber, marginBottom: 10 }}>
            Prompts and responses are hidden. {apiKey ? "This API key was not accepted." : "Enter the API key above to see them."}
          </div>
        )}
        <div style={{ maxHeight: 300, overflowY: "auto" }}>
          {requests.length === 0 ? (
            <div style={{ color: C.textDim, fontSize: 12, textAlign: "center", padding: "32px 0" }}>No requests yet. Send a prompt to get started!</div>
          ) : (
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11 }}>
              <thead>
                <tr style={{ color: C.textDim, borderBottom: `1px solid ${C.panelBorder}` }}>
                  {["TIME", "PROVIDER", "STATUS", "LATENCY", "TOKENS", "COST", "PROMPT"].map(h => (
                    <th key={h} style={{ padding: "8px 12px", textAlign: "left", fontWeight: 400, letterSpacing: "0.1em", position: "sticky", top: 0, background: C.panel }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {requests.map(r => {
                  const failed = r.status === "failed";
                  const statusColor = failed ? C.red : C.green;
                  const color = failed ? C.red : providerColor(r.finalProvider);
                  return (
                    <tr
                      key={r.id}
                      className="req-row"
                      onClick={() => setSelectedId(selectedId === r.id ? null : r.id)}
                      style={{
                        borderBottom: `1px solid ${C.panelBorder}44`,
                        background: selectedId === r.id ? C.rowHover : failed ? `${C.red}14` : "transparent",
                        boxShadow: failed ? `inset 3px 0 0 ${C.red}` : "none",
                      }}
                    >
                      <td style={{ padding: "9px 12px", color: C.textDim }}>{new Date(r.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</td>
                      <td style={{ padding: "9px 12px" }}>
                        <span style={{ padding: "2px 8px", borderRadius: 4, fontSize: 10, background: `${color}22`, color, border: `1px solid ${color}44` }}>
                          {r.finalProvider ?? "none answered"}
                        </span>
                      </td>
                      <td style={{ padding: "9px 12px" }}>
                        <span style={{ padding: "2px 8px", borderRadius: 4, fontSize: 10, background: `${statusColor}20`, color: statusColor, border: `1px solid ${statusColor}44` }}>
                          {r.status}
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
          <div style={{ marginTop: 16, padding: 16, background: C.inputBg, border: `1px solid ${C.cyan}30`, borderRadius: 8, animation: "slideIn 0.2s ease both" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
              <span style={{ fontSize: 12, color: C.cyan, letterSpacing: "0.1em" }}>REQUEST DETAILS</span>
              <button aria-label="Close details" onClick={() => setSelectedId(null)} style={{ background: "none", border: "none", color: C.textDim, cursor: "pointer", fontSize: 16 }}>✕</button>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 12, marginBottom: 14 }}>
              {[
                ["Provider", selected.finalProvider ?? "none answered"], ["Model", selected.finalModel ?? "–"],
                ["Status", selected.status], ["Time", new Date(selected.createdAt).toLocaleString()],
                ["Latency", `${formatMs(selected.latencyMs)} ms`], ["Queue wait", `${formatMs(selected.queueWaitMs)} ms`],
                ["Tokens", formatTokens(selected.totalTokens)], ["Est. cost", formatCost(selected.costUsd)],
              ].map(([k, v]) => (
                <div key={k}>
                  <div style={{ fontSize: 10, color: C.textDim, marginBottom: 3, letterSpacing: "0.1em" }}>{k.toUpperCase()}</div>
                  <div style={{ fontSize: 12, color: C.text }}>{v}</div>
                </div>
              ))}
            </div>
            <div style={{ fontSize: 10, color: C.textDim, marginBottom: 4, letterSpacing: "0.1em" }}>ATTEMPTS</div>
            <ol style={{ fontSize: 12, margin: "0 0 12px", paddingLeft: 20 }}>
              {selected.attempts.map((a, i) => (
                <li key={i} style={{ color: a.status === "success" ? C.green : a.status === "skipped" ? C.amber : C.red, marginBottom: 2 }}>
                  {a.provider} · {a.status}{a.errorType && ` · ${a.errorType}`}{a.httpStatus && ` · HTTP ${a.httpStatus}`} · {formatMs(a.latencyMs)} ms{TRUNCATED.has(a.finishReason) && " · answer cut off at the token limit"}
                </li>
              ))}
            </ol>
            <div style={{ fontSize: 10, color: C.textDim, marginBottom: 4, letterSpacing: "0.1em" }}>PROMPT</div>
            <div style={{ fontSize: 12, color: C.cyan, padding: "10px 14px", background: C.bg, borderRadius: 6, marginBottom: 12, whiteSpace: "pre-wrap" }}>{selected.prompt ?? "hidden"}</div>
            {selected.response && (
              <>
                <div style={{ fontSize: 10, color: C.textDim, marginBottom: 4, letterSpacing: "0.1em" }}>RESPONSE</div>
                <div style={{ fontSize: 12, color: C.text, padding: "10px 14px", background: C.bg, borderRadius: 6, maxHeight: 200, overflowY: "auto", whiteSpace: "pre-wrap", border: `1px solid ${C.panelBorder}` }}>{selected.response}</div>
              </>
            )}
          </div>
        )}
      </Panel>

      <div style={{ marginTop: 16, display: "flex", justifyContent: "space-between", fontSize: 10, color: C.textDim }}>
        <span>LLM Observatory · React + Recharts + Node.js + MongoDB</span>
        <span>{total} requests · {totalCost} estimated cost · last {statsWindow} · {dark ? "🌙 Dark" : "☀️ Light"} Mode</span>
      </div>
    </div>
  );
}
