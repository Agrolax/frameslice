/** Canvas renderer for the Gantt chart. Layout math is pure; drawing needs a 2D context. */
import { fmtMs, jobColor, type GanttModel } from './model';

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
const ROW_H = 20;
const STRIP_H = 66;
const GAP = 12;
const AXIS_H = 20;

export function ganttLayout(width: number, rowCount: number, window: number): GanttLayout {
  const w = Math.max(160, Math.floor(width));
  const labelW = Math.round(Math.min(132, Math.max(72, w * 0.22)));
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

const INK = '#1c2129';
const INK_2 = '#4d5562';
const INK_3 = '#7b8390';
const LINE = '#e6e2d8';
const ROW_ALT = '#faf8f3';
const ABSENT = '#efece4';
const DEFERRED = 'rgba(244, 190, 80, 0.32)';
const ACTUAL = '#5b8fd9';
const MISS = '#d9483b';
const BUDGET = '#b42323';
const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif';

let hatch: CanvasPattern | null = null;
function blockedPattern(ctx: CanvasRenderingContext2D): CanvasPattern | string {
  if (hatch) return hatch;
  const doc = ctx.canvas.ownerDocument;
  if (!doc) return '#f4c98a';
  const c = doc.createElement('canvas');
  c.width = c.height = 6;
  const g = c.getContext('2d');
  if (!g) return '#f4c98a';
  g.fillStyle = '#fbe9cf';
  g.fillRect(0, 0, 6, 6);
  g.strokeStyle = '#d98b1c';
  g.lineWidth = 1.6;
  g.beginPath();
  g.moveTo(-1, 7);
  g.lineTo(7, -1);
  g.moveTo(-1, 1);
  g.lineTo(1, -1);
  g.moveTo(5, 7);
  g.lineTo(7, 5);
  g.stroke();
  hatch = ctx.createPattern(c, 'repeat');
  return hatch ?? '#f4c98a';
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

export function drawGantt(ctx: CanvasRenderingContext2D, model: GanttModel, L: GanttLayout): void {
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
  ctx.font = `600 13px ${FONT}`;
  rows.forEach((row, r) => {
    const y = L.rowsY + r * L.rowH;
    if (r % 2 === 1) {
      ctx.fillStyle = ROW_ALT;
      ctx.fillRect(L.plotX, y, L.plotW, L.rowH);
    }
    ctx.fillStyle = jobColor(row.id);
    ctx.beginPath();
    ctx.arc(PAD + 5, y + L.rowH / 2, 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = row.mandatory ? INK_2 : INK;
    ctx.fillText(ellipsize(ctx, row.name, L.labelW - 20), PAD + 15, y + L.rowH / 2 + 0.5);
  });
  if (rows.length === 0) {
    ctx.fillStyle = INK_3;
    ctx.font = `13px ${FONT}`;
    ctx.fillText('No jobs registered', L.plotX + 6, L.rowsY + L.rowH / 2);
  }

  // Deferred frames: a band through rows and strip.
  ctx.fillStyle = DEFERRED;
  for (let c = 0; c < n; c++) {
    if (!columns[c]!.deferred) continue;
    ctx.fillRect(x0 + c * cw, L.rowsY, cwFill, L.axisY - L.rowsY);
  }

  // Tick gridlines behind the cells.
  ctx.strokeStyle = LINE;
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
    const color = jobColor(row.id);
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
          ctx.fillStyle = blockedPattern(ctx);
          ctx.fillRect(x, y + 1, cwFill, h - 2);
          break;
        case 'absent':
          ctx.fillStyle = ABSENT;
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
  ctx.strokeStyle = LINE;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(L.plotX, sy + 0.5);
  ctx.lineTo(plotRight, sy + 0.5);
  ctx.moveTo(L.plotX, sy + sh + 0.5);
  ctx.lineTo(plotRight, sy + sh + 0.5);
  ctx.stroke();

  ctx.fillStyle = INK_2;
  ctx.font = `600 12px ${FONT}`;
  ctx.textAlign = 'left';
  ctx.fillText('Batch ms', PAD, sy + 8);
  ctx.fillStyle = INK_3;
  ctx.font = `12px ${FONT}`;
  ctx.textAlign = 'right';
  ctx.fillText(`${fmtNum0(model.scaleMs)} ms`, L.plotX - 6, sy + 8);
  ctx.fillText('0', L.plotX - 6, sy + sh - 4);
  ctx.textAlign = 'left';

  const barW = Math.max(1, cw - (cw > 4 ? 1 : 0));
  for (let c = 0; c < n; c++) {
    const col = columns[c]!;
    if (col.actualMs === null) continue;
    const top = yOf(col.actualMs);
    ctx.fillStyle = col.miss ? MISS : ACTUAL;
    ctx.fillRect(x0 + c * cw, top, barW, sy + sh - top);
  }

  // Predicted: step line.
  ctx.strokeStyle = INK;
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
    ctx.strokeStyle = BUDGET;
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
    ctx.font = `600 12px ${FONT}`;
    const label = `budget ${fmtMs(last.budgetMs)} ms`;
    const tw = ctx.measureText(label).width;
    const ly = Math.max(sy + 8, yOf(last.budgetMs) - 9);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.fillRect(plotRight - tw - 8, ly - 8, tw + 6, 16);
    ctx.fillStyle = BUDGET;
    ctx.textAlign = 'right';
    ctx.fillText(label, plotRight - 5, ly);
    ctx.textAlign = 'left';
  }

  // Axis: frame numbers, with a mark under deferred frames.
  ctx.font = `12px ${FONT}`;
  ctx.fillStyle = INK_3;
  ctx.textAlign = 'center';
  ctx.strokeStyle = LINE;
  ctx.lineWidth = 1;
  for (let c = 0; c < n; c++) {
    const col = columns[c]!;
    const x = x0 + c * cw;
    if (col.deferred) {
      ctx.fillStyle = '#d98b1c';
      ctx.beginPath();
      ctx.moveTo(x + cw / 2, L.axisY);
      ctx.lineTo(x + cw / 2 - 3.5, L.axisY + 6);
      ctx.lineTo(x + cw / 2 + 3.5, L.axisY + 6);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = INK_3;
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
