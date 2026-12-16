import { useEffect, useMemo, useRef, useState } from 'react';
import { Ban, CircleCheck, Eye, Footprints, Lock, MoonStar, Radio, Send, Snail, Timer, Zap } from 'lucide-react';
import type { DecisionOutcome, State } from '@frameslice/core';
import {
  GANTT_WINDOWS,
  buildGanttModel,
  drawGantt,
  explainDecision,
  fmtMs,
  ganttLayout,
  hitTest,
  inspectFrame,
  type GanttModel,
  type GanttTheme,
} from '@frameslice/dashboard';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { cn } from '@/lib/utils';
import { BEAT_VAR, BEAT_WORD, Dot, H, HealthPill, KindTag, Tip, useDash } from '../bits';
import { buildJobStory, buildMonitorRows, jobBeats, type Beat, type TraceEntry } from '../model';

const THEME: Partial<GanttTheme> = {
  INK: '#1c2b29',
  INK_2: '#3f4e49',
  INK_3: '#5b6a64',
  LINE: '#dfe6da',
  ROW_ALT: '#f6f8f3',
  ABSENT: '#e3e9df',
  DEFERRED: 'rgba(139, 108, 201, 0.16)',
  SKIP: '#e8743f',
  SKIP_FILL: 'rgba(232, 116, 63, 0.16)',
  WAIT: 'rgba(232, 116, 63, 0.3)',
  IDLE: '#c9c0de',
  ACTUAL: '#3e8ed0',
  MISS: '#c8352b',
  BUDGET: '#c8352b',
  FONT: '"IBM Plex Sans", system-ui, sans-serif',
  HOVER: 'rgba(28, 43, 41, 0.07)',
  SELECTED: 'rgba(245, 165, 36, 0.22)',
  SELECTED_LINE: '#c77d0a',
  DEFER_MARK: '#8b6cc9',
  HATCH_BG: '#efeaf8',
  HATCH_LINE: '#8b6cc9',
};

const FAST_MS = 66;
const CALM_MS = 330;

export function TimelineView() {
  const store = useDash();
  return (
    <div className="grid gap-6">
      <Gantt />
      <div className="grid gap-6 min-[1300px]:grid-cols-2">
        <JobTrace />
        <FrameInspector />
      </div>
      {store.selectedJob === null && <span className="sr-only">Pick a job to see its trace</span>}
    </div>
  );
}

// ---------------------------------------------------------------------------

function Gantt() {
  const store = useDash();
  const { sched, control, opts } = store;
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const modelRef = useRef<GanttModel | null>(null);
  const [width, setWidth] = useState(800);
  const [hover, setHover] = useState<{ c: number; r: number | null; x: number; y: number } | null>(null);
  const hoverRef = useRef<number | null>(null);
  hoverRef.current = hover?.c ?? null;

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  // Draws on its own clock, so the canvas stays smooth while React redraws less often.
  useEffect(() => {
    const draw = () => {
      const cv = canvas.current;
      if (!cv) return;
      const t0 = performance.now();
      const model = buildGanttModel(sched.getTrace(), sched.getJobs(), store.window, store.log, { labels: opts.labels });
      modelRef.current = model;
      const L = ganttLayout(width, model.rows.length, model.window);
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      if (cv.width !== Math.round(L.width * dpr) || cv.height !== Math.round(L.height * dpr)) {
        cv.width = Math.round(L.width * dpr);
        cv.height = Math.round(L.height * dpr);
        cv.style.height = `${L.height}px`;
      }
      const ctx = cv.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const sel = store.selectedFrame === null ? null : model.columns.findIndex(c => c.frame === store.selectedFrame);
      drawGantt(ctx, model, L, { hover: hoverRef.current, selected: sel !== null && sel >= 0 ? sel : null }, THEME);
      store.addWork(performance.now() - t0);
    };
    draw();
    if (store.paused) return;
    const id = setInterval(draw, store.calm ? CALM_MS : FAST_MS);
    return () => clearInterval(id);
    // Paused: redraw when something changes (a step, a selection, the hover).
  }, [store, sched, opts.labels, width, store.paused, store.calm, store.window, store.paused ? store.version : 0, store.paused ? hover?.c : 0]);

  const locate = (e: React.PointerEvent | React.MouseEvent) => {
    const model = modelRef.current;
    const cv = canvas.current;
    if (!model || !cv) return null;
    const rect = cv.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const L = ganttLayout(width, model.rows.length, model.window);
    const hit = hitTest(L, model, x, y);
    return hit ? { ...hit, x, y, model } : null;
  };

  const tipText = (() => {
    const model = modelRef.current;
    if (!hover || !model) return null;
    const col = model.columns[hover.c];
    if (!col) return null;
    const row = hover.r === null ? null : model.rows[hover.r];
    const d = row?.outcomes[hover.c] ?? null;
    const e = d ? explainDecision(d, sched.policy.name, col.budgetMs) : null;
    return { col, row, e };
  })();

  return (
    <section aria-label="Timeline of every job">
      <H
        icon={Footprints}
        aside={
          <div className="flex flex-wrap items-center gap-3">
            <ToggleGroup type="single" value={String(store.window)} onValueChange={v => v && store.set('window', Number(v))} aria-label="Frames shown">
              {GANTT_WINDOWS.map(w => (
                <ToggleGroupItem key={w} value={String(w)} className="h-7 px-2 text-xs">
                  {w}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            <div className="flex items-center gap-1.5">
              <Switch id="calm" checked={store.calm} onCheckedChange={v => store.set('calm', v)} />
              <Label htmlFor="calm" className="text-[13px] font-normal text-muted-foreground">
                Calm
              </Label>
            </div>
            {store.selectedFrame !== null && (
              <Button size="sm" variant="outline" onClick={() => ((store.selectedFrame = null), control.setPaused(false))}>
                <Radio />
                Back to live
              </Button>
            )}
          </div>
        }
      >
        Every job, frame by frame
      </H>
      <div ref={wrap} className="relative rounded-2xl border bg-card p-2 shadow-xs">
        <canvas
          ref={canvas}
          className="block w-full cursor-crosshair"
          role="img"
          aria-label="Gantt chart: one lane per job, one column per frame. Click a frame to inspect it."
          onPointerMove={e => {
            const h = locate(e);
            setHover(h ? { c: h.column, r: h.row, x: h.x, y: h.y } : null);
          }}
          onPointerLeave={() => setHover(null)}
          onClick={e => {
            const h = locate(e);
            if (!h) return;
            const col = h.model.columns[h.column];
            if (col) control.selectFrame(col.frame);
            const row = h.row === null ? null : h.model.rows[h.row];
            if (row) store.set('selectedJob', row.id);
          }}
        />
        {hover && tipText && (
          <div
            className="pointer-events-none absolute z-10 max-w-72 rounded-lg bg-foreground px-3 py-2 text-[13px] text-background shadow-lg"
            style={{ left: Math.min(hover.x + 16, width - 280), top: hover.y + 16 }}
          >
            <div className="font-semibold">
              Frame {tipText.col.frame}
              {tipText.row && ` · ${tipText.row.label ?? tipText.row.name}`}
            </div>
            {tipText.e ? (
              <div className="mt-0.5 opacity-90">
                <b>{tipText.e.word}.</b> {tipText.e.reason}
              </div>
            ) : (
              <div className="mt-0.5 opacity-90">
                Planned {fmtMs(tipText.col.predictedMs)} ms, measured {tipText.col.actualMs === null ? 'not yet' : `${fmtMs(tipText.col.actualMs)} ms`}, budget {fmtMs(tipText.col.budgetMs)} ms.
              </div>
            )}
            <div className="mt-1 text-[11.5px] opacity-70">Click to inspect this frame</div>
          </div>
        )}
      </div>
      <Legend />
    </section>
  );
}

function Legend() {
  const items: [string, React.ReactNode][] = [
    ['ran (in the job’s colour)', <span className="inline-block h-3 w-4 rounded-[2px] bg-[linear-gradient(90deg,#c08a52,#6fa8dc,#b07fc9)]" />],
    ['did not fit the budget', <span className="inline-block h-3 w-4 rounded-[2px] border-y-2 border-held bg-held/15" />],
    ['ready, waited', <span className="inline-block h-2 w-4 rounded-[2px] bg-held/30" />],
    ['nothing to do', <span className="inline-block h-[2px] w-4 bg-[#c9c0de]" />],
    ['still on the GPU', <span className="inline-block h-2 w-4 rounded-[2px] bg-pine/25" />],
    ['measured time', <span className="inline-block h-3 w-1.5 bg-ready" />],
    ['over budget', <span className="inline-block h-3 w-1.5 bg-starve" />],
    ['budget', <span className="inline-block w-4 border-t-2 border-dashed border-starve" />],
  ];
  return (
    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-muted-foreground">
      {items.map(([t, s]) => (
        <span key={t} className="inline-flex items-center gap-1.5">
          {s}
          {t}
        </span>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------

const OUTCOME: Record<DecisionOutcome, { word: string; icon: typeof Zap; cls: string }> = {
  ran: { word: 'Ran', icon: Zap, cls: 'text-ran' },
  'too-big': { word: 'Did not fit the budget', icon: Ban, cls: 'text-held' },
  'behind-miss': { word: 'Stuck behind a job that did not fit', icon: Snail, cls: 'text-held' },
  'not-picked': { word: 'Ready, not picked', icon: Snail, cls: 'text-held' },
  'no-work': { word: 'Nothing to do', icon: MoonStar, cls: 'text-idle' },
  'waiting-deps': { word: 'Waited for a job it reads', icon: Timer, cls: 'text-held' },
  'waiting-lock': { word: 'Stuck waiting for a lock', icon: Lock, cls: 'text-starve' },
  'in-flight': { word: 'Still on the GPU', icon: Send, cls: 'text-ran' },
  deferred: { word: 'Frame skipped, GPU busy', icon: Timer, cls: 'text-idle' },
};

const STATE_WORD: Record<State, string> = {
  NEW: 'registered',
  READY: 'ready',
  BLOCKED: 'waiting',
  SUBMITTED: 'sent to the GPU',
  COMPLETED: 'finished a turn',
  TERMINATED: 'removed',
};

function JobTrace() {
  const store = useDash();
  const { sched, opts } = store;
  const jobs = sched.getJobs();
  const rows = useMemo(
    () => buildMonitorRows(jobs, sched.getTrace(), { labels: opts.labels, kinds: opts.kinds }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [store.version],
  );
  const pick = store.selectedJob ?? rows.find(r => r.health === 'starving')?.id ?? rows.find(r => !r.mandatory)?.id ?? null;
  const row = rows.find(r => r.id === pick) ?? null;
  const trace = sched.getTrace();
  const lane = useMemo(() => (pick === null ? [] : jobBeats(pick, trace, 240)), [pick, store.version]); // eslint-disable-line react-hooks/exhaustive-deps
  const story = useMemo(() => (pick === null ? [] : buildJobStory(pick, trace, store.events, 480, 40)), [pick, store.version]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <section aria-label="One job's trace" className="min-w-0">
      <H icon={Eye}>Trace one job</H>
      <div className="mb-3 flex flex-wrap gap-1.5" role="radiogroup" aria-label="Job to trace">
        {rows.map(r => (
          <button
            key={r.id}
            type="button"
            role="radio"
            aria-checked={r.id === pick}
            onClick={() => store.set('selectedJob', r.id)}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[13px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring',
              r.id === pick ? 'border-primary bg-primary/15' : 'bg-card hover:bg-accent',
            )}
          >
            <Dot color={r.color} className="size-2" />
            {r.label}
            {r.health === 'starving' && <span className="size-1.5 rounded-full bg-starve" aria-label="starving" />}
          </button>
        ))}
      </div>
      {row && (
        <div className="rounded-2xl border bg-card p-4 shadow-xs">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Dot color={row.color} className="size-3" />
            <span className="font-display text-xl font-semibold">{row.label}</span>
            <KindTag kind={row.kind} />
            {!row.mandatory && <HealthPill health={row.health} />}
          </div>
          <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 text-[13.5px] sm:grid-cols-4">
            <Stat k="Turns" v={String(row.served)} />
            <Stat k="Measured" v={row.avgMs === null ? '–' : `${fmtMs(row.avgMs)} ms`} />
            <Stat k="Waiting now" v={`${row.waitNow} f`} />
            <Stat k="Worst wait" v={`${row.worstWait} f`} />
          </dl>
          {opts.effects?.[row.name] && (
            <p className="mt-3 rounded-lg bg-muted/70 px-3 py-2 text-[13.5px]">
              <b className="font-semibold">When it does not run:</b> {opts.effects[row.name]}.
            </p>
          )}
          <div className="mt-4">
            <div className="mb-1 flex justify-between text-[12px] text-muted-foreground">
              <span>{lane.length ? `frame ${lane[0]!.frame}` : ''}</span>
              <span>now</span>
            </div>
            <div className="flex h-6 items-end gap-px" aria-hidden>
              {lane.map(b => (
                <span
                  key={b.frame}
                  className="min-w-px flex-1 rounded-[1px]"
                  style={{ height: beatH(b.beat), background: b.beat === 'ran' ? row.color : BEAT_VAR[b.beat] }}
                />
              ))}
            </div>
            <div className="mt-1.5 flex flex-wrap gap-x-3 text-[12px] text-muted-foreground">
              {(['ran', 'held', 'idle', 'busy'] as Beat[]).map(b => (
                <span key={b} className="inline-flex items-center gap-1">
                  <span className="inline-block h-2.5 w-1.5 rounded-[1px]" style={{ background: b === 'ran' ? row.color : BEAT_VAR[b] }} />
                  {BEAT_WORD[b]}
                </span>
              ))}
            </div>
          </div>
          <ol className="mt-4 grid max-h-[380px] gap-0.5 overflow-y-auto pr-1 text-[13.5px]" aria-label="What happened, newest first">
            {story.map((e, i) => (
              <StoryLine key={`${e.kind}-${e.frame}-${i}`} e={e} onFrame={f => store.control.selectFrame(f)} />
            ))}
            {story.length === 0 && <li className="text-muted-foreground">Nothing recorded yet.</li>}
          </ol>
        </div>
      )}
    </section>
  );
}

function beatH(b: Beat): number {
  return b === 'ran' ? 24 : b === 'held' || b === 'waited' ? 15 : b === 'busy' ? 10 : 4;
}

function Stat({ k, v }: { k: string; v: string }) {
  return (
    <div>
      <dt className="text-[12px] text-muted-foreground">{k}</dt>
      <dd className="num font-display text-lg font-semibold">{v}</dd>
    </div>
  );
}

function StoryLine({ e, onFrame }: { e: TraceEntry; onFrame(f: number): void }) {
  const when = (
    <button type="button" onClick={() => onFrame(e.until)} className="num w-[92px] shrink-0 text-left text-[12.5px] text-muted-foreground hover:text-foreground hover:underline">
      {e.count > 1 ? `${e.frame}–${e.until}` : `frame ${e.frame}`}
    </button>
  );
  if (e.kind === 'state') {
    return (
      <li className="flex items-center gap-2 rounded-md px-1.5 py-0.5 text-muted-foreground">
        {when}
        <CircleCheck className="size-3.5 shrink-0 opacity-60" aria-hidden />
        <span>
          {STATE_WORD[e.from!]} <span aria-hidden>→</span> <b className="font-medium text-foreground">{STATE_WORD[e.to!]}</b>
        </span>
      </li>
    );
  }
  const o = OUTCOME[e.outcome!];
  const Icon = o.icon;
  return (
    <li className="flex items-center gap-2 rounded-md px-1.5 py-1 hover:bg-muted/60">
      {when}
      <Icon className={cn('size-4 shrink-0', o.cls)} aria-hidden />
      <span>
        {o.word}
        {e.count > 1 && <span className="text-muted-foreground"> · {e.count} frames in a row</span>}
      </span>
    </li>
  );
}

// ---------------------------------------------------------------------------

function FrameInspector() {
  const store = useDash();
  const { sched, opts } = store;
  const trace = sched.getTrace();
  const rec =
    store.selectedFrame !== null
      ? trace.find(r => r.frame === store.selectedFrame)
      : [...trace.slice(-6)].reverse().find(r => r.actualMs !== null) ?? trace[trace.length - 1];
  if (!rec) return null;
  const ins = inspectFrame(rec, sched.getJobs(), sched.policy.name, opts.labels ?? {});
  const total = Math.max(ins.budgetMs, ins.plannedMs, ins.actualMs ?? 0);
  return (
    <section aria-label="One frame, inspected" className="min-w-0">
      <H icon={Timer} aside={store.selectedFrame === null ? 'Newest finished frame. Click the chart to pick another.' : 'Picked from the chart'}>
        Frame {rec.frame}
      </H>
      <div className="rounded-2xl border bg-card p-4 shadow-xs">
        <p className="text-[15px] font-medium">{ins.headline}</p>
        <div className="mt-3">
          <div className="relative flex h-6 overflow-hidden rounded-md bg-muted" aria-label={`Planned ${fmtMs(ins.plannedMs)} ms of a ${fmtMs(ins.budgetMs)} ms budget`}>
            {ins.segments.map((s, i) => (
              <Tip key={i} text={`${s.label}: ${fmtMs(s.ms)} ms`}>
                <span className="h-full border-r border-white/70" style={{ width: `${(100 * s.ms) / total}%`, background: s.color }} />
              </Tip>
            ))}
            <span className="absolute inset-y-0 w-0.5 bg-starve" style={{ left: `${(100 * ins.budgetMs) / total}%` }} aria-hidden />
          </div>
          <div className="mt-1 flex justify-between text-[12.5px] text-muted-foreground">
            <span>
              planned <b className="num text-foreground">{fmtMs(ins.plannedMs)} ms</b>
              {ins.actualMs !== null && (
                <>
                  , measured <b className={cn('num', ins.actualMs > ins.budgetMs ? 'text-starve' : 'text-foreground')}>{fmtMs(ins.actualMs)} ms</b>
                </>
              )}
            </span>
            <span className="text-starve">budget {fmtMs(ins.budgetMs)} ms</span>
          </div>
        </div>
        <ul className="mt-4 grid gap-1">
          {ins.rows.map(r => {
            const v = r.explained.verdict;
            const Icon = v === 'ran' ? Zap : v === 'skipped' || v === 'waited' ? Snail : v === 'idle' ? MoonStar : Send;
            const cls = v === 'ran' ? 'text-ran' : v === 'skipped' || v === 'waited' ? 'text-held' : v === 'idle' ? 'text-idle' : 'text-muted-foreground';
            return (
              <li key={r.id} className="grid grid-cols-[18px_minmax(110px,150px)_1fr] items-start gap-2 rounded-md px-1 py-1 text-[13.5px] hover:bg-muted/50">
                <Icon className={cn('mt-0.5 size-4', cls)} aria-hidden />
                <span className="flex items-center gap-1.5 font-medium">
                  <Dot color={r.color} className="size-2" />
                  {r.label}
                  {r.order !== null && <span className="text-[11.5px] font-normal text-muted-foreground">#{r.order}</span>}
                </span>
                <span>
                  <b className={cn('font-semibold', cls)}>{r.explained.word}.</b> <span className="text-muted-foreground">{r.explained.reason}</span>
                </span>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}

