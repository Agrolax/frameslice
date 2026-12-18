/**
 * The inspector beside the game, laid out like Blender's Properties editor:
 * three tabs (Scheduler, Load, Scene), each a column of short rows. Every row
 * is a label on the left and its control or value on the right; the longer
 * explanation lives in the row's tooltip.
 */
import { useMemo, useSyncExternalStore, type ReactNode } from 'react';
import {
  ArrowDownNarrowWide,
  Camera,
  ChevronsUp,
  CloudLightning,
  CloudRain,
  Leaf,
  ListOrdered,
  Moon,
  RefreshCw,
  Repeat,
  RotateCcw,
  Snowflake,
  Sprout,
  Sun,
  Sunrise,
  Sunset,
  TrendingUp,
  type LucideIcon,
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
} from '@frameslice/dashboard';
import { Button } from '@/components/ui/button';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { withParam, type Room } from '../../room';
import type { LabStore } from '../../lab';
import { Tip, useDash } from '../bits';
import { CPU_MAX_MS, GPU_MAX_PASSES } from './SimulationView';

const POLICY_LOOK: Record<string, { icon: LucideIcon; line: string }> = {
  FCFS: { icon: ListOrdered, line: 'Oldest ready job first. One big job holds up the rest.' },
  SJF: { icon: ArrowDownNarrowWide, line: 'Cheapest job first. Fits the most jobs, but an expensive one can wait forever.' },
  'Round Robin': { icon: RefreshCw, line: 'Jobs take turns in a circle, whatever they cost.' },
  Priority: { icon: ChevronsUp, line: 'Highest priority first. Low jobs can starve.' },
  'Priority + aging': { icon: TrendingUp, line: 'Highest priority first, and waiting raises a job’s priority, so nothing starves for long.' },
};

// ------------------------------------------------------------ building blocks

/** A group of rows under a 13 px title, with a line above it. */
export function Group({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="grid gap-2 border-b px-4 py-4 last:border-b-0">
      <div className="flex min-h-6 items-center justify-between gap-2">
        <h3 className="text-[13px] font-semibold">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** One row: label left, control or value right. The hint is the tooltip. */
export function Row({ label, hint, children, htmlFor }: { label: string; hint?: string; children: ReactNode; htmlFor?: string }) {
  const name = (
    <label htmlFor={htmlFor} className="truncate text-[13px] text-muted-foreground">
      {label}
    </label>
  );
  return (
    <div className="grid min-h-8 grid-cols-[112px_minmax(0,1fr)] items-center gap-2">
      {hint ? <Tip text={hint}>{name}</Tip> : name}
      <div className="flex min-w-0 items-center justify-end gap-2">{children}</div>
    </div>
  );
}

/** A slider with its value printed beside it, in tabular numbers. */
function SliderRow(p: {
  label: string;
  hint?: string;
  value: string;
  min: number;
  max: number;
  step: number;
  v: number;
  disabled?: boolean;
  onChange(v: number): void;
}) {
  return (
    <Row label={p.label} hint={p.hint}>
      <Slider
        aria-label={p.label}
        min={p.min}
        max={p.max}
        step={p.step}
        value={[p.v]}
        disabled={p.disabled}
        onValueChange={([v]) => v !== undefined && p.onChange(v)}
        className="min-w-0 flex-1"
      />
      <span className="num w-[72px] shrink-0 text-right text-[13px]">{p.value}</span>
    </Row>
  );
}

function SwitchRow(p: { id: string; label: string; hint?: string; on: boolean; onChange(on: boolean): void; disabled?: boolean }) {
  return (
    <Row label={p.label} hint={p.hint} htmlFor={p.id}>
      <Switch id={p.id} checked={p.on} disabled={p.disabled} onCheckedChange={p.onChange} />
    </Row>
  );
}

/** Read-only number row. */
function Value({ label, hint, value, hot }: { label: string; hint?: string; value: string; hot?: boolean }) {
  return (
    <Row label={label} hint={hint}>
      <span className={cn('num text-[13px]', hot ? 'text-primary' : 'text-foreground')}>{value}</span>
    </Row>
  );
}

function Pick(p: {
  label: string;
  value: string;
  items: { id: string; label: string; icon?: LucideIcon }[];
  disabled?: boolean;
  onChange(v: string): void;
}) {
  return (
    <ToggleGroup
      type="single"
      value={p.value}
      onValueChange={v => v && p.onChange(v)}
      disabled={p.disabled}
      aria-label={p.label}
      className="grid w-full auto-cols-fr grid-flow-col"
    >
      {p.items.map(it => (
        <ToggleGroupItem key={it.id} value={it.id} className="h-8 gap-1 px-1 text-[12px]" aria-label={it.label}>
          {it.icon && <it.icon aria-hidden />}
          <span className="truncate">{it.label}</span>
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

// ------------------------------------------------------------ Scheduler tab

export function SchedulerPanel() {
  const store = useDash();
  const { sched, control, opts } = store;
  const policyKey = control.policy();
  const now = useMemo(
    () => summarizeNow(sched.getTrace(), sched.getJobs(), { labels: opts.labels ?? {}, effects: opts.effects ?? {} }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [store.version],
  );
  const tiles = buildMetricTiles(sched.metrics());
  return (
    <div>
      <Group title="Policy" aside={<span className="text-[12px] text-muted-foreground">Picking one turns the governor off</span>}>
        <div role="radiogroup" aria-label="Scheduling policy" className="grid gap-px overflow-hidden rounded border bg-border">
          {control.policies().map(key => {
            const look = POLICY_LOOK[key] ?? { icon: ListOrdered, line: '' };
            const Icon = look.icon;
            const on = key === policyKey;
            return (
              <Tip key={key} text={look.line} side="left">
                <button
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => control.setPolicy(key)}
                  className={cn(
                    'flex h-8 items-center gap-2 px-2 text-left text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
                    on ? 'bg-[#575757] font-medium text-foreground' : 'bg-muted text-muted-foreground hover:bg-accent hover:text-foreground',
                  )}
                >
                  <Icon className={cn('size-4', on && 'text-primary')} aria-hidden />
                  {key}
                </button>
              </Tip>
            );
          })}
        </div>
        {policyKey && <p className="text-[12px] leading-4 text-muted-foreground">{POLICY_LOOK[policyKey]?.line}</p>}
      </Group>

      {opts.lab && <GovernorGroup lab={opts.lab} />}

      <Group title="Frame">
        <SliderRow
          label="Budget"
          hint="GPU time the optional jobs may share each frame. 16.7 ms is 60 fps."
          value={`${fmtMs(sched.frameBudgetMs)} ms`}
          min={BUDGET_MIN_MS}
          max={BUDGET_MAX_MS}
          step={0.5}
          v={sched.frameBudgetMs}
          onChange={v => control.setBudget(v)}
        />
      </Group>

      <Group title="Since the policy was picked">
        {tiles.map(t => (
          <Value key={t.key} label={t.label} value={`${t.value}${t.unit ? ` ${t.unit}` : ''}`} hot={t.tone === 'bad'} />
        ))}
      </Group>

      <Group title="Right now">
        <ul className="grid gap-1 text-[12px] leading-4 text-muted-foreground">
          {now.slice(0, 3).map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
      </Group>
    </div>
  );
}

function GovernorGroup({ lab }: { lab: LabStore }) {
  const r = useSyncExternalStore(lab.subscribe, lab.getState);
  if (!lab.live || !r) return null;
  const on = r.settings.auto;
  return (
    <Group title="Governor">
      <SwitchRow
        id="gov-auto"
        label="Pick for me"
        hint="Twice a second it reads the load, missed frames and the longest wait, then picks a policy. It holds each pick for at least 2 s."
        on={on}
        onChange={v => lab.set({ auto: v })}
      />
      <Row label="Picked">
        <span className="truncate text-[13px] font-medium">{on ? r.policy : 'Off'}</span>
      </Row>
      {on && <p className="text-[12px] leading-4 text-muted-foreground">{r.reason}</p>}
    </Group>
  );
}

// ------------------------------------------------------------ Load tab

export function LoadPanel() {
  const store = useDash();
  const { control, opts } = store;
  const pressure = control.pressure();
  const heavy = opts.heavy;
  const heavyKeys = heavy ? Object.keys(heavy.jobs) : [];
  const loads = control.loads();
  const heavyPick = store.heavyPick ?? heavyKeys[0] ?? '';
  return (
    <div>
      {opts.lab && <LabGroups lab={opts.lab} />}

      <Group title="Made-up load">
        <SliderRow
          label="GPU pressure"
          hint="Pretends the GPU is slower: every measured cost is multiplied. Made up, for the demo."
          value={pressure === null ? 'Off' : `×${pressure.toFixed(2)}`}
          min={PRESSURE_MIN}
          max={PRESSURE_MAX}
          step={0.05}
          v={pressure ?? 1}
          disabled={pressure === null}
          onChange={v => control.setPressure(v)}
        />
        {heavy && heavyKeys.length > 0 && (
          <>
            <Row label="Heavy job" hint={`${heavy.jobs[heavyPick] ?? ''}. Try it under SJF (it starves) and under Priority (every frame gets slow).`}>
              <Select value={heavyPick} onValueChange={v => ((store.heavyPick = v), store.bump())}>
                <SelectTrigger aria-label="Job to make heavy" className="h-8 w-full text-[13px]">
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
            </Row>
            <SliderRow
              label="Times heavier"
              value={`×${loads[heavyPick] ?? 1}`}
              min={1}
              max={LOAD_MAX}
              step={1}
              v={loads[heavyPick] ?? 1}
              onChange={v => control.setLoad(heavyPick, v)}
            />
            {Object.keys(loads).length > 0 && (
              <div className="flex justify-end">
                <Button size="sm" variant="outline" className="h-7" onClick={() => control.clearLoads()}>
                  <RotateCcw />
                  Back to normal
                </Button>
              </div>
            )}
          </>
        )}
      </Group>
    </div>
  );
}

function LabGroups({ lab }: { lab: LabStore }) {
  const r = useSyncExternalStore(lab.subscribe, lab.getState);
  if (!lab.live || !r) return null;
  const s = r.settings;
  const loaded = s.cpuMs > 0 || s.gpuLoad > 0 || s.powerSave;
  const st = r.stats;
  return (
    <>
      <Group
        title="Real extra work"
        aside={
          loaded && (
            <Button size="sm" variant="ghost" className="h-6 px-2 text-[12px]" onClick={() => lab.set({ cpuMs: 0, gpuLoad: 0, powerSave: false })}>
              Clear
            </Button>
          )
        }
      >
        <SliderRow
          label="CPU work"
          hint="Busy work on the scene’s thread, like a bigger game’s physics and AI."
          value={s.cpuMs === 0 ? 'Off' : `${s.cpuMs} ms`}
          min={0}
          max={CPU_MAX_MS}
          step={1}
          v={s.cpuMs}
          onChange={v => lab.set({ cpuMs: v })}
        />
        <SliderRow
          label="GPU work"
          hint="Full-screen noise passes inside the draw job, like heavier lighting."
          value={s.gpuLoad === 0 ? 'Off' : `${s.gpuLoad} passes`}
          min={0}
          max={GPU_MAX_PASSES}
          step={1}
          v={s.gpuLoad}
          onChange={v => lab.set({ gpuLoad: v })}
        />
        <SwitchRow id="lab-power" label="Power save" hint="30 fps and a 33 ms budget, like a phone on low battery." on={s.powerSave} onChange={v => lab.set({ powerSave: v })} />
        <SwitchRow
          id="lab-dynres"
          label="Dynamic res"
          hint="Draws fewer pixels when the GPU runs over, down to half, and more again when there is room."
          on={s.dynRes}
          onChange={v => lab.set({ dynRes: v })}
        />
      </Group>
      <Group title="Measured, last 2 s">
        <Value label="Slowest 5%" value={`${st.p95Ms.toFixed(0)} ms`} hot={st.p95Ms > 34} />
        <Value label="Slowest 1%" value={`${st.p99Ms.toFixed(0)} ms`} hot={st.p99Ms > 50} />
        <Value label="Missed" hint="Frames more than half a frame late, or with no new picture, scaled to a minute" value={`${st.missesPerMin.toFixed(0)} a minute`} hot={st.missesPerMin >= 300} />
        <Value
          label="Minimap waited"
          hint="The longest the minimap went without an update in the last 10 seconds. It has the lowest priority, so it starves first."
          value={`${(st.minimapWaitMs / 1000).toFixed(1)} s`}
          hot={st.minimapWaitMs > 2000}
        />
        <Value label="Resolution" value={`${Math.round(r.scale * 100)}%`} />
      </Group>
    </>
  );
}

// ------------------------------------------------------------ Scene tab

const TIMES = [
  { id: 'day', label: 'Day', icon: Sun },
  { id: 'dusk', label: 'Dusk', icon: Sunset },
  { id: 'night', label: 'Night', icon: Moon },
  { id: 'dawn', label: 'Dawn', icon: Sunrise },
];
const WEATHERS = [
  { id: 'auto', label: 'Auto', icon: Repeat },
  { id: 'clear', label: 'Clear', icon: Sun },
  { id: 'rain', label: 'Rain', icon: CloudRain },
  { id: 'storm', label: 'Storm', icon: CloudLightning },
  { id: 'snow', label: 'Snow', icon: Snowflake },
];
const SEASONS = [
  { id: 'auto', label: 'Auto', icon: Repeat },
  { id: 'spring', label: 'Spring', icon: Sprout },
  { id: 'summer', label: 'Summer', icon: Sun },
  { id: 'autumn', label: 'Autumn', icon: Leaf },
  { id: 'winter', label: 'Winter', icon: Snowflake },
];

export function ScenePanel() {
  const { opts } = useDash();
  if (!opts.room) return <p className="p-4 text-[13px] text-muted-foreground">Scene settings appear once the 3D scene has loaded.</p>;
  return <SceneGroups room={opts.room} />;
}

/** The renderer in one line: name, then how it is timed or what went wrong. */
export function rendererLine(s: ReturnType<Room['getState']>): { name: string; note: string; bad: boolean } {
  const sim = s.renderer === 'Simulated GPU';
  const bad = s.software && !sim;
  const note = sim
    ? 'no 3D view yet'
    : bad
      ? 'software, drawing on the CPU'
      : s.noScheduler
        ? 'no scheduler'
        : s.fallback
          ? 'fell back from WebGPU'
          : `timed with ${s.timing}`;
  return { name: s.renderer, note, bad };
}

function SceneGroups({ room }: { room: Room }) {
  const s = useSyncExternalStore(room.subscribe, room.getState);
  const l = s.live;
  const r = rendererLine(s);
  const waiting = l?.photo === 'waiting';
  return (
    <div>
      <Group title="Renderer">
        <Tip text={s.gpuName ?? r.note}>
          <p className="truncate text-[13px]">
            <span className={cn('font-medium', r.bad && 'text-primary')}>{r.name}</span>
            <span className="text-muted-foreground">, {r.note}</span>
          </p>
        </Tip>
      </Group>
      <Group
        title="World"
        aside={
          <span className="text-[12px] text-muted-foreground">
            {[s.weather === 'auto' && s.weatherNow, s.season === 'auto' && l?.season].filter(Boolean).join(', ')}
          </span>
        }
      >
        <Pick label="Time of day" value={s.time ?? ''} items={TIMES} disabled={!room.actions.setTime} onChange={v => room.setTime(v)} />
        <Pick label="Weather" value={s.weather} items={WEATHERS} disabled={!room.actions.setWeather} onChange={v => room.setWeather(v)} />
        <Pick label="Season" value={s.season} items={SEASONS} disabled={!room.actions.setSeason} onChange={v => room.setSeason(v)} />
      </Group>
      <Group title="Sound" aside={s.soundNote && <span className="text-[12px] text-muted-foreground">{s.soundNote}</span>}>
        <SwitchRow
          id="sound-on"
          label="Effects"
          hint={s.canSound ? 'Engine, tyres, wind and weather, all made in code. No music.' : 'Sound plays only when the scene runs on the main thread.'}
          on={s.soundOn}
          disabled={!s.canSound}
          onChange={on => room.setSoundOn(on)}
        />
        <SliderRow
          label="Volume"
          value={`${Math.round(s.soundVolume * 100)}%`}
          min={0}
          max={1}
          step={0.05}
          v={s.soundVolume}
          disabled={!s.canSound || !s.soundOn}
          onChange={v => room.setSoundVolume(v)}
        />
      </Group>
      <Group title="Display" aside={<span className="text-[12px] text-muted-foreground">Reloads the page</span>}>
        <Row label="Quality" hint={s.qualityLowered ? 'Lowered by the page to keep up. Pick one to hold it.' : undefined}>
          <Pick
            label="Quality"
            value={s.quality ?? ''}
            items={['low', 'medium', 'high'].map(q => ({ id: q, label: q[0]!.toUpperCase() + q.slice(1) }))}
            disabled={!s.quality}
            onChange={v => (location.search = withParam('quality', v))}
          />
        </Row>
        <Row label="Scene runs on" hint={s.canWorker ? undefined : 'This browser cannot draw in a worker.'}>
          <Pick
            label="Scene runs on"
            value={s.thread === 'worker' ? '1' : s.thread === 'main' ? '0' : ''}
            items={[
              { id: '0', label: 'Main' },
              { id: '1', label: 'Worker' },
            ]}
            disabled={!s.thread || !s.canWorker}
            onChange={v => (location.search = withParam('worker', v))}
          />
        </Row>
      </Group>
      <Group title="On the road" aside={l && <span className="text-[12px] text-muted-foreground">{l.landmarks} landmarks</span>}>
        <Value
          label="Speed camera"
          hint={`A gantry reads the jeep's speed. The limit is ${l?.speedLimit ?? 60} km/h. If the landmarks job is skipped as the jeep passes, the camera misses it.`}
          value={l?.cameraKmh == null ? 'No reading yet' : `${Math.round(l.cameraKmh)} km/h${l.camerasMissed > 0 ? `, missed ${l.camerasMissed}` : ''}`}
          hot={!!l?.cameraOver}
        />
        <Value label="Mud" value={l ? `${Math.round(l.dirt * 100)}%, snow ${Math.round(l.snow * 100)}%` : '–'} />
        <Row label="Photo" hint="A large still without the minimap. It is the lowest-priority job, so it waits until the frame has room.">
          <span className="num truncate text-[12px] text-muted-foreground" aria-live="polite">
            {waiting ? `Waited ${l!.photoWaited} frames` : (s.photoNote ?? '')}
          </span>
          <Button size="sm" variant="outline" className="h-7" onClick={() => room.takePhoto()} disabled={!room.actions.takePhoto || waiting}>
            <Camera />
            {waiting ? 'Waiting' : 'Take'}
          </Button>
        </Row>
      </Group>
    </div>
  );
}
