import { useState, useSyncExternalStore } from 'react';
import { Bot, ClipboardCopy, Download, Gauge, History, Play, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { cn } from '@/lib/utils';
import { H, useDash } from '../bits';
import {
  FRAME_MS,
  drawn,
  findings,
  verdict,
  headroom,
  helperQuestion,
  pairs,
  summary,
  toCsv,
  SETUP_WORD,
  type BenchControl,
  type BenchResult,
  type BenchRowData,
} from '../../bench';
import type { BenchKind } from '../../live';
import { POLICY_COLOR } from './SimulationView';

/** Grey for no scheduler, the brand orange for the scheduler. */
const SERIES = {
  baseline: { color: '#8a8a8a', word: 'No scheduler' },
  scheduled: { color: '#e8833a', word: 'Scheduler' },
} as const;

/** The page asks the helper through this event; the helper panel listens for it. */
export const ASK_EVENT = 'frameslice:ask';

function useBench(bench: BenchControl) {
  return useSyncExternalStore(
    fn => bench.subscribe(fn),
    () => bench.state,
  );
}

const when = (iso: string) => {
  const d = new Date(iso);
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};

function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function BenchView() {
  const store = useDash();
  const bench = store.opts.bench;
  if (!bench) {
    return (
      <div className="grid max-w-[780px] gap-4">
        <H icon={Gauge}>Benchmark</H>
        <p className="text-[15px] text-muted-foreground">The benchmark needs the 3D scene. It appears here once the scene has loaded.</p>
      </div>
    );
  }
  return <Bench bench={bench} />;
}

const KIND_TEXT: Record<BenchKind, string> = {
  quick: 'Runs the scene at this quality with and without the scheduler while the GPU load climbs.',
  full: 'Same as Quick at low, medium and high. The page reloads for each quality so each one gets its own grass, shadows and view distance.',
  governor: 'Compares the policy you picked, the governor, and the governor with dynamic resolution, first at the scene’s own load and then with every GPU layer drawn 8 times.',
};

function Bench({ bench }: { bench: BenchControl }) {
  const store = useDash();
  const s = useBench(bench);
  const [copied, setCopied] = useState(false);
  const [kind, setKind] = useState<BenchKind>('quick');
  const [tight, setTight] = useState(false);
  const running = s.status === 'running';
  const r = s.current;
  const pct = Math.round((100 * s.done) / s.total);
  const lab = store.opts.lab;
  const labState = useSyncExternalStore(lab?.subscribe ?? noSub, lab?.getState ?? noState);
  const behind = kind === 'governor' && !running ? overBudgetFps(labState) : null;

  const copy = async () => {
    if (!r) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(r, null, 2));
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      download(`frameslice-bench-${r.at.slice(0, 10)}.json`, JSON.stringify(r, null, 2), 'application/json');
    }
  };
  const ask = () => {
    if (!r) return;
    store.go('helper');
    // After the helper tab is on screen.
    setTimeout(() => window.dispatchEvent(new CustomEvent(ASK_EVENT, { detail: helperQuestion(r) })), 50);
  };

  return (
    <div className="grid max-w-[1100px] gap-6">
      <section aria-labelledby="bench-h" className="rounded-[4px] border bg-card p-4">
        <H icon={Gauge} aside={kind === 'full' ? 'Up to 2 minutes' : kind === 'governor' ? 'About 45 seconds' : 'About 25 seconds'}>
          <span id="bench-h">Benchmark this device</span>
        </H>
        <div className="grid gap-4">
          <ToggleGroup
            type="single"
            value={kind}
            onValueChange={v => v && setKind(v as BenchKind)}
            disabled={running}
            aria-label="How much to measure"
            className="grid w-full grid-cols-3 sm:w-[384px]"
          >
            <ToggleGroupItem value="quick" className="h-10 px-4">
              Quick
            </ToggleGroupItem>
            <ToggleGroupItem value="full" className="h-10 px-4">
              Full
            </ToggleGroupItem>
            <ToggleGroupItem value="governor" className="h-10 px-4">
              Governor
            </ToggleGroupItem>
          </ToggleGroup>
          <p className="m-0 max-w-[62ch] text-[15px] leading-6 text-muted-foreground">{KIND_TEXT[kind]} Keep this tab in front.</p>
          {kind === 'governor' ? (
            <>
              <p className="m-0 max-w-[62ch] text-[14px] leading-6 text-muted-foreground">
                Simulation sliders stay on for every step. Set them to zero to measure the scene alone.
              </p>
              {behind !== null && (
                <p className="m-0 max-w-[62ch] text-[14px] leading-6 text-starve">
                  This page draws about {behind} new frames a second right now, so every step will miss frames and the governor has
                  nothing to choose between. Pick a lower quality in Scene first.
                </p>
              )}
            </>
          ) : (
            <div className="flex items-center gap-2">
              <Switch id="bench-tight" checked={tight} onCheckedChange={setTight} disabled={running} />
              <Label htmlFor="bench-tight" className="text-[14px] font-normal">
                Stress test: give the scheduler only 8 ms
              </Label>
            </div>
          )}
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-4">
          <Button onClick={() => bench.start({ kind, ...(tight && kind !== 'governor' ? { budgetMs: 8 } : {}) })} disabled={!bench.canRun}>
            <Play />
            {running ? 'Running…' : r ? 'Run again' : 'Run benchmark'}
          </Button>
          <div className="flex min-w-[220px] flex-1 items-center gap-4" aria-live="polite">
            {running ? (
              <>
                <div
                  className="h-2 w-full max-w-[260px] overflow-hidden rounded-full bg-muted"
                  role="progressbar"
                  aria-valuenow={pct}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-label="Benchmark progress"
                >
                  <div className="h-full rounded-full bg-primary transition-[width] duration-500" style={{ width: `${Math.max(4, pct)}%` }} />
                </div>
                <span className="num text-[13.5px] whitespace-nowrap text-muted-foreground">
                  {s.done + 1 > s.total ? s.total : s.done + 1} of {s.total}: {s.label}
                </span>
              </>
            ) : s.status === 'error' ? (
              <span className="text-[13.5px] text-starve">{s.error}</span>
            ) : null}
          </div>
        </div>
      </section>

      {r && (
        <section aria-labelledby="bench-result-h" className="grid gap-4">
          <H
            icon={Gauge}
            aside={
              <span className="num">
                {when(r.at)}
                {s.history[0]?.id !== r.id && ' (an earlier run)'}
              </span>
            }
          >
            <span id="bench-result-h">Result</span>
          </H>
          <Findings r={r} />
          <dl className="grid grid-cols-[repeat(auto-fit,minmax(160px,1fr))] gap-2 text-[13.5px]">
            {[
              ['Drawing with', `${r.device.backend}, ${r.device.timed}`],
              ['Started at', `${r.device.quality} quality`],
              ['Scheduler budget', `${r.rows.find(x => x.mode === 'scheduled')?.budgetMs ?? 16} ms`],
              ['Misses counted against', `${(r.rows[0]?.missTargetMs ?? FRAME_MS).toFixed(1)} ms, every row`],
              ['Scene runs on', r.device.thread],
              ['Browser', r.device.browser],
              ['Screen', r.device.screen],
              ['CPU threads', r.device.cores ? String(r.device.cores) : 'not shown'],
              [
                'Graphics',
                r.device.gpu === undefined
                  ? 'not recorded'
                  : `${r.device.gpu ?? 'hidden by the browser'}${r.device.software ? ' (software, on the CPU)' : ''}`,
              ],
              [
                'Pixels a frame',
                r.rows[0]?.pixels ? `${(r.rows[0].pixels / 1e6).toFixed(2)} million` : 'not recorded',
              ],
            ].map(([k, v]) => (
              <div key={k} className="rounded-[4px] border bg-card px-4 py-2">
                <dt className="text-muted-foreground">{k}</dt>
                <dd className="m-0 font-medium">{v}</dd>
              </div>
            ))}
          </dl>
          {r.kind === 'governor' ? (
            <GovernorTable r={r} />
          ) : (
            <>
          {qualities(r).map(q => (
            <div key={q} className="grid gap-4 md:grid-cols-2">
              <Bars
                r={r}
                quality={q}
                pick={drawn}
                title={`New frames a second, ${q}`}
                unit="fps"
                better="higher is better"
                digits={0}
              />
              <Bars
                r={r}
                quality={q}
                pick={x => Math.max(x.cpuMs, x.gpuMs ?? 0)}
                title={`Busier of CPU and GPU, ${q}`}
                unit="ms"
                better="the line is a 60 fps frame; under it is time to spare"
                digits={1}
                line={FRAME_MS}
              />
            </div>
          ))}
          <ResultTable r={r} />
            </>
          )}
          <div className="flex flex-wrap gap-2">
            <Button variant="default" onClick={ask}>
              <Bot />
              Ask the helper about this
            </Button>
            <Button variant="outline" onClick={() => void copy()}>
              <ClipboardCopy />
              {copied ? 'Copied' : 'Copy as JSON'}
            </Button>
            <Button variant="outline" onClick={() => download(`frameslice-bench-${r.at.slice(0, 10)}.csv`, toCsv([r]), 'text/csv')}>
              <Download />
              Download CSV
            </Button>
          </div>
        </section>
      )}

      {s.history.length > 0 && (
        <section aria-labelledby="bench-hist-h" className="grid gap-4">
          <H
            icon={History}
            aside={
              <button
                type="button"
                className="text-[13px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                onClick={() => download('frameslice-bench-all.csv', toCsv(s.history), 'text/csv')}
              >
                Download all as CSV
              </button>
            }
          >
            <span id="bench-hist-h">Past runs on this device</span>
          </H>
          <ul className="grid gap-2">
            {s.history.map(h => {
              const m = summary(h);
              const on = h.id === r?.id;
              return (
                <li key={h.id} className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => bench.show(h.id)}
                    aria-current={on ? 'true' : undefined}
                    className={cn(
                      'num flex min-w-0 flex-1 flex-wrap items-baseline gap-x-4 rounded-[4px] border px-4 py-2 text-left text-[13.5px] outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      on ? 'border-primary bg-primary/10' : 'bg-card hover:bg-accent',
                    )}
                  >
                    <span className="font-medium">{when(h.at)}</span>
                    <span className="text-muted-foreground">
                      {h.device.backend}, {h.kind === 'full' ? 'all qualities' : h.kind === 'governor' ? 'governor' : h.device.quality}, {h.device.thread}
                    </span>
                    <span className="ml-auto">
                      {h.kind === 'governor' ? (
                        <>
                          missed a minute: {govMisses(h)}
                        </>
                      ) : (
                        <>
                          {m.base.toFixed(0)} without, <b className="font-semibold">{m.sched.toFixed(0)} fps</b> with
                        </>
                      )}
                    </span>
                  </button>
                  <Button variant="ghost" size="icon" aria-label={`Forget the run from ${when(h.at)}`} onClick={() => bench.forget(h.id)}>
                    <Trash2 />
                  </Button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}

/** Qualities in the order the run measured them. */
function qualities(r: BenchResult): string[] {
  return [...new Set(r.rows.map(x => x.quality ?? r.device.quality))];
}

const noSub = () => () => {};
const noState = () => null;

/**
 * The page's frame rate over the last 5 s when it is clearly under 60 fps
 * at this quality, or null when it keeps up (or there is no reading yet).
 */
function overBudgetFps(r: { samples: { t: number; frameMs: number }[]; now: number } | null): number | null {
  if (!r) return null;
  const recent = r.samples.filter(x => x.frameMs > 0 && x.t >= r.now - 5);
  if (recent.length < 4) return null;
  const ms = recent.reduce((a, x) => a + x.frameMs, 0) / recent.length;
  return ms > FRAME_MS * 1.15 ? Math.round(1000 / ms) : null;
}

function Findings({ r }: { r: BenchResult }) {
  const lines = findings(r);
  const old = r.rows.every(x => x.drawnFps === undefined);
  const held = r.rows.filter(x => x.heldBack != null).map(x => x.heldBack!);
  const maxHeld = held.length ? Math.max(...held) : 0;
  return (
    <div className="grid gap-2 rounded-[4px] border bg-card px-4 py-4">
      <p className="m-0 max-w-[70ch] text-[16px] leading-6 font-medium">{verdict(r)}</p>
      {lines.map(l => (
        <p key={l} className="m-0 max-w-[70ch] text-[15px] leading-6">
          {l}
        </p>
      ))}
      {maxHeld >= 0.05 && (
        <p className="m-0 max-w-[70ch] text-[14px] leading-6 text-held">
          With the scheduler, up to {Math.round(maxHeld * 100)}% of display frames repeated the old picture because the GPU had not
          confirmed the earlier work yet.
        </p>
      )}
      {old && (
        <p className="m-0 max-w-[70ch] text-[14px] leading-6 text-muted-foreground">
          Saved before repeated frames were counted, so its scheduler frame rates include frames that showed the old picture again.
        </p>
      )}
    </div>
  );
}

function Bars({
  r,
  quality,
  pick,
  title,
  unit,
  better,
  digits,
  line,
}: {
  r: BenchResult;
  quality: string;
  pick: (x: BenchRowData) => number;
  title: string;
  unit: string;
  better: string;
  digits: number;
  line?: number;
}) {
  const rows = r.rows.filter(x => (x.quality ?? r.device.quality) === quality);
  const pressures = [...new Set(rows.map(x => x.pressure))];
  const max = Math.max(line ?? 0, ...rows.map(pick)) * 1.15 || 1;
  const W = 360;
  const H = 180;
  const top = 18;
  const base = H - 26;
  const groupW = W / pressures.length;
  const barW = Math.min(34, groupW / 2 - 6);
  const y = (v: number) => base - ((base - top) * v) / max;
  return (
    <figure className="m-0 rounded-[4px] border bg-card p-4">
      <figcaption className="mb-1 flex flex-wrap items-baseline justify-between gap-x-4">
        <span className="font-medium">{title}</span>
        <span className="text-[12.5px] text-muted-foreground">{better}</span>
      </figcaption>
      <div className="mb-1 flex gap-4 text-[12.5px] text-muted-foreground">
        {Object.values(SERIES).map(s => (
          <span key={s.word} className="inline-flex items-center gap-2">
            <span aria-hidden className="size-2.5 rounded-sm" style={{ background: s.color }} />
            {s.word}
          </span>
        ))}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full" role="img" aria-label={`${title} by pressure, with and without the scheduler`}>
        <line x1={0} x2={W} y1={base} y2={base} stroke="var(--border)" strokeWidth={1} />
        {line !== undefined && (
          <line x1={0} x2={W} y1={y(line)} y2={y(line)} stroke="var(--muted-foreground)" strokeWidth={1} strokeDasharray="3 4" opacity={0.6} />
        )}
        {pressures.map((p, gi) => {
          const cx = groupW * gi + groupW / 2;
          return (
            <g key={p}>
              {(['baseline', 'scheduled'] as const).map((mode, i) => {
                const row = rows.find(x => x.pressure === p && x.mode === mode);
                if (!row) return null;
                const v = pick(row);
                const x = cx + (i === 0 ? -barW - 1 : 1);
                const h = Math.max(2, base - y(v));
                const rad = Math.min(4, h / 2);
                // Rounded at the data end only, flat on the baseline.
                const d = `M${x},${base} V${base - h + rad} Q${x},${base - h} ${x + rad},${base - h} H${x + barW - rad} Q${x + barW},${base - h} ${x + barW},${base - h + rad} V${base} Z`;
                return (
                  <g key={mode}>
                    <path d={d} fill={SERIES[mode].color}>
                      <title>{`${SERIES[mode].word}, pressure ×${p}: ${v.toFixed(1)} ${unit}`}</title>
                    </path>
                    <text x={x + barW / 2} y={base - h - 5} textAnchor="middle" fontSize={12} fill="var(--foreground)" className="num">
                      {v.toFixed(digits)}
                    </text>
                  </g>
                );
              })}
              <text x={cx} y={H - 8} textAnchor="middle" fontSize={12.5} fill="var(--muted-foreground)">
                pressure ×{p}
              </text>
            </g>
          );
        })}
      </svg>
    </figure>
  );
}

const msCell = (x: number | null | undefined) => (x == null ? '–' : `${x.toFixed(1)} ms`);
const secCell = (x: number | null | undefined) => (x == null ? '–' : `${(x / 1000).toFixed(1)} s`);

function GovernorTable({ r }: { r: BenchResult }) {
  return (
    <div className="overflow-x-auto rounded-[4px] border bg-card">
      <Table className="num text-[14px]">
        <TableHeader className="bg-muted/60">
          <TableRow className="hover:bg-transparent">
            <TableHead className="px-4">Load</TableHead>
            <TableHead className="px-4">Setup</TableHead>
            <TableHead className="px-4">Policies that ran</TableHead>
            <TableHead className="px-4 text-right">New frames a second</TableHead>
            <TableHead className="px-4 text-right">Slowest 5%</TableHead>
            <TableHead className="px-4 text-right">Slowest 1%</TableHead>
            <TableHead className="px-4 text-right">Missed a minute</TableHead>
            <TableHead className="px-4 text-right">Minimap waited</TableHead>
            <TableHead className="px-4 text-right">Pixels</TableHead>
            <TableHead className="px-4 text-right">CPU</TableHead>
            <TableHead className="px-4 text-right">GPU</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {r.rows.map((x, i) => (
            <TableRow key={i}>
              <TableCell className="px-4">{x.load === 'heavy' ? `Heavy, ×${x.pressure}` : x.load === 'medium' ? `Medium, ×${x.pressure}` : x.load === 'light' ? 'Light' : '–'}</TableCell>
              <TableCell className="px-4 font-medium">{x.setup ? SETUP_WORD[x.setup] : x.mode}</TableCell>
              <TableCell className="px-4">
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  {(x.policies ?? []).map((p, j) => (
                    <span key={j} className="inline-flex items-center gap-1">
                      <span aria-hidden className="size-2.5 rounded-sm" style={{ background: POLICY_COLOR[p] ?? '#8a8a8a' }} />
                      {p}
                    </span>
                  ))}
                </span>
              </TableCell>
              <TableCell className="px-4 text-right font-medium">{drawn(x).toFixed(0)}</TableCell>
              <TableCell className="px-4 text-right">{x.p95Ms.toFixed(1)} ms</TableCell>
              <TableCell className="px-4 text-right">{msCell(x.p99Ms)}</TableCell>
              <TableCell className="px-4 text-right">{x.missesPerMin === undefined ? '–' : x.missesPerMin.toFixed(0)}</TableCell>
              <TableCell className="px-4 text-right">{secCell(x.minimapWaitMs)}</TableCell>
              <TableCell className="px-4 text-right">{x.scale === undefined ? '–' : `${Math.round(x.scale * 100)}%`}</TableCell>
              <TableCell className="px-4 text-right">{x.cpuMs.toFixed(1)} ms</TableCell>
              <TableCell className="px-4 text-right">{msCell(x.gpuMs)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

const pctCell = (x: number | null | undefined) => (x == null ? '–' : `${Math.round(x * 100)}%`);

function ResultTable({ r }: { r: BenchResult }) {
  const many = qualities(r).length > 1;
  return (
    <div className="overflow-x-auto rounded-[4px] border bg-card">
      <Table className="num text-[14px]">
        <TableHeader className="bg-muted/60">
          <TableRow className="hover:bg-transparent">
            <TableHead className="px-4">Run</TableHead>
            {many && <TableHead className="px-4">Quality</TableHead>}
            <TableHead className="px-4 text-right">Pressure</TableHead>
            <TableHead className="px-4 text-right">New frames a second</TableHead>
            <TableHead className="px-4 text-right">Slowest 5%</TableHead>
            <TableHead className="px-4 text-right">Slowest 1%</TableHead>
            <TableHead className="px-4 text-right">Missed a minute</TableHead>
            <TableHead className="px-4 text-right">Minimap waited</TableHead>
            <TableHead className="px-4 text-right">CPU</TableHead>
            <TableHead className="px-4 text-right">GPU</TableHead>
            <TableHead className="px-4 text-right">Time to spare</TableHead>
            <TableHead className="px-4 text-right">Frames held back</TableHead>
            <TableHead className="px-4 text-right">Optional work left out</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {r.rows.map((x, i) => {
            const spare = headroom(x);
            return (
              <TableRow key={i}>
                <TableCell className="px-4">
                  <span className="inline-flex items-center gap-2">
                    <span aria-hidden className="size-2.5 rounded-sm" style={{ background: SERIES[x.mode].color }} />
                    {SERIES[x.mode].word}
                  </span>
                </TableCell>
                {many && <TableCell className="px-4">{x.quality ?? r.device.quality}</TableCell>}
                <TableCell className="px-4 text-right">×{x.pressure}</TableCell>
                <TableCell className="px-4 text-right font-medium">{drawn(x).toFixed(0)}</TableCell>
                <TableCell className="px-4 text-right">{x.p95Ms.toFixed(1)} ms</TableCell>
                <TableCell className="px-4 text-right">{msCell(x.p99Ms)}</TableCell>
                <TableCell className="px-4 text-right">{x.missesPerMin === undefined ? '–' : x.missesPerMin.toFixed(0)}</TableCell>
                <TableCell className="px-4 text-right">{secCell(x.minimapWaitMs)}</TableCell>
                <TableCell className="px-4 text-right">{x.cpuMs.toFixed(1)} ms</TableCell>
                <TableCell className="px-4 text-right">{x.gpuMs == null ? '–' : `${x.gpuMs.toFixed(1)} ms`}</TableCell>
                <TableCell className={cn('px-4 text-right', spare < 0 && 'text-starve')}>{spare.toFixed(1)} ms</TableCell>
                <TableCell className="px-4 text-right">{pctCell(x.heldBack ?? x.skipped)}</TableCell>
                <TableCell className="px-4 text-right">{pctCell(x.leftOut)}</TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

/** Missed frames a minute for each governor setup, in order: by hand, governor, governor and resolution. */
function govMisses(h: BenchResult): string {
  return h.rows.map(r => Math.round(r.missesPerMin ?? 0)).join(' / ');
}
