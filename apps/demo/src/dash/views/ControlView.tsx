import { useMemo, useSyncExternalStore } from 'react';
import {
  ArrowDownNarrowWide,
  ChevronsUp,
  Gauge,
  ListOrdered,
  RefreshCw,
  RotateCcw,
  Scale,
  Sparkles,
  Timer,
  TrendingUp,
  Weight,
} from 'lucide-react';
import {
  BUDGET_MAX_MS,
  BUDGET_MIN_MS,
  LOAD_MAX,
  PRESSURE_MAX,
  PRESSURE_MIN,
  buildMetricTiles,
  fmtMs,
  summarizeNow,
  type MetricTile,
} from '@frameslice/dashboard';
import { Button } from '@/components/ui/button';
import { Slider } from '@/components/ui/slider';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { H, Tip, useDash } from '../bits';
import { RoomPanel } from './RoomPanel';
import { Switch } from '@/components/ui/switch';
import { POLICY_COLOR } from './SimulationView';
import type { LabStore } from '../../lab';

const POLICY_LOOK: Record<string, { icon: typeof Gauge; line: string }> = {
  FCFS: { icon: ListOrdered, line: 'Oldest ready job first. It stops at the first job that does not fit, so one big job holds up the rest.' },
  SJF: { icon: ArrowDownNarrowWide, line: 'Cheapest job first. Fits the most jobs in a frame, but an expensive job can wait forever.' },
  'Round Robin': { icon: RefreshCw, line: 'Jobs take turns in a circle, whatever they cost.' },
  Priority: { icon: ChevronsUp, line: 'Highest priority first, and waiting never raises it, so low jobs can starve.' },
  'Priority + aging': { icon: TrendingUp, line: 'Highest priority first, but every frame of waiting raises a job’s priority, so nothing starves for long.' },
};

const TILE_ICON: Record<MetricTile['key'], typeof Gauge> = {
  miss: Timer,
  deferred: RefreshCw,
  fairness: Scale,
  maxWait: Weight,
  overhead: Gauge,
};
const TILE_HINT: Record<MetricTile['key'], string> = {
  miss: 'Frames whose measured GPU time went over the budget',
  deferred: 'Frames that sent nothing because two batches were still on the GPU',
  fairness: '1 means every job got the same number of turns, 0 means one job got them all',
  maxWait: 'The longest any job has waited for a turn since the policy was picked',
  overhead: 'Time the scheduler itself spends deciding, per frame',
};

export function ControlView() {
  const store = useDash();
  const { sched, control, opts } = store;
  const policyKey = control.policy();
  const now = useMemo(
    () => summarizeNow(sched.getTrace(), sched.getJobs(), { labels: opts.labels ?? {}, effects: opts.effects ?? {} }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [store.version],
  );
  const tiles = buildMetricTiles(sched.metrics());
  const heavy = opts.heavy;
  const heavyKeys = heavy ? Object.keys(heavy.jobs) : [];
  const loads = control.loads();
  const heavyPick = store.heavyPick ?? heavyKeys[0] ?? '';
  const pressure = control.pressure();

  return (
    <div className="grid max-w-[1100px] gap-6">
      {opts.room && <RoomPanel room={opts.room} />}
      {opts.room && (
        <h2 className="pt-2 font-display text-[24px] font-semibold tracking-[-0.015em]">Scheduler</h2>
      )}
      <section aria-labelledby="now-h" className="rounded-2xl border bg-card p-4 shadow-xs">
        <H icon={Sparkles}>
          <span id="now-h">Right now</span>
        </H>
        <ul className="grid min-h-12 content-start gap-2 text-[15px] leading-snug">
          {now.map((line, i) => (
            <li key={i} className="flex gap-2">
              {line}
            </li>
          ))}
        </ul>
      </section>

      {opts.lab && <GovernorCard lab={opts.lab} onOpen={() => store.set('tab', 'sim')} />}

      <section aria-label="Scheduling policy">
        <H icon={ListOrdered} aside="Picking one by hand turns the governor off">
          Policy
        </H>
        <div role="radiogroup" aria-label="Scheduling policy" className="grid grid-cols-[repeat(auto-fit,minmax(138px,1fr))] gap-2">
          {control.policies().map(key => {
            const look = POLICY_LOOK[key] ?? { icon: ListOrdered, line: '' };
            const Icon = look.icon;
            const on = key === policyKey;
            return (
              <button
                key={key}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => control.setPolicy(key)}
                className={cn(
                  'flex items-center gap-2 rounded-lg border px-4 py-2 text-left text-[14px] font-medium transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
                  on ? 'border-primary bg-primary/15' : 'bg-card hover:bg-accent',
                )}
              >
                <span className={cn('grid size-8 shrink-0 place-items-center rounded-lg', on ? 'bg-primary text-primary-foreground' : 'bg-muted text-pine')}>
                  <Icon className="size-[18px]" aria-hidden />
                </span>
                {key}
              </button>
            );
          })}
        </div>
        {policyKey && <p className="mt-2 max-w-[70ch] text-[14px] text-muted-foreground">{POLICY_LOOK[policyKey]?.line}</p>}
      </section>

      <section aria-label="Budget and pressure" className="grid gap-6 sm:grid-cols-2">
        <Knob
          icon={Timer}
          title="Frame budget"
          value={`${fmtMs(sched.frameBudgetMs)} ms`}
          hint="GPU time the optional jobs may share each frame. 16.7 ms is 60 fps."
          min={BUDGET_MIN_MS}
          max={BUDGET_MAX_MS}
          step={0.5}
          v={sched.frameBudgetMs}
          onChange={v => control.setBudget(v)}
        />
        <Knob
          icon={Gauge}
          title="GPU pressure"
          value={pressure === null ? 'off' : `×${pressure.toFixed(2)}`}
          hint="Pretends the GPU is slower: every measured cost is multiplied. Made up, for the demo."
          min={PRESSURE_MIN}
          max={PRESSURE_MAX}
          step={0.05}
          v={pressure ?? 1}
          disabled={pressure === null}
          onChange={v => control.setPressure(v)}
        />
      </section>

      {heavy && heavyKeys.length > 0 && (
        <section aria-label="Make a job heavy" className="rounded-2xl border bg-card p-4 shadow-xs">
          <H
            icon={Weight}
            aside={
              Object.keys(loads).length > 0 && (
                <Button size="sm" variant="outline" onClick={() => control.clearLoads()}>
                  <RotateCcw />
                  Back to normal
                </Button>
              )
            }
          >
            Make a job heavy
          </H>
          <div className="flex flex-wrap items-center gap-4">
            <Select value={heavyPick} onValueChange={v => ((store.heavyPick = v), store.bump())}>
              <SelectTrigger aria-label="Job to make heavy" className="min-w-[190px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {heavyKeys.map(k => (
                  <SelectItem key={k} value={k}>
                    {opts.labels?.[k] ?? k}
                    {loads[k] ? ` (×${loads[k]})` : ''}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <div className="flex min-w-[240px] flex-1 items-center gap-4">
              <Slider
                aria-label="How many times heavier"
                min={1}
                max={LOAD_MAX}
                step={1}
                value={[loads[heavyPick] ?? 1]}
                onValueChange={([v]) => control.setLoad(heavyPick, v ?? 1)}
              />
              <span className="num w-12 text-right font-display text-lg font-semibold">×{loads[heavyPick] ?? 1}</span>
            </div>
          </div>
          <p className="mt-2 max-w-[75ch] text-[14px] text-muted-foreground">
            {cap(heavy.jobs[heavyPick] ?? '')}. Try it under SJF (the heavy job starves) and under Priority (it runs first and every frame gets slow).
          </p>
          {Object.keys(loads).length > 0 && (
            <div className="mt-4 flex flex-wrap gap-2">
              {Object.entries(loads).map(([k, n]) => (
                <span key={k} className="rounded-full bg-held/15 px-2 py-1 text-xs font-medium text-held">
                  {opts.labels?.[k] ?? k} ×{n}
                </span>
              ))}
            </div>
          )}
        </section>
      )}

      <section aria-label="Metrics">
        <H icon={Scale} aside="Since the policy was picked">
          How fair and how fast
        </H>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-2">
          {tiles.map(t => {
            const Icon = TILE_ICON[t.key];
            return (
              <Tip key={t.key} text={TILE_HINT[t.key]}>
                <div className="rounded-lg border bg-card px-4 py-2">
                  <div className="flex items-center gap-2 text-[13px] text-muted-foreground">
                    <Icon className="size-4" aria-hidden />
                    {t.label}
                  </div>
                  <div className="mt-1 flex items-baseline gap-1">
                    <span
                      className={cn(
                        'num font-display text-[26px] leading-tight font-semibold',
                        t.tone === 'bad' ? 'text-starve' : t.tone === 'warn' ? 'text-held' : 'text-foreground',
                      )}
                    >
                      {t.value}
                    </span>
                    <span className="text-[13px] text-muted-foreground">{t.unit}</span>
                  </div>
                </div>
              </Tip>
            );
          })}
        </div>
      </section>
    </div>
  );
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function Knob(p: {
  icon: typeof Gauge;
  title: string;
  value: string;
  hint: string;
  min: number;
  max: number;
  step: number;
  v: number;
  disabled?: boolean;
  onChange(v: number): void;
}) {
  const Icon = p.icon;
  return (
    <div className="rounded-2xl border bg-card p-4 shadow-xs">
      <div className="mb-4 flex items-baseline justify-between">
        <span className="flex items-center gap-2 font-display text-[17px] font-semibold">
          <Icon className="size-[18px] text-pine" aria-hidden />
          {p.title}
        </span>
        <span className="num font-display text-xl font-semibold">{p.value}</span>
      </div>
      <Slider aria-label={p.title} min={p.min} max={p.max} step={p.step} value={[p.v]} disabled={p.disabled} onValueChange={([v]) => v !== undefined && p.onChange(v)} />
      <p className="mt-2 text-[13.5px] text-muted-foreground">{p.hint}</p>
    </div>
  );
}

function GovernorCard({ lab, onOpen }: { lab: LabStore; onOpen: () => void }) {
  const r = useSyncExternalStore(lab.subscribe, lab.getState);
  if (!lab.live || !r) return null;
  const on = r.settings.auto;
  return (
    <section aria-label="Governor" className="grid gap-2 rounded-2xl border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <label htmlFor="gov-auto" className="flex items-center gap-2 font-display text-[17px] font-semibold tracking-[-0.01em]">
          <Sparkles className="size-[18px] text-pine" aria-hidden />
          Governor
        </label>
        <div className="flex items-center gap-4">
          <Button size="sm" variant="ghost" onClick={onOpen}>
            Simulation
          </Button>
          <Switch id="gov-auto" checked={on} onCheckedChange={v => lab.set({ auto: v })} aria-label="Let the governor pick the policy" />
        </div>
      </div>
      <p className="flex items-start gap-2 text-[15px]">
        <span aria-hidden className="mt-[7px] size-2.5 shrink-0 rounded-full" style={{ background: POLICY_COLOR[r.policy] ?? '#8a948f' }} />
        <span>
          <b className="font-semibold">{on ? r.policy : 'Off'}</b>
          <span className="text-muted-foreground">
            {on ? `. ${r.reason}` : '. Turn it on and it picks the policy from the load twice a second.'}
          </span>
        </span>
      </p>
    </section>
  );
}
