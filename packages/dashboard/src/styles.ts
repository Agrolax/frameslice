/** Scoped stylesheet. Every selector sits under .fs-dash, every class is fs-*. */
export const DASHBOARD_CSS = `
.fs-dash {
  --fs-bg: #fbfaf6;
  --fs-panel: #ffffff;
  --fs-ink: #1c2129;
  --fs-ink-2: #4d5562;
  --fs-ink-3: #7b8390;
  --fs-line: #e6e2d8;
  --fs-line-2: #f1eee6;
  --fs-accent: #2f6fdf;
  --fs-good: #177a52;
  --fs-good-bg: #e3f4ea;
  --fs-warn: #9a5a00;
  --fs-warn-bg: #fdf0d8;
  --fs-bad: #b42323;
  --fs-bad-bg: #fbe3e1;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px;
  min-width: 0;
  background: var(--fs-bg);
  color: var(--fs-ink);
  font: 15px/1.4 system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  font-variant-numeric: tabular-nums;
  -webkit-font-smoothing: antialiased;
}
.fs-dash *, .fs-dash *::before, .fs-dash *::after { box-sizing: border-box; }

.fs-dash .fs-card {
  background: var(--fs-panel);
  border: 1px solid var(--fs-line);
  border-radius: 10px;
  padding: 12px 14px;
  box-shadow: 0 1px 2px rgba(40, 34, 20, 0.04);
  min-width: 0;
}
.fs-dash .fs-h {
  margin: 0 0 8px;
  font-size: 13px;
  font-weight: 650;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--fs-ink-2);
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}
.fs-dash .fs-h-aside { font-weight: 500; text-transform: none; letter-spacing: 0; color: var(--fs-ink-3); }

/* header */
.fs-dash .fs-top { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; padding: 0 2px; }
.fs-dash .fs-title { margin: 0; font-size: 19px; font-weight: 700; letter-spacing: -0.01em; }
.fs-dash .fs-frame { color: var(--fs-ink-2); font-size: 15px; }
.fs-dash .fs-frame b { color: var(--fs-ink); font-weight: 650; }

/* controls */
.fs-dash .fs-controls { display: grid; gap: 12px; }
.fs-dash .fs-seg { display: flex; flex-wrap: wrap; gap: 6px; }
.fs-dash .fs-seg button {
  font: inherit;
  font-size: 14px;
  font-weight: 550;
  padding: 6px 11px;
  border-radius: 999px;
  border: 1px solid var(--fs-line);
  background: #fff;
  color: var(--fs-ink);
  cursor: pointer;
  transition: background 0.12s, border-color 0.12s, color 0.12s;
}
.fs-dash .fs-seg button:hover { border-color: #c9c3b4; background: #f7f5ef; }
.fs-dash .fs-seg button[aria-pressed="true"] { background: var(--fs-ink); border-color: var(--fs-ink); color: #fff; }
.fs-dash .fs-seg button:focus-visible,
.fs-dash .fs-slider input:focus-visible { outline: 2px solid var(--fs-accent); outline-offset: 2px; }
.fs-dash .fs-slider { display: grid; grid-template-columns: 1fr auto; align-items: center; gap: 2px 12px; }
.fs-dash .fs-slider label { font-size: 14px; font-weight: 550; color: var(--fs-ink-2); }
.fs-dash .fs-slider output { font-size: 15px; font-weight: 650; text-align: right; min-width: 5.5em; }
.fs-dash .fs-slider input[type="range"] { grid-column: 1 / -1; width: 100%; margin: 2px 0 0; accent-color: var(--fs-ink); }
.fs-dash .fs-slider input:disabled { opacity: 0.4; }

/* metrics */
.fs-dash .fs-metrics { display: grid; grid-template-columns: repeat(auto-fit, minmax(92px, 1fr)); gap: 8px; }
.fs-dash .fs-tile {
  border-radius: 8px;
  padding: 8px 10px;
  background: var(--fs-line-2);
  border-left: 4px solid transparent;
}
.fs-dash .fs-tile-label { font-size: 12.5px; font-weight: 600; color: var(--fs-ink-2); white-space: nowrap; }
.fs-dash .fs-tile-value { font-size: 24px; font-weight: 700; line-height: 1.15; letter-spacing: -0.01em; }
.fs-dash .fs-tile-unit { font-size: 13px; font-weight: 600; margin-left: 2px; color: var(--fs-ink-3); }
.fs-dash .fs-tile[data-tone="good"] { background: var(--fs-good-bg); border-left-color: var(--fs-good); }
.fs-dash .fs-tile[data-tone="warn"] { background: var(--fs-warn-bg); border-left-color: var(--fs-warn); }
.fs-dash .fs-tile[data-tone="bad"] { background: var(--fs-bad-bg); border-left-color: var(--fs-bad); }
.fs-dash .fs-tile[data-tone="bad"] .fs-tile-value { color: var(--fs-bad); }

/* gantt */
.fs-dash .fs-gantt-wrap { position: relative; width: 100%; }
.fs-dash .fs-gantt { display: block; width: 100%; }
.fs-dash .fs-legend { display: flex; flex-wrap: wrap; gap: 4px 14px; margin-top: 8px; font-size: 13px; color: var(--fs-ink-2); }
.fs-dash .fs-legend span { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
.fs-dash .fs-sw { width: 14px; height: 10px; border-radius: 2px; display: inline-block; }
.fs-dash .fs-sw-ran { background: linear-gradient(90deg, #2f6fdf 0 34%, #e0782b 34% 67%, #1f9d74 67%); }
.fs-dash .fs-sw-inflight { background: #b9c0ca; opacity: 0.55; }
.fs-dash .fs-sw-blocked { background: repeating-linear-gradient(135deg, #d98b1c 0 2px, #fbe9cf 2px 4px); }
.fs-dash .fs-sw-deferred { background: #fbe0a6; }
.fs-dash .fs-sw-actual { background: #5b8fd9; }
.fs-dash .fs-sw-miss { background: #d9483b; }
.fs-dash .fs-sw-pred { height: 3px; background: var(--fs-ink); }
.fs-dash .fs-sw-budget { height: 0; border-top: 2px dashed #b42323; }

/* table */
.fs-dash .fs-table-wrap { overflow-x: auto; margin: 0 -4px; }
.fs-dash table.fs-table { width: 100%; border-collapse: collapse; font-size: 14px; }
.fs-dash .fs-table th {
  text-align: right;
  font-size: 12px;
  font-weight: 650;
  color: var(--fs-ink-3);
  text-transform: uppercase;
  letter-spacing: 0.03em;
  padding: 4px 6px 6px;
  border-bottom: 1px solid var(--fs-line);
  white-space: nowrap;
}
.fs-dash .fs-table td {
  text-align: right;
  padding: 5px 6px;
  border-bottom: 1px solid var(--fs-line-2);
  white-space: nowrap;
}
.fs-dash .fs-table th.fs-l, .fs-dash .fs-table td.fs-l { text-align: left; }
.fs-dash .fs-table tr:last-child td { border-bottom: 0; }
.fs-dash .fs-table td.fs-name { font-weight: 600; max-width: 12em; overflow: hidden; text-overflow: ellipsis; }
.fs-dash .fs-dot { display: inline-block; width: 9px; height: 9px; border-radius: 50%; margin-right: 7px; vertical-align: 0; }
.fs-dash .fs-mand { font-size: 11px; font-weight: 650; color: var(--fs-ink-3); margin-left: 6px; letter-spacing: 0.03em; }
.fs-dash .fs-dim { color: var(--fs-ink-3); }
.fs-dash .fs-hot { color: var(--fs-bad); font-weight: 650; }

.fs-dash .fs-chip {
  display: inline-block;
  min-width: 6.9em;
  text-align: center;
  font-size: 11.5px;
  font-weight: 700;
  letter-spacing: 0.04em;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid transparent;
}
.fs-dash .fs-chip[data-state="NEW"]        { background: #eeece6; color: #4d5562; border-color: #dcd8cd; }
.fs-dash .fs-chip[data-state="READY"]      { background: #e1ecfd; color: #1d4fa8; border-color: #c4d8f8; }
.fs-dash .fs-chip[data-state="BLOCKED"]    { background: #fdecd2; color: #8a4d00; border-color: #f4d2a0; }
.fs-dash .fs-chip[data-state="SUBMITTED"]  { background: #ede5fb; color: #5a2fb0; border-color: #d9cbf5; }
.fs-dash .fs-chip[data-state="COMPLETED"]  { background: #def3e6; color: #17683f; border-color: #bfe5cd; }
.fs-dash .fs-chip[data-state="TERMINATED"] { background: #f9e1df; color: #a12222; border-color: #f0c4c0; }
`;

const STYLE_ATTR = 'data-fs-dashboard-style';
const refCounts = new WeakMap<Document, number>();

/** Adds the stylesheet to the document once; returns a release function. */
export function injectStyles(doc: Document): () => void {
  const count = refCounts.get(doc) ?? 0;
  if (count === 0 && !doc.head.querySelector(`style[${STYLE_ATTR}]`)) {
    const el = doc.createElement('style');
    el.setAttribute(STYLE_ATTR, '');
    el.textContent = DASHBOARD_CSS;
    doc.head.appendChild(el);
  }
  refCounts.set(doc, count + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const n = (refCounts.get(doc) ?? 1) - 1;
    refCounts.set(doc, n);
    if (n <= 0) doc.head.querySelector(`style[${STYLE_ATTR}]`)?.remove();
  };
}
