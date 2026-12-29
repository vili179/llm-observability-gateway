import { useState } from "react";
import { EmptyState, Panel } from "./components";
import { TRUNCATED, formatCost, formatMs, formatTokens } from "./format";

export function RequestLog({ requests, apiKey, loaded, loadError, C }) {
  const [selectedId, setSelectedId] = useState(null);
  const selected = requests.find(r => r.id === selectedId);
  // The server leaves prompts out unless the key is valid, so this also covers a wrong key.
  const contentHidden = requests.length > 0 && !("prompt" in requests[0]);

  return (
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
  );
}
