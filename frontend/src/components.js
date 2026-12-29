import { ResponsiveContainer } from "recharts";

export function Stat({ label, value, unit, color, sub, C }) {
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
export function Panel({ title, finding, children, style = {}, C }) {
  return (
    <section style={{ background: C.panel, border: `1px solid ${C.panelBorder}`, borderRadius: 6, padding: "14px 16px", minWidth: 0, ...style }}>
      <h2 style={{ margin: 0, fontWeight: 600, fontSize: 15, color: C.text }}>{finding ?? title}</h2>
      <div style={{ fontSize: 13, color: C.textDim, margin: "2px 0 12px" }}>{finding && title}</div>
      {children}
    </section>
  );
}

/** Tells "no data" apart from "not loaded yet" and "could not load": only the first is an all-clear. */
export function EmptyState({ loaded, error, children, C }) {
  return (
    <div style={{ color: C.textDim, fontSize: 13, textAlign: "center", padding: "32px 0" }}>
      {loaded ? children : error ? "Not available until the API answers." : "Loading…"}
    </div>
  );
}

/** A screen reader gets the summary, because the drawing itself has no readable content. */
export function Chart({ summary, height, children }) {
  return (
    <div role="img" aria-label={summary}>
      <ResponsiveContainer width="100%" height={height}>{children}</ResponsiveContainer>
    </div>
  );
}

export function ErrorBanner({ children, style = {}, C }) {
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
