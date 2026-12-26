import { useState, useEffect, useRef } from "react";
import {
  AreaChart, Area, BarChart, Bar, LineChart, Line,
  XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell
} from "recharts";

const API = "http://localhost:8888";

const MODEL_COLORS = {
  "gemini-1.5-flash": "#00b8d4",
  "gemini-1.5-pro":   "#8b5cf6",
  "gemini-2.0-flash": "#10b981",
};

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

function modelColor(model) {
  return MODEL_COLORS[model] || "#00b8d4";
}

function buildTimeSeries(requests) {
  const buckets = {};
  requests.forEach(r => {
    const key = Math.floor(new Date(r.timestamp).getTime() / 15000) * 15;
    if (!buckets[key]) buckets[key] = { t: key, latencies: [], requests: 0, errors: 0, tokens: 0 };
    buckets[key].latencies.push(r.latency || 0);
    buckets[key].requests++;
    if (r.status === "error") buckets[key].errors++;
    buckets[key].tokens += r.tokens || 0;
  });
  return Object.values(buckets).sort((a, b) => a.t - b.t).slice(-30).map(b => ({
    time: new Date(b.t * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
    latency: Math.round(b.latencies.reduce((s, v) => s + v, 0) / b.latencies.length),
    requests: b.requests, errors: b.errors, tokens: b.tokens,
  }));
}

function buildModelBreakdown(requests) {
  const map = {};
  requests.forEach(r => {
    const m = r.model || "unknown";
    if (!map[m]) map[m] = { model: m, count: 0, totalLatency: 0, cost: 0 };
    map[m].count++;
    map[m].totalLatency += r.latency || 0;
    map[m].cost += r.cost || 0;
  });
  return Object.values(map).map(m => ({
    ...m,
    avgLatency: Math.round(m.totalLatency / m.count),
    cost: m.cost.toFixed(4),
  }));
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
        <span style={{ fontSize: 30, fontWeight: 700, color, fontFamily: "'Space Mono', monospace", lineHeight: 1 }}>{value}</span>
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

export default function App() {
  const [dark, setDark]           = useState(true);
  const [requests, setRequests]   = useState([]);
  const [stats, setStats]         = useState({ total: 0, avgLatency: 0 });
  const [selected, setSelected]   = useState(null);
  const [prompt, setPrompt]       = useState("");
  const [sending, setSending]     = useState(false);
  const [liveFlash, setLiveFlash] = useState(false);
  const pollRef = useRef(null);

  const C = dark ? DARK : LIGHT;

  useEffect(() => {
    const load = async () => {
      try {
        const [h, s] = await Promise.all([
          fetch(`${API}/api/history`).then(r => r.json()),
          fetch(`${API}/api/stats`).then(r => r.json()),
        ]);
        setRequests(Array.isArray(h) ? h : []);
        setStats(s);
      } catch (e) { console.error(e); }
    };
    load();
    pollRef.current = setInterval(load, 5000);
    return () => clearInterval(pollRef.current);
  }, []);

  const handleSend = async () => {
    if (!prompt.trim() || sending) return;
    setSending(true);
    try {
      await fetch(`${API}/api/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt }),
      });
      setPrompt("");
      setLiveFlash(true);
      setTimeout(() => setLiveFlash(false), 1500);
      const [h, s] = await Promise.all([
        fetch(`${API}/api/history`).then(r => r.json()),
        fetch(`${API}/api/stats`).then(r => r.json()),
      ]);
      setRequests(Array.isArray(h) ? h : []);
      setStats(s);
    } catch (e) { console.error(e); }
    finally { setSending(false); }
  };

  const total        = stats.total || requests.length;
  const avgLatency   = Math.round(stats.avgLatency || 0);
  const successCount = requests.filter(r => r.status !== "error").length;
  const errorRate    = total > 0 ? (((total - successCount) / total) * 100).toFixed(1) : "0.0";
  const totalTokens  = requests.reduce((s, r) => s + (r.tokens || 0), 0);
  const totalCost    = requests.reduce((s, r) => s + (r.cost || 0), 0).toFixed(4);
  const sorted       = [...requests].sort((a, b) => (a.latency || 0) - (b.latency || 0));
  const p95Latency   = sorted.length ? Math.round(sorted[Math.floor(sorted.length * 0.95)]?.latency || 0) : 0;

  const timeSeries     = buildTimeSeries(requests);
  const modelBreakdown = buildModelBreakdown(requests);

  const TT = ({ active, payload, label }) => {
    if (!active || !payload?.length) return null;
    return (
      <div style={{ background: C.panel, border: `1px solid ${C.panelBorder}`, borderRadius: 8, padding: "10px 14px", fontSize: 12, fontFamily: "monospace", boxShadow: "0 4px 20px #0004" }}>
        <div style={{ color: C.textDim, marginBottom: 6 }}>{label}</div>
        {payload.map((p, i) => (
          <div key={i} style={{ color: p.color || C.cyan }}>
            {p.name}: <strong>{typeof p.value === "number" ? p.value.toLocaleString() : p.value}</strong>
          </div>
        ))}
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
            GEMINI API · REAL-TIME OBSERVABILITY PLATFORM
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 11 }}>
            <GlowDot color={liveFlash ? C.amber : C.green} />
            <span style={{ color: liveFlash ? C.amber : C.green }}>
              {liveFlash ? "NEW REQUEST" : "LIVE · AUTO REFRESH 5s"}
            </span>
          </div>
          <ThemeToggle dark={dark} onToggle={() => setDark(d => !d)} />
        </div>
      </div>

      {/* Stat Cards */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(6, 1fr)", gap: 14, marginBottom: 20 }}>
        <StatCard C={C} label="Total Requests" value={total.toLocaleString()} color={C.cyan} sub="All time" />
        <StatCard C={C} label="Avg Latency" value={avgLatency} unit="ms" color={C.violet} sub={`P95: ${p95Latency}ms`} />
        <StatCard C={C} label="Error Rate" value={`${errorRate}%`} color={parseFloat(errorRate) > 10 ? C.red : C.green} sub={`${total - successCount} errors`} />
        <StatCard C={C} label="Total Tokens" value={totalTokens > 1000 ? (totalTokens / 1000).toFixed(1) : totalTokens} unit={totalTokens > 1000 ? "K" : ""} color={C.amber} />
        <StatCard C={C} label="Est. Cost" value={`$${totalCost}`} color={C.green} sub="USD accumulated" />
        <StatCard C={C} label="Models Active" value={modelBreakdown.length} color={C.violet2} sub="Multi-provider" />
      </div>

      {/* Send Prompt */}
      <Panel title="Send Test Prompt" accent={C.amber} C={C} style={{ marginBottom: 16 }}>
        <div style={{ display: "flex", gap: 12, alignItems: "flex-end" }}>
          <textarea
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
        <div style={{ fontSize: 10, color: C.textDim, marginTop: 8 }}>
          Press Enter to send · Shift+Enter for new line · POST /api/generate
        </div>
      </Panel>

      {/* Charts Row 1 */}
      <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr", gap: 16, marginBottom: 16 }}>
        <Panel title="Latency & Request Volume · Real-Time" accent={C.cyan} C={C}>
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
              <YAxis yAxisId="r" orientation="right" tick={{ fontSize: 9, fill: C.textDim }} />
              <Tooltip content={<TT />} />
              <Area yAxisId="l" type="monotone" dataKey="latency" name="Latency (ms)" stroke={C.cyan} fill="url(#gC)" strokeWidth={2} dot={false} />
              <Area yAxisId="r" type="monotone" dataKey="requests" name="Requests" stroke={C.violet} fill="url(#gV)" strokeWidth={1.5} dot={false} />
            </AreaChart>
          </ResponsiveContainer>
        </Panel>

        <Panel title="Model Distribution" accent={C.violet} C={C}>
          <ResponsiveContainer width="100%" height={200}>
            <BarChart data={modelBreakdown} layout="vertical" margin={{ top: 4, right: 16, left: 20, bottom: 4 }}>
              <CartesianGrid stroke={C.gridLine} strokeDasharray="3 3" horizontal={false} />
              <XAxis type="number" tick={{ fontSize: 9, fill: C.textDim }} />
              <YAxis dataKey="model" type="category" tick={{ fontSize: 9, fill: C.textDim }} width={110} />
              <Tooltip content={<TT />} />
              <Bar dataKey="count" name="Requests" radius={[0, 4, 4, 0]}>
                {modelBreakdown.map((entry, i) => <Cell key={i} fill={modelColor(entry.model)} />)}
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
              <Tooltip content={<TT />} />
              <Area type="monotone" dataKey="tokens" name="Tokens" stroke={C.amber} fill="url(#gA)" strokeWidth={2} dot={false} />
            </AreaChart>
          </ResponsiveContainer>
        </Panel>

        <Panel title="Error Rate Over Time" accent={C.red} C={C}>
          <ResponsiveContainer width="100%" height={160}>
            <LineChart data={timeSeries} margin={{ top: 4, right: 4, left: -24, bottom: 0 }}>
              <CartesianGrid stroke={C.gridLine} strokeDasharray="3 3" />
              <XAxis dataKey="time" tick={{ fontSize: 8, fill: C.textDim }} interval="preserveStartEnd" />
              <YAxis tick={{ fontSize: 8, fill: C.textDim }} />
              <Tooltip content={<TT />} />
              <Line type="monotone" dataKey="errors" name="Errors" stroke={C.red} strokeWidth={2} dot={false} />
            </LineChart>
          </ResponsiveContainer>
        </Panel>

        <Panel title="Avg Latency by Model (ms)" accent={C.violet2} C={C}>
          <div style={{ display: "flex", flexDirection: "column", gap: 10, padding: "8px 0" }}>
            {modelBreakdown.length === 0 && (
              <div style={{ color: C.textDim, fontSize: 12, textAlign: "center", paddingTop: 20 }}>No data yet. Send a prompt!</div>
            )}
            {modelBreakdown.map((m, i) => (
              <div key={i}>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, marginBottom: 4 }}>
                  <span style={{ color: modelColor(m.model) }}>{m.model.replace("gemini-", "")}</span>
                  <span style={{ color: C.text }}>{m.avgLatency}ms</span>
                </div>
                <div style={{ height: 4, borderRadius: 2, background: C.panelBorder }}>
                  <div style={{ height: 4, borderRadius: 2, width: `${Math.min(100, (m.avgLatency / 3000) * 100)}%`, background: modelColor(m.model), transition: "width 0.6s ease" }} />
                </div>
              </div>
            ))}
            {modelBreakdown.length > 0 && (
              <div style={{ borderTop: `1px solid ${C.panelBorder}`, marginTop: 8, paddingTop: 8 }}>
                {modelBreakdown.map((m, i) => (
                  <div key={i} style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: C.textDim, marginBottom: 4 }}>
                    <span style={{ color: modelColor(m.model) }}>{m.model.replace("gemini-", "")}</span>
                    <span>cost: ${m.cost}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </Panel>
      </div>

      {/* Request Log */}
      <Panel title="Live Request Log · Click any row for details" accent={C.green} C={C}>
        <div style={{ maxHeight: 300, overflowY: "auto" }}>
          {requests.length === 0 ? (
            <div style={{ color: C.textDim, fontSize: 12, textAlign: "center", padding: "32px 0" }}>No requests yet. Send a prompt to get started!</div>
          ) : (
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11 }}>
              <thead>
                <tr style={{ color: C.textDim, borderBottom: `1px solid ${C.panelBorder}` }}>
                  {["TIME", "MODEL", "STATUS", "LATENCY", "TOKENS", "PROMPT"].map(h => (
                    <th key={h} style={{ padding: "8px 12px", textAlign: "left", fontWeight: 400, letterSpacing: "0.1em", position: "sticky", top: 0, background: C.panel }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {requests.map((r, i) => (
                  <tr
                    key={r._id || i}
                    className="req-row"
                    onClick={() => setSelected(selected?._id === r._id ? null : r)}
                    style={{ borderBottom: `1px solid ${C.panelBorder}44`, background: selected?._id === r._id ? C.rowHover : "transparent" }}
                  >
                    <td style={{ padding: "9px 12px", color: C.textDim }}>{new Date(r.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</td>
                    <td style={{ padding: "9px 12px" }}>
                      <span style={{ padding: "2px 8px", borderRadius: 4, fontSize: 10, background: `${modelColor(r.model)}22`, color: modelColor(r.model), border: `1px solid ${modelColor(r.model)}44` }}>
                        {(r.model || "unknown").replace("gemini-", "")}
                      </span>
                    </td>
                    <td style={{ padding: "9px 12px" }}>
                      <span style={{ padding: "2px 8px", borderRadius: 4, fontSize: 10, background: r.status === "error" ? `${C.red}20` : `${C.green}20`, color: r.status === "error" ? C.red : C.green, border: `1px solid ${r.status === "error" ? C.red : C.green}44` }}>
                        {r.status || "success"}
                      </span>
                    </td>
                    <td style={{ padding: "9px 12px", color: (r.latency || 0) > 2000 ? C.amber : C.text }}>{(r.latency || 0).toLocaleString()}ms</td>
                    <td style={{ padding: "9px 12px", color: C.text }}>{(r.tokens || 0).toLocaleString()}</td>
                    <td style={{ padding: "9px 12px", color: C.textDim, maxWidth: 220, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.prompt}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {selected && (
          <div style={{ marginTop: 16, padding: 16, background: C.inputBg, border: `1px solid ${C.cyan}30`, borderRadius: 8, animation: "slideIn 0.2s ease both" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
              <span style={{ fontSize: 12, color: C.cyan, letterSpacing: "0.1em" }}>REQUEST DETAILS</span>
              <button onClick={() => setSelected(null)} style={{ background: "none", border: "none", color: C.textDim, cursor: "pointer", fontSize: 16 }}>✕</button>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 12, marginBottom: 14 }}>
              {[["Model", selected.model], ["Status", selected.status || "success"], ["Latency", `${selected.latency || 0}ms`], ["Tokens", selected.tokens || 0], ["Timestamp", new Date(selected.timestamp).toLocaleString()], ["Cost", `$${(selected.cost || 0).toFixed(6)}`]].map(([k, v]) => (
                <div key={k}>
                  <div style={{ fontSize: 10, color: C.textDim, marginBottom: 3, letterSpacing: "0.1em" }}>{k.toUpperCase()}</div>
                  <div style={{ fontSize: 12, color: C.text }}>{v}</div>
                </div>
              ))}
            </div>
            <div style={{ fontSize: 10, color: C.textDim, marginBottom: 4, letterSpacing: "0.1em" }}>PROMPT</div>
            <div style={{ fontSize: 12, color: C.cyan, padding: "10px 14px", background: C.bg, borderRadius: 6, marginBottom: 12, whiteSpace: "pre-wrap" }}>{selected.prompt}</div>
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
        <span>{total} total requests · ${totalCost} total cost · {dark ? "🌙 Dark" : "☀️ Light"} Mode</span>
      </div>
    </div>
  );
}