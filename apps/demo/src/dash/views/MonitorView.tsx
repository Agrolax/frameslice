import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ChartGantt, CircleCheck, Flame, MoonStar, Snail, Zap } from 'lucide-react';
import { fmtMs } from '@frameslice/dashboard';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { cn } from '@/lib/utils';
import { BEAT_VAR, BEAT_WORD, Dot, HealthPill, KindTag, Strip, Tip, useDash } from '../bits';
import { STARVE_FRAMES, buildMonitorRows, sortRows, type Beat, type Health, type MonitorRow, type SortKey } from '../model';

const COLS: { key: SortKey; label: string; tip: string; right?: boolean }[] = [
  { key: 'job', label: 'Job', tip: 'The work, and whether it runs on the CPU or as a GPU pass' },
  { key: 'state', label: 'Status', tip: 'What it is doing now. Starving: ready but not picked for 60+ frames' },
  { key: 'priority', label: 'Priority', tip: 'Base priority, and what aging has raised it to', right: true },
  { key: 'est', label: 'Cost', tip: 'Expected time per turn (an average of recent measurements) with the bar showing its share of the budget. Below: the measured average so far', right: true },
  { key: 'share', label: 'Share', tip: 'Its share of all turns in the last 120 frames', right: true },
  { key: 'wait', label: 'Waiting', tip: 'Frames since its last turn while it had work. Below: the worst wait ever, and how often it was held back in the last 120 frames', right: true },
  { key: 'last', label: 'Last ran', tip: 'Frames since its last turn', right: true },
];

/** Hidden on a phone, where the table keeps job, status, priority and waiting. */
const NARROW = 'max-[760px]:hidden';
const PHONE_HIDE = new Set<SortKey>(['est', 'share', 'last']);

const SUMMARY: { health: Health[]; label: string; icon: typeof Zap; cls: string }[] = [
  { health: ['running'], label: 'On the GPU', icon: Zap, cls: 'text-ran' },
  { health: ['ok'], label: 'Ready', icon: CircleCheck, cls: 'text-ready' },
  { health: ['idle'], label: 'No work', icon: MoonStar, cls: 'text-idle' },
  { health: ['slow'], label: 'Held back', icon: Snail, cls: 'text-held' },
  { health: ['starving'], label: 'Starving', icon: Flame, cls: 'text-starve' },
];

export function MonitorView() {
  const store = useDash();
  const { sched, opts } = store;
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'state', desc: false });
  const rows = useMemo(
    () => buildMonitorRows(sched.getJobs(), sched.getTrace(), { labels: opts.labels, kinds: opts.kinds, budgetMs: sched.frameBudgetMs }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [store.version],
  );
  const shown = sortRows(rows, sort.key, sort.desc);
  const totalMs = rows.reduce((a, r) => a + r.totalMs, 0);

  const open = (r: MonitorRow) => {
    store.selectedJob = r.id;
    store.go('timeline');
  };

  return (
    <div className="grid gap-6">
      <div className="grid grid-cols-[repeat(auto-fit,minmax(120px,1fr))] gap-2">
        {SUMMARY.map(s => {
          const n = rows.filter(r => !r.mandatory && s.health.includes(r.health)).length;
          const Icon = s.icon;
          return (
            <div key={s.label} className={cn('rounded-[4px] border bg-card px-4 py-2', n === 0 && 'opacity-60')}>
              <div className={cn('flex items-center gap-2 text-[13px] font-medium', s.cls)}>
                <Icon className="size-4" aria-hidden />
                {s.label}
              </div>
              <div className="num font-display text-[26px] leading-tight font-semibold">{n}</div>
            </div>
          );
        })}
        <div className="rounded-[4px] border bg-card px-4 py-2">
          <div className="text-[13px] font-medium text-muted-foreground">GPU time so far</div>
          <div className="num font-display text-[26px] leading-tight font-semibold">
            {/* A broken GPU timer can report a huge number; show nothing rather than garbage. */}
            {!Number.isFinite(totalMs) || totalMs > 1e9 ? '–' : totalMs >= 1000 ? (totalMs / 1000).toFixed(1) : totalMs.toFixed(0)}
            {Number.isFinite(totalMs) && totalMs <= 1e9 && (
              <span className="ml-1 text-[13px] font-normal text-muted-foreground">{totalMs >= 1000 ? 's' : 'ms'}</span>
            )}
          </div>
        </div>
      </div>

      <div className="overflow-hidden rounded-[4px] border bg-card">
        <Table className="text-[14px]">
          <TableHeader className="bg-muted/60">
            <TableRow className="hover:bg-transparent">
              {COLS.map(c => (
                <TableHead key={c.key} className={cn('px-4 max-[760px]:px-2', c.right && 'text-right', PHONE_HIDE.has(c.key) && NARROW)} aria-sort={sort.key === c.key ? (sort.desc ? 'descending' : 'ascending') : undefined}>
                  <Tip text={c.tip}>
                    <button
                      type="button"
                      onClick={() => setSort(s => ({ key: c.key, desc: s.key === c.key ? !s.desc : c.key !== 'job' && c.key !== 'state' }))}
                      className={cn('inline-flex items-center gap-1 rounded font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring', c.right && 'flex-row-reverse')}
                    >
                      {c.label}
                      {sort.key === c.key && (sort.desc ? <ArrowDown className="size-3.5" /> : <ArrowUp className="size-3.5" />)}
                    </button>
                  </Tip>
                </TableHead>
              ))}
              <TableHead className={cn('px-4 max-[760px]:px-2', NARROW)}>
                <Tip text={`Last 32 frames, oldest left. Tall = ran, orange = held back, purple = nothing to do`}>
                  <span>Activity</span>
                </Tip>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map(r => (
              <TableRow
                key={r.id}
                tabIndex={0}
                onClick={() => open(r)}
                onKeyDown={e => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), open(r))}
                className={cn('cursor-pointer outline-none focus-visible:bg-primary/10', r.health === 'starving' && 'bg-starve/6')}
                aria-label={`${r.label}: open its timeline`}
              >
                <TableCell className="px-4 max-[760px]:px-2">
                  <div className="flex items-center gap-2">
                    <Dot color={r.color} />
                    <span className={cn('font-medium', r.mandatory && 'text-muted-foreground')}>{r.label}</span>
                    <span className={NARROW}>
                      <KindTag kind={r.kind} />
                    </span>
                  </div>
                </TableCell>
                <TableCell className="px-4 max-[760px]:px-2">{r.mandatory ? <span className="text-xs text-muted-foreground">every frame</span> : <HealthPill health={r.health} />}</TableCell>
                <TableCell className="num px-4 max-[760px]:px-2 text-right">
                  {r.mandatory ? (
                    '–'
                  ) : r.effectivePriority > r.basePriority + 0.05 ? (
                    <span>
                      {r.basePriority} <span className="text-muted-foreground">to</span> <b className="font-semibold text-ran">{r.effectivePriority.toFixed(1)}</b>
                    </span>
                  ) : (
                    r.basePriority
                  )}
                </TableCell>
                <TableCell className={cn('num px-4 max-[760px]:px-2 text-right', NARROW)}>
                  <div className="flex items-center justify-end gap-2">
                    <span className="h-1.5 w-10 overflow-hidden rounded-full bg-muted" aria-hidden>
                      <span className={cn('block h-full rounded-full', r.budgetPct > 50 ? 'bg-held' : 'bg-pine/70')} style={{ width: `${Math.min(100, r.budgetPct)}%` }} />
                    </span>
                    {fmtMs(r.estMs)} ms
                  </div>
                  <div className="text-[12px] text-muted-foreground">measured {r.avgMs === null ? '–' : fmtMs(r.avgMs)}</div>
                </TableCell>
                <TableCell className={cn('num px-4 max-[760px]:px-2 text-right', NARROW)}>{r.mandatory ? '–' : `${r.sharePct.toFixed(0)}%`}</TableCell>
                <TableCell className="num px-4 max-[760px]:px-2 text-right">
                  <div className={cn(r.waitNow >= STARVE_FRAMES && 'font-semibold text-starve')}>{r.mandatory ? '–' : `${r.waitNow} f`}</div>
                  {!r.mandatory && (
                    <div className={cn('text-[12px] text-muted-foreground', NARROW)}>
                      worst {r.worstWait}
                      {r.held > 0 && <span className="text-held">, held {r.held}</span>}
                    </div>
                  )}
                </TableCell>
                <TableCell className={cn('num px-4 max-[760px]:px-2 text-right text-muted-foreground', NARROW)}>
                  {r.lastRanAgo === null ? 'never' : r.lastRanAgo === 0 ? 'now' : `${r.lastRanAgo} f ago`}
                </TableCell>
                <TableCell className={cn('px-4 max-[760px]:px-2', NARROW)}>
                  <Strip beats={r.spark.slice(-32)} cell={3} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-[13px] text-muted-foreground">
        <span className="inline-flex items-center gap-2">
          <ChartGantt className="size-4" aria-hidden /> Click a job to see its whole timeline
        </span>
        {(['ran', 'held', 'idle', 'busy'] as Beat[]).map(b => (
          <span key={b} className="inline-flex items-center gap-2">
            <span className="inline-block h-3 w-1.5 rounded-[1px]" style={{ background: BEAT_VAR[b] }} />
            {BEAT_WORD[b]}
          </span>
        ))}
      </div>
    </div>
  );
}
