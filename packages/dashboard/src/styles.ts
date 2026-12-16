/** Scoped stylesheet. Every selector sits under .fs-dash, every class is fs-*. */
export const DASHBOARD_CSS = `
.fs-dash {
  --fs-bg: #fffcf7;
  --fs-ink: #2b2620;
  --fs-ink-2: #5a5148;
  --fs-ink-3: #8a7f73;
  --fs-line: #ece4d6;
  --fs-line-2: #f4eee4;
  --fs-accent: #c2562b;
  --fs-warn: #a2630f;
  --fs-bad: #b33a24;
  --fs-serif: "Iowan Old Style", "Palatino Linotype", Palatino, "Book Antiqua", Georgia, serif;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  min-width: 0;
  background: var(--fs-bg);
  color: var(--fs-ink);
  font: 15px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  font-variant-numeric: tabular-nums;
  -webkit-font-smoothing: antialiased;
}
.fs-dash *, .fs-dash *::before, .fs-dash *::after { box-sizing: border-box; }

.fs-dash .fs-card { padding: 16px 22px 18px; border-top: 1px solid var(--fs-line); min-width: 0; }
.fs-dash .fs-h {
  margin: 0 0 10px;
  font: 600 17px/1.3 var(--fs-serif);
  color: var(--fs-ink);
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}
.fs-dash .fs-h-aside { font: 13px/1.3 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: var(--fs-ink-3); }

/* header */
.fs-dash .fs-top { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; padding: 18px 22px 14px; }
.fs-dash .fs-title { margin: 0; font: 600 21px/1.2 var(--fs-serif); }
.fs-dash .fs-frame { color: var(--fs-ink-3); font-size: 14px; }
.fs-dash .fs-frame b { color: var(--fs-ink-2); font-weight: 600; }

/* controls */
.fs-dash .fs-controls { display: grid; gap: 14px; }
.fs-dash .fs-seg { display: flex; flex-wrap: wrap; gap: 2px 16px; }
.fs-dash .fs-seg button {
  font: inherit;
  font-size: 15px;
  padding: 3px 0;
  border: 0;
  border-bottom: 2px solid transparent;
  background: none;
  color: var(--fs-ink-3);
  cursor: pointer;
  transition: color 0.12s, border-color 0.12s;
}
.fs-dash .fs-seg button:hover { color: var(--fs-ink); border-bottom-color: var(--fs-line); }
.fs-dash .fs-seg button[aria-pressed="true"] { color: var(--fs-ink); border-bottom-color: var(--fs-accent); }
.fs-dash .fs-seg button:focus-visible,
.fs-dash .fs-slider input:focus-visible { outline: 2px solid var(--fs-accent); outline-offset: 3px; border-radius: 2px; }
.fs-dash .fs-slider { display: grid; grid-template-columns: 1fr auto; align-items: baseline; gap: 0 12px; }
.fs-dash .fs-slider label { font-size: 14px; color: var(--fs-ink-2); }
.fs-dash .fs-slider output { font-size: 15px; font-weight: 600; text-align: right; min-width: 5em; }
.fs-dash .fs-slider input[type="range"] { grid-column: 1 / -1; width: 100%; margin: 4px 0 0; accent-color: var(--fs-accent); }
.fs-dash .fs-slider input:disabled { opacity: 0.4; }

/* metrics */
.fs-dash .fs-metrics { display: grid; grid-template-columns: repeat(auto-fit, minmax(80px, 1fr)); gap: 10px 14px; }
.fs-dash .fs-tile-label { font-size: 13px; color: var(--fs-ink-3); white-space: nowrap; }
.fs-dash .fs-tile-value { font-size: 23px; font-weight: 600; line-height: 1.2; letter-spacing: -0.01em; }
.fs-dash .fs-tile-unit { font-size: 13px; margin-left: 3px; color: var(--fs-ink-3); }
.fs-dash .fs-tile[data-tone="warn"] .fs-tile-value { color: var(--fs-warn); }
.fs-dash .fs-tile[data-tone="bad"] .fs-tile-value { color: var(--fs-bad); }

/* gantt */
.fs-dash .fs-gantt-wrap { position: relative; width: 100%; }
.fs-dash .fs-gantt { display: block; width: 100%; }
.fs-dash .fs-legend { display: flex; flex-wrap: wrap; gap: 4px 14px; margin-top: 10px; font-size: 13px; color: var(--fs-ink-3); }
.fs-dash .fs-legend span { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
.fs-dash .fs-sw { width: 14px; height: 9px; border-radius: 1px; display: inline-block; }
.fs-dash .fs-sw-ran { background: linear-gradient(90deg, #4f7fc9 0 34%, #d9803f 34% 67%, #3f9a72 67%); }
.fs-dash .fs-sw-inflight { background: #c9bfb2; opacity: 0.6; }
.fs-dash .fs-sw-blocked { background: repeating-linear-gradient(135deg, #c98a2e 0 2px, #f7ead3 2px 4px); }
.fs-dash .fs-sw-deferred { background: #f6dfae; }
.fs-dash .fs-sw-actual { background: #6b93cf; }
.fs-dash .fs-sw-miss { background: #c9533c; }
.fs-dash .fs-sw-pred { height: 2px; background: var(--fs-ink); }
.fs-dash .fs-sw-budget { height: 0; border-top: 2px dashed var(--fs-bad); }

/* time bar: pause, step, zoom */
.fs-dash .fs-timebar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; }
.fs-dash .fs-btn {
  font: inherit; font-size: 14px; font-weight: 600;
  padding: 6px 12px; border-radius: 8px; border: 1px solid var(--fs-line);
  background: #fffaf1; color: var(--fs-ink); cursor: pointer;
}
.fs-dash .fs-btn:hover { border-color: var(--fs-accent); }
.fs-dash .fs-btn[aria-pressed="true"] { background: #ffe7ad; border-color: #d9a21c; }
.fs-dash .fs-btn:disabled { opacity: 0.45; cursor: default; }
.fs-dash .fs-btn:focus-visible { outline: 2px solid var(--fs-accent); outline-offset: 2px; }
.fs-dash .fs-timebar .fs-seg button { font-size: 14px; }
.fs-dash .fs-timebar-note { font-size: 13px; color: var(--fs-ink-3); flex-basis: 100%; }
.fs-dash .fs-live { font-size: 13px; font-weight: 600; color: #3c7a4f; }
.fs-dash .fs-live[data-paused="true"] { color: #b06d00; }

/* now */
.fs-dash .fs-now { margin: 0; padding-left: 18px; display: grid; gap: 6px; font-size: 14px; line-height: 1.45; }
.fs-dash .fs-now li::marker { color: var(--fs-accent); }

/* heavy job */
.fs-dash .fs-heavy { display: grid; gap: 10px; }
.fs-dash .fs-heavy-row { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: center; }
.fs-dash .fs-heavy select { font: inherit; font-size: 14px; padding: 5px 8px; border-radius: 8px; border: 1px solid var(--fs-line); background: #fffaf1; }
.fs-dash .fs-heavy-what { font-size: 13px; color: var(--fs-ink-2); line-height: 1.45; }

/* tooltip */
.fs-dash .fs-tip {
  position: absolute; z-index: 2; pointer-events: none; max-width: 300px;
  background: #fffdf8; border: 1px solid var(--fs-line); border-radius: 8px;
  box-shadow: 0 6px 18px rgba(60, 40, 10, 0.14); padding: 8px 10px; font-size: 13px; line-height: 1.4;
}
.fs-dash .fs-tip b { font-weight: 600; }
.fs-dash .fs-tip .fs-tip-sub { color: var(--fs-ink-3); }

/* inspector */
.fs-dash .fs-insp-head { font-size: 14px; color: var(--fs-ink-2); margin: 0 0 8px; line-height: 1.45; }
.fs-dash .fs-budgetbar { position: relative; height: 18px; border-radius: 5px; background: #f3ecdf; overflow: hidden; margin: 4px 0 4px; }
.fs-dash .fs-budgetbar i { position: absolute; top: 0; bottom: 0; }
.fs-dash .fs-budgetbar .fs-bline { position: absolute; top: -2px; bottom: -2px; width: 0; border-left: 2px dashed var(--fs-bad); }
.fs-dash .fs-budgetbar-cap { display: flex; justify-content: space-between; font-size: 12px; color: var(--fs-ink-3); margin-bottom: 10px; }
.fs-dash .fs-insp td.fs-why { white-space: normal; text-align: left; color: var(--fs-ink-2); min-width: 14em; }
.fs-dash .fs-verdict { font-weight: 600; }
.fs-dash .fs-verdict[data-v="ran"] { color: #2f7a4a; }
.fs-dash .fs-verdict[data-v="skipped"] { color: var(--fs-bad); }
.fs-dash .fs-verdict[data-v="waited"] { color: #b06d00; }
.fs-dash .fs-verdict[data-v="idle"], .fs-dash .fs-verdict[data-v="busy"] { color: var(--fs-ink-3); }
.fs-dash .fs-sw-skipped { background: rgba(212, 85, 58, 0.16); border-top: 2px solid #d4553a; border-bottom: 2px solid #d4553a; height: 6px; }
.fs-dash .fs-sw-waiting { background: rgba(217, 139, 28, 0.35); }
.fs-dash .fs-sw-idle { height: 2px; background: #d9d0c2; }

/* about */
.fs-dash details.fs-about summary { cursor: pointer; font-weight: 600; font-size: 15px; }
.fs-dash details.fs-about ul { margin: 10px 0 0; padding-left: 18px; display: grid; gap: 6px; font-size: 14px; line-height: 1.45; }

/* table */
.fs-dash .fs-table-wrap { overflow-x: auto; margin: 0 -6px; }
.fs-dash table.fs-table { width: 100%; border-collapse: collapse; font-size: 14px; }
.fs-dash .fs-table th {
  text-align: right;
  font-size: 13px;
  font-weight: 500;
  color: var(--fs-ink-3);
  padding: 4px 6px 6px;
  border-bottom: 1px solid var(--fs-line);
  white-space: nowrap;
}
.fs-dash .fs-table td { text-align: right; padding: 5px 6px; border-bottom: 1px solid var(--fs-line-2); white-space: nowrap; }
.fs-dash .fs-table th.fs-l, .fs-dash .fs-table td.fs-l { text-align: left; }
.fs-dash .fs-table tr:last-child td { border-bottom: 0; }
.fs-dash .fs-table td.fs-name { font-weight: 600; max-width: 13em; overflow: hidden; text-overflow: ellipsis; }
.fs-dash .fs-dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 7px; vertical-align: 1px; }
.fs-dash .fs-mand { font-weight: 400; color: var(--fs-ink-3); margin-left: 6px; }
.fs-dash .fs-dim { color: var(--fs-ink-3); }
.fs-dash .fs-hot { color: var(--fs-bad); font-weight: 600; }

.fs-dash .fs-state { color: var(--fs-ink-2); }
.fs-dash .fs-state[data-state="NEW"]        { color: var(--fs-ink-3); }
.fs-dash .fs-state[data-state="BLOCKED"]    { color: var(--fs-warn); }
.fs-dash .fs-state[data-state="SUBMITTED"]  { color: #6a4fa0; }
.fs-dash .fs-state[data-state="COMPLETED"]  { color: #3c7a4f; }
.fs-dash .fs-state[data-state="TERMINATED"] { color: var(--fs-bad); }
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
