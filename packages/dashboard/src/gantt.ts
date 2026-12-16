/** Canvas renderer for the Gantt chart. Layout math is pure; drawing needs a 2D context. */
import { fmtMs, type GanttModel } from './model';

export interface GanttLayout {
  width: number;
  height: number;
  labelW: number;
  plotX: number;
  plotW: number;
  cellW: number;
  rowsY: number;
  rowH: number;
  stripY: number;
  stripH: number;
  axisY: number;
  /** Frames between axis ticks. */
  tickEvery: number;
}

const PAD = 4;
const ROW_H = 26;
const STRIP_H = 70;
const GAP = 12;
const AXIS_H = 22;

export function ganttLayout(width: number, rowCount: number, window: number): GanttLayout {
  const w = Math.max(160, Math.floor(width));
  const labelW = Math.round(Math.min(168, Math.max(96, w * 0.26)));
  const plotX = labelW + PAD;
  const plotW = Math.max(40, w - plotX - PAD);
  const cellW = plotW / Math.max(1, window);
  const rowsY = PAD;
  const rowsH = Math.max(1, rowCount) * ROW_H;
  const stripY = rowsY + rowsH + GAP;
  const axisY = stripY + STRIP_H + 4;
  const height = axisY + AXIS_H;
  let tickEvery = 5;
  for (const s of [5, 10, 20, 30, 60, 120, 240]) {
    tickEvery = s;
    if (s * cellW >= 46) break;
  }
  return { width: w, height, labelW, plotX, plotW, cellW, rowsY, rowH: ROW_H, stripY, stripH: STRIP_H, axisY, tickEvery };
}

/** x of column c (0 = oldest shown) when the newest frame sits at the right edge. */
export function columnX(layout: GanttLayout, model: GanttModel, c: number): number {
  return layout.plotX + (model.window - model.columns.length + c) * layout.cellW;
}

/** Which column (and lane, if any) lies under a point, for hover and click. */
export function hitTest(L: GanttLayout, model: GanttModel, x: number, y: number): { column: number; row: number | null } | null {
  const n = model.columns.length;
  if (n === 0 || x < L.plotX || x > L.plotX + L.plotW || y < L.rowsY || y > L.axisY + 22) return null;
  const c = Math.floor((x - columnX(L, model, 0)) / L.cellW);
  if (c < 0 || c >= n) return null;
  const r = Math.floor((y - L.rowsY) / L.rowH);
  return { column: c, row: r >= 0 && r < model.rows.length ? r : null };
}

/** Columns to mark: the one under the pointer and the one picked for the inspector. */
export interface GanttMarks {
  hover?: number | null;
  selected?: number | null;
}


/** Colours and font of the chart. Hosts with their own look pass a partial override. */
export const GANTT_THEME = {
  INK: '#2b2620',
  INK_2: '#5a5148',
  INK_3: '#8a7f73',
  LINE: '#ece4d6',
  ROW_ALT: '#fbf6ee',
  ABSENT: '#f1eade',
  DEFERRED: 'rgba(244, 190, 80, 0.32)',
  SKIP: '#d4553a',
  SKIP_FILL: 'rgba(212, 85, 58, 0.16)',
  WAIT: 'rgba(217, 139, 28, 0.28)',
  IDLE: '#d9d0c2',
  ACTUAL: '#6b93cf',
  MISS: '#c9533c',
  BUDGET: '#b33a24',
  FONT: 'system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif',
  HOVER: 'rgba(43, 38, 32, 0.07)',
  SELECTED: 'rgba(255, 196, 64, 0.18)',
  SELECTED_LINE: '#c98a12',
  DEFER_MARK: '#d98b1c',
  HATCH_BG: '#fbe9cf',
  HATCH_LINE: '#d98b1c',
  LABEL_BG: 'rgba(255, 255, 255, 0.85)',
};
export type GanttTheme = typeof GANTT_THEME;

const hatches = new Map<string, CanvasPattern>();
function blockedPattern(ctx: CanvasRenderingContext2D, T: GanttTheme): CanvasPattern | string {
  const key = T.HATCH_BG + T.HATCH_LINE;
  const hatch = hatches.get(key);
  if (hatch) return hatch;
  const doc = ctx.canvas.ownerDocument;
  if (!doc) return '#f4c98a';
  const c = doc.createElement('canvas');
  c.width = c.height = 6;
  const g = c.getContext('2d');
  if (!g) return '#f4c98a';
  g.fillStyle = T.HATCH_BG;
  g.fillRect(0, 0, 6, 6);
  g.strokeStyle = T.HATCH_LINE;
  g.lineWidth = 1.6;
  g.beginPath();
  g.moveTo(-1, 7);
  g.lineTo(7, -1);
  g.moveTo(-1, 1);
  g.lineTo(1, -1);
  g.moveTo(5, 7);
  g.lineTo(7, 5);
  g.stroke();
  const made = ctx.createPattern(c, 'repeat');
  if (made) hatches.set(key, made);
  return made ?? '#f4c98a';
}

function withAlpha(hex: string, a: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

function ellipsize(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
  if (ctx.measureText(text).width <= maxW) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(t + '…').width > maxW) t = t.slice(0, -1);
  return t + '…';
}

export function drawGantt(ctx: CanvasRenderingContext2D, model: GanttModel, L: GanttLayout, marks: GanttMarks = {}, theme: Partial<GanttTheme> = {}): void {
  const T: GanttTheme = { ...GANTT_THEME, ...theme };
  const { columns, rows } = model;
  const n = columns.length;
  ctx.clearRect(0, 0, L.width, L.height);
  ctx.textBaseline = 'middle';

  const x0 = columnX(L, model, 0);
  const plotRight = L.plotX + L.plotW;
  const cw = L.cellW;
  // Slight overlap so neighbouring cells merge into bars without seams.
  const cwFill = cw + 0.35;

  // Row backgrounds and labels.
  ctx.font = `600 13px ${T.FONT}`;
  rows.forEach((row, r) => {
    const y = L.rowsY + r * L.rowH;
    if (r % 2 === 1) {
      ctx.fillStyle = T.ROW_ALT;
      ctx.fillRect(L.plotX, y, L.plotW, L.rowH);
    }
    ctx.fillStyle = row.color;
    ctx.beginPath();
    ctx.arc(PAD + 5, y + L.rowH / 2, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = row.mandatory ? T.INK_2 : T.INK;
    ctx.font = `600 13px ${T.FONT}`;
    const main = row.label ?? row.name;
    const shown = ellipsize(ctx, main, L.labelW - 20);
    ctx.fillText(shown, PAD + 15, y + L.rowH / 2 + 0.5);
    if (row.label && row.label !== row.name) {
      const used = ctx.measureText(shown).width;
      ctx.font = `11px ${T.FONT}`;
      ctx.fillStyle = T.INK_3;
      const room = L.labelW - 24 - used;
      if (room > 30) ctx.fillText(ellipsize(ctx, row.name, room), PAD + 19 + used, y + L.rowH / 2 + 1);
    }
  });
  if (rows.length === 0) {
    ctx.fillStyle = T.INK_3;
    ctx.font = `13px ${T.FONT}`;
    ctx.fillText('No jobs registered', L.plotX + 6, L.rowsY + L.rowH / 2);
  }

  // Deferred frames: a band through rows and strip.
  ctx.fillStyle = T.DEFERRED;
  for (let c = 0; c < n; c++) {
    if (!columns[c]!.deferred) continue;
    ctx.fillRect(x0 + c * cw, L.rowsY, cwFill, L.axisY - L.rowsY);
  }

  // Tick gridlines behind the cells.
  ctx.strokeStyle = T.LINE;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let c = 0; c < n; c++) {
    if (columns[c]!.frame % L.tickEvery !== 0) continue;
    const gx = Math.round(x0 + c * cw) + 0.5;
    ctx.moveTo(gx, L.rowsY);
    ctx.lineTo(gx, L.rowsY + Math.max(1, rows.length) * L.rowH);
  }
  ctx.stroke();

  // Cells.
  const pad = 3;
  rows.forEach((row, r) => {
    const y = L.rowsY + r * L.rowH + pad;
    const h = L.rowH - pad * 2;
    const color = row.color;
    const soft = withAlpha(color, 0.22);
    for (let c = 0; c < n; c++) {
      const kind = row.cells[c];
      const x = x0 + c * cw;
      switch (kind) {
        case 'ran':
          ctx.fillStyle = color;
          ctx.fillRect(x, y, cwFill, h);
          break;
        case 'inflight':
          ctx.fillStyle = soft;
          ctx.fillRect(x, y + 2, cwFill, h - 4);
          break;
        case 'blocked':
          ctx.fillStyle = blockedPattern(ctx, T);
          ctx.fillRect(x, y + 1, cwFill, h - 2);
          break;
        case 'skipped':
          ctx.fillStyle = T.SKIP_FILL;
          ctx.fillRect(x, y, cwFill, h);
          ctx.fillStyle = T.SKIP;
          ctx.fillRect(x, y, cwFill, 2);
          ctx.fillRect(x, y + h - 2, cwFill, 2);
          break;
        case 'waiting':
          ctx.fillStyle = T.WAIT;
          ctx.fillRect(x, y + 3, cwFill, h - 6);
          break;
        case 'idle':
          ctx.fillStyle = T.IDLE;
          ctx.fillRect(x, y + h / 2 - 1, cwFill, 2);
          break;
        case 'absent':
          ctx.fillStyle = T.ABSENT;
          ctx.fillRect(x, y + h / 2 - 1, cwFill, 2);
          break;
        default:
          break;
      }
    }
  });

  // Strip: predicted vs actual vs budget.
  const sy = L.stripY;
  const sh = L.stripH;
  const yOf = (ms: number) => sy + sh - (Math.min(ms, model.scaleMs) / model.scaleMs) * sh;
  ctx.strokeStyle = T.LINE;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(L.plotX, sy + 0.5);
  ctx.lineTo(plotRight, sy + 0.5);
  ctx.moveTo(L.plotX, sy + sh + 0.5);
  ctx.lineTo(plotRight, sy + sh + 0.5);
  ctx.stroke();

  ctx.fillStyle = T.INK_2;
  ctx.font = `600 12px ${T.FONT}`;
  ctx.textAlign = 'left';
  ctx.fillText('Frame time', PAD, sy + 8);
  ctx.fillStyle = T.INK_3;
  ctx.font = `11px ${T.FONT}`;
  ctx.fillText('ms per batch', PAD, sy + 24);
  ctx.fillStyle = T.INK_3;
  ctx.font = `12px ${T.FONT}`;
  ctx.textAlign = 'right';
  ctx.fillText(`${fmtNum0(model.scaleMs)} ms`, L.plotX - 6, sy + 8);
  ctx.fillText('0', L.plotX - 6, sy + sh - 4);
  ctx.textAlign = 'left';

  const barW = Math.max(1, cw - (cw > 4 ? 1 : 0));
  for (let c = 0; c < n; c++) {
    const col = columns[c]!;
    if (col.actualMs === null) continue;
    const top = yOf(col.actualMs);
    ctx.fillStyle = col.miss ? T.MISS : T.ACTUAL;
    ctx.fillRect(x0 + c * cw, top, barW, sy + sh - top);
  }

  // Predicted: step line.
  ctx.strokeStyle = T.INK;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  let started = false;
  for (let c = 0; c < n; c++) {
    const col = columns[c]!;
    if (col.deferred) {
      started = false;
      continue;
    }
    const y = yOf(col.predictedMs);
    const x = x0 + c * cw;
    if (!started) {
      ctx.moveTo(x, y);
      started = true;
    } else ctx.lineTo(x, y);
    ctx.lineTo(x + cw, y);
  }
  ctx.stroke();

  // Budget: dashed step line, labelled at the right end.
  if (n > 0) {
    ctx.strokeStyle = T.BUDGET;
    ctx.lineWidth = 1.6;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    for (let c = 0; c < n; c++) {
      const y = yOf(columns[c]!.budgetMs);
      const x = x0 + c * cw;
      if (c === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
      ctx.lineTo(x + cw, y);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    const last = columns[n - 1]!;
    ctx.font = `600 12px ${T.FONT}`;
    const label = `budget ${fmtMs(last.budgetMs)} ms`;
    const tw = ctx.measureText(label).width;
    const ly = Math.max(sy + 8, yOf(last.budgetMs) - 9);
    ctx.fillStyle = T.LABEL_BG;
    ctx.fillRect(plotRight - tw - 8, ly - 8, tw + 6, 16);
    ctx.fillStyle = T.BUDGET;
    ctx.textAlign = 'right';
    ctx.fillText(label, plotRight - 5, ly);
    ctx.textAlign = 'left';
  }

  // Hover and selection marks.
  const mark = (c: number | null | undefined, fill: string, stroke: string | null) => {
    if (c === null || c === undefined || c < 0 || c >= n) return;
    const x = x0 + c * cw;
    const w = Math.max(cw, 3);
    ctx.fillStyle = fill;
    ctx.fillRect(x - (w - cw) / 2, L.rowsY, w, L.axisY - L.rowsY);
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x - (w - cw) / 2 + 0.75, L.rowsY + 0.75, w - 1.5, L.axisY - L.rowsY - 1.5);
    }
  };
  mark(marks.hover, T.HOVER, null);
  mark(marks.selected, T.SELECTED, T.SELECTED_LINE);

  // Axis: seconds before the newest frame when the frames carry times, else frame numbers.
  const newest = n > 0 ? columns[n - 1]!.timeMs : null;
  if (newest !== null && n > 1) {
    ctx.font = `12px ${T.FONT}`;
    ctx.fillStyle = T.INK_3;
    ctx.textAlign = 'center';
    const oldest = columns[0]!.timeMs ?? newest;
    const spanS = (newest - oldest) / 1000;
    const step = [0.25, 0.5, 1, 2, 5, 10].find(st => (spanS / st) * 46 <= L.plotW) ?? 10;
    let c = n - 1;
    for (let k = 0; k * step <= spanS + 1e-6; k++) {
      const want = newest - k * step * 1000;
      while (c > 0 && (columns[c]!.timeMs ?? newest) > want) c--;
      const x = x0 + (c + 0.5) * cw;
      const tx = Math.min(plotRight - 14, Math.max(L.plotX + 14, x));
      ctx.fillText(k === 0 ? 'now' : `−${step < 1 ? (k * step).toFixed(2).replace(/0$/, '') : k * step} s`, tx, L.axisY + 13);
    }
    ctx.textAlign = 'left';
    for (let i = 0; i < n; i++) {
      if (!columns[i]!.deferred) continue;
      const x = x0 + i * cw;
      ctx.fillStyle = T.DEFER_MARK;
      ctx.beginPath();
      ctx.moveTo(x + cw / 2, L.axisY);
      ctx.lineTo(x + cw / 2 - 3.5, L.axisY + 6);
      ctx.lineTo(x + cw / 2 + 3.5, L.axisY + 6);
      ctx.closePath();
      ctx.fill();
    }
    return;
  }
  ctx.font = `12px ${T.FONT}`;
  ctx.fillStyle = T.INK_3;
  ctx.textAlign = 'center';
  ctx.strokeStyle = T.LINE;
  ctx.lineWidth = 1;
  for (let c = 0; c < n; c++) {
    const col = columns[c]!;
    const x = x0 + c * cw;
    if (col.deferred) {
      ctx.fillStyle = T.DEFER_MARK;
      ctx.beginPath();
      ctx.moveTo(x + cw / 2, L.axisY);
      ctx.lineTo(x + cw / 2 - 3.5, L.axisY + 6);
      ctx.lineTo(x + cw / 2 + 3.5, L.axisY + 6);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = T.INK_3;
    }
    if (col.frame % L.tickEvery === 0) {
      const tx = Math.min(plotRight - 14, Math.max(L.plotX + 14, x));
      ctx.fillText(String(col.frame), tx, L.axisY + 13);
    }
  }
  ctx.textAlign = 'left';
}

function fmtNum0(x: number): string {
  return Number.isInteger(x) ? String(x) : x.toFixed(1);
}
