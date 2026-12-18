import { useMemo } from 'react';
import { ArrowLeftRight, Calculator, Hand, Lock, LockOpen, OctagonX, Repeat, Search, ShieldCheck, Unlink } from 'lucide-react';
import { findDeadlock, resourceTable, type FrameRecord, type PCB } from '@frameslice/core';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';
import { H, useDash } from '../bits';
import { buildLockGraph } from '../model';
import type { Avoidance, LockOrder } from '../store';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Sketch } from './GraphView';

const ORDERS: { id: LockOrder; title: string; line: string; icon: typeof Lock }[] = [
  { id: 'off', title: 'No shared resources', line: 'The three jobs run as usual.', icon: LockOpen },
  { id: 'same', title: 'Same order', line: 'Minimap and glow both take the render target, then the depth copy. A loop cannot form.', icon: ShieldCheck },
  { id: 'opposite', title: 'Opposite order', line: 'Minimap and glow each grab a different one first, then wait for the other’s.', icon: ArrowLeftRight },
];

/** Deadlocks in the trace, one per run of frames, newest first. */
function episodes(trace: readonly FrameRecord[]) {
  const out: { from: number; to: number; cycle: number[]; broken?: number }[] = [];
  for (const r of trace) {
    const dl = r.deadlock;
    if (!dl) continue;
    const last = out.at(-1);
    if (last && last.broken === undefined && last.to === r.frame - 1 && last.cycle.join() === dl.cycle.join()) {
      last.to = r.frame;
      if (dl.broken !== undefined) last.broken = dl.broken;
    } else out.push({ from: r.frame, to: r.frame, cycle: dl.cycle, ...(dl.broken !== undefined ? { broken: dl.broken } : {}) });
  }
  return out.reverse();
}

export function DeadlockView() {
  const store = useDash();
  const { sched, opts } = store;
  const dlOpts = opts.deadlock;
  const jobs = sched.getJobs();
  const trace = sched.getTrace();
  const graph = useMemo(
    () => buildLockGraph(jobs, trace, { labels: opts.labels, kinds: opts.kinds, lockLabels: dlOpts?.locks }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [store.version],
  );
  const capacity = dlOpts?.resources ?? {};
  const live = findDeadlock(jobs, capacity);
  const eps = useMemo(() => episodes(trace), [trace, store.version]);
  const name = (id: number) => {
    const n = jobs[id]?.name ?? '';
    return opts.labels?.[n] ?? n;
  };
  const stuckFor = live ? (eps.find(e => e.broken === undefined)?.to ?? 0) - (eps.find(e => e.broken === undefined)?.from ?? 0) + 1 : 0;
  const broken = eps.filter(e => e.broken !== undefined).length;

  if (!dlOpts) return <p className="text-muted-foreground">The deadlock demo is not wired up in this mode.</p>;
  const [a, b, c] = dlOpts.jobs.map(j => opts.labels?.[j] ?? j);
  const bankers = store.avoidance === 'bankers';

  return (
    <div className="grid max-w-[1100px] gap-6">
      <Status live={!!live} order={store.lockOrder} bankers={bankers} stuckFor={stuckFor} broken={broken} cycle={live ? live.cycle.map(name) : []} onBreak={() => store.breakDeadlock()} />

      <section aria-label="Lock order">
        <H icon={Lock} aside={`${a} and ${b} each need a staging buffer, the render target and the depth copy; ${c} needs both staging buffers`}>
          How the jobs take their resources
        </H>
        <div role="radiogroup" aria-label="Lock order" className="grid gap-2 sm:grid-cols-3">
          {ORDERS.map(o => {
            const on = store.lockOrder === o.id;
            const Icon = o.icon;
            return (
              <button
                key={o.id}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => store.setLockMode(o.id, store.recovery)}
                className={cn(
                  'flex items-start gap-4 rounded-[4px] border p-4 text-left outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50',
                  on ? (o.id === 'opposite' ? 'border-starve bg-starve/10' : 'border-primary bg-primary/15') : 'bg-card hover:bg-accent',
                )}
              >
                <span
                  className={cn(
                    'grid size-9 shrink-0 place-items-center rounded-[4px]',
                    on ? (o.id === 'opposite' ? 'bg-starve text-primary-foreground' : 'bg-primary text-primary-foreground') : 'bg-muted text-pine',
                  )}
                >
                  <Icon className="size-[18px]" aria-hidden />
                </span>
                <span>
                  <span className="block text-[14.5px] font-semibold">{o.title}</span>
                  <span className="mt-1 block text-[13px] leading-snug text-muted-foreground">{o.line}</span>
                </span>
              </button>
            );
          })}
        </div>
        <Avoid value={store.avoidance} onChange={v => store.setLockMode(store.lockOrder, store.recovery, v)} />
        <div className="mt-2 flex flex-wrap items-center gap-4 rounded-[4px] border bg-card px-4 py-2">
          <Switch
            id="auto-break"
            disabled={bankers}
            checked={!bankers && store.recovery === 'preempt'}
            onCheckedChange={on => store.setLockMode(store.lockOrder, on ? 'preempt' : 'wait')}
          />
          <Label htmlFor="auto-break" className="text-[14px] font-medium">
            Break deadlocks by itself
          </Label>
          <span className="text-[13px] text-muted-foreground">
            {bankers
              ? 'Not needed while Banker’s algorithm keeps the jobs out of a deadlock.'
              : store.recovery === 'preempt'
                ? 'The scheduler takes the resources back from one job as soon as it sees a loop.'
                : 'Off: a deadlock stays, and the stuck jobs stop updating in the scene, until you break it.'}
          </span>
        </div>
      </section>

      <section aria-label="Lock graph" className="grid gap-4 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
        <div>
          <H icon={Repeat} aside="Live">
            Who holds which resource
          </H>
          {graph.nodes.some(n => n.kind === 'resource') ? (
            <Sketch graph={graph} minWidth={420} label="The jobs and the resources they hold or wait for. Orange arrows going all the way round are a deadlock." />
          ) : (
            <div className="grid h-[220px] place-items-center rounded-[4px] border border-dashed bg-card/60 px-6 text-center text-[14px] text-muted-foreground">
              Pick an order above to give {a}, {b} and {c} shared resources.
            </div>
          )}
        </div>
        <HowItWorks />
      </section>

      {store.lockOrder !== 'off' && <Bankers jobs={jobs} trace={trace} capacity={capacity} on={bankers} name={name} lockName={l => dlOpts.locks[l] ?? l} />}

      <section aria-label="Deadlocks so far">
        <H icon={Search} aside="Click one to see that frame on the Timeline">
          Deadlocks found
        </H>
        {eps.length === 0 ? (
          <p className="text-[14px] text-muted-foreground">None yet.</p>
        ) : (
          <ul className="grid gap-2">
            {eps.slice(0, 8).map(e => (
              <li key={e.from}>
                <button
                  type="button"
                  onClick={() => (store.control.selectFrame(e.from), store.go('timeline'))}
                  className="flex w-full items-center gap-4 rounded-[4px] border bg-card px-4 py-2 text-left text-[14px] hover:bg-accent"
                >
                  <span className={cn('grid size-7 place-items-center rounded-md', e.broken === undefined ? 'bg-starve text-primary-foreground' : 'bg-ran/15 text-ran')}>
                    {e.broken === undefined ? <OctagonX className="size-4" aria-hidden /> : <Unlink className="size-4" aria-hidden />}
                  </span>
                  <span className="font-medium tabular-nums">Frame {e.from.toLocaleString()}</span>
                  <span className="text-muted-foreground">
                    {e.cycle.map(name).join(' and ')} wait on each other
                    {e.broken === undefined ? `, stuck ${e.to - e.from + 1} frames so far` : `; ${name(e.broken)} gave its resources back`}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <p className="max-w-[80ch] rounded-[4px] bg-muted/60 px-4 py-2 text-[13px] leading-relaxed text-muted-foreground">
        What is real: the scheduler enforces these resources (a job cannot run until it holds every unit it declared, and keeps what it took
        while it waits), finds the loop, breaks it or avoids it with Banker’s algorithm, and in the 3D view the minimap, glow and wheel tracks
        really stop updating while they are stuck. What is set up for the demo: which job needs which resource. The renderer does not make
        these jobs share buffers, so the staging buffers, render target and depth copy stand in for real shared ones.
      </p>
    </div>
  );
}

function Status(p: { live: boolean; order: LockOrder; bankers: boolean; stuckFor: number; broken: number; cycle: string[]; onBreak(): void }) {
  if (p.live)
    return (
      <section className="flex flex-wrap items-center gap-4 rounded-[4px] bg-starve p-4 text-primary-foreground" aria-live="polite">
        <OctagonX className="size-9 shrink-0" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="font-display text-[22px] leading-tight font-semibold">Deadlock</p>
          <p className="text-[14.5px] opacity-95">
            {p.cycle.join(' and ')} each hold something the other needs. Stuck for {p.stuckFor} frames.
          </p>
        </div>
        <Button onClick={p.onBreak} variant="outline" className="border-primary-foreground/60 bg-transparent text-primary-foreground hover:bg-black/10 hover:text-primary-foreground">
          <Unlink />
          Break it now
        </Button>
      </section>
    );
  const line =
    p.order === 'off'
      ? 'No shared resources right now. Pick “Opposite order” to make the jobs deadlock.'
      : p.bankers
        ? p.order === 'opposite'
          ? 'Banker’s algorithm holds back any request that could lead to a deadlock, so the jobs wait their turn instead.'
          : 'Banker’s algorithm is on. With one order the jobs would not deadlock anyway.'
        : p.order === 'same'
          ? 'Both jobs take the resources in the same order, so they take turns and never get stuck.'
          : p.broken
            ? `The jobs keep running into each other, and the scheduler has broken ${p.broken} deadlock${p.broken === 1 ? '' : 's'} so far.`
            : 'Waiting for the jobs to grab their first resources.';
  const safe = p.order === 'same' || p.bankers;
  return (
    <section className="flex items-center gap-4 rounded-[4px] border bg-card p-4" aria-live="polite">
      <span className={cn('grid size-10 shrink-0 place-items-center rounded-[4px]', safe || p.order === 'off' ? 'bg-ran/12 text-ran' : 'bg-held/15 text-held')}>
        {safe || p.order === 'off' ? <ShieldCheck className="size-5" aria-hidden /> : <Repeat className="size-5" aria-hidden />}
      </span>
      <div>
        <p className="font-display text-[19px] leading-tight font-semibold">
          {p.bankers && p.order === 'opposite' ? 'Deadlock avoided' : p.order === 'opposite' ? 'Deadlocks get broken' : 'No deadlock'}
        </p>
        <p className="text-[14px] text-muted-foreground">{line}</p>
      </div>
    </section>
  );
}

function HowItWorks() {
  const steps: { icon: typeof Lock; title: string; body: string }[] = [
    { icon: Hand, title: 'Hold and wait', body: 'A job takes one unit per frame and keeps it while it waits for the next.' },
    { icon: Search, title: 'Find the loop', body: 'Every frame, each waiting job points at the job holding its lock. Following the arrows back to the start means a deadlock.' },
    { icon: Unlink, title: 'Break it', body: 'Take everything from the job that loses least: lowest priority, then fewest units held. It sits out one frame and starts over.' },
    { icon: ShieldCheck, title: 'Or prevent it', body: 'If every job takes resources in one fixed order, the arrows can never close a loop.' },
    {
      icon: Calculator,
      title: 'Or avoid it (Banker’s)',
      body: 'Each job declares the most it will ever hold. A unit is handed out only if, afterwards, there is still an order in which every job can finish.',
    },
  ];
  return (
    <div>
      <H icon={Search}>How the scheduler deals with it</H>
      <ol className="grid gap-2">
        {steps.map((s, i) => (
          <li key={s.title} className="flex gap-4 rounded-[4px] border bg-card p-4">
            <span className="grid size-8 shrink-0 place-items-center rounded-[4px] bg-muted text-pine">
              <s.icon className="size-4" aria-hidden />
            </span>
            <span>
              <span className="block text-[14px] font-semibold">
                {i + 1}. {s.title}
              </span>
              <span className="block text-[13px] leading-snug text-muted-foreground">{s.body}</span>
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

const AVOID: { id: Avoidance; title: string; line: string }[] = [
  { id: 'none', title: 'No avoidance', line: 'Any free unit is handed out. Opposite order can deadlock.' },
  { id: 'bankers', title: 'Banker’s algorithm', line: 'A unit is handed out only if every job can still finish afterwards.' },
];

function Avoid({ value, onChange }: { value: Avoidance; onChange(v: Avoidance): void }) {
  return (
    <div role="radiogroup" aria-label="Deadlock avoidance" className="mt-4 grid gap-2 sm:grid-cols-2">
      {AVOID.map(o => {
        const on = value === o.id;
        return (
          <button
            key={o.id}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(o.id)}
            className={cn(
              'rounded-[4px] border px-4 py-2 text-left outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50',
              on ? 'border-primary bg-primary/15' : 'bg-card hover:bg-accent',
            )}
          >
            <span className="block text-[14px] font-semibold">{o.title}</span>
            <span className="block text-[13px] leading-snug text-muted-foreground">{o.line}</span>
          </button>
        );
      })}
    </div>
  );
}

const tuple = (row: readonly number[]) => `(${row.join(', ')})`;

/** Banker's tables, the latest safe order and the requests it held back. */
function Bankers(p: {
  jobs: readonly PCB[];
  trace: readonly FrameRecord[];
  capacity: Readonly<Record<string, number>>;
  on: boolean;
  name(id: number): string;
  lockName(l: string): string;
}) {
  const t = resourceTable(p.jobs, p.capacity);
  const recent = p.trace.slice(-120);
  const last = [...recent].reverse().find(r => r.banker);
  const denials = new Map<string, { id: number; lock: string; first: number; last: number; n: number }>();
  for (const r of recent)
    for (const d of r.banker?.denied ?? []) {
      const k = `${d.id}:${d.lock}`;
      const e = denials.get(k);
      if (e) (e.last = r.frame), e.n++;
      else denials.set(k, { ...d, first: r.frame, last: r.frame, n: 1 });
    }
  const held = [...denials.values()].sort((x, y) => y.last - x.last);
  const seq = last?.banker?.safeSequence;
  const cols = t.types.map(p.lockName).join(', ');
  return (
    <section aria-label="Banker’s algorithm" className="grid gap-4 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
      <div>
        <H icon={Calculator} aside={`Columns: ${cols}`}>
          What each job declared, holds and still needs
        </H>
        <div className="overflow-x-auto rounded-[4px] border bg-card">
          <Table className="text-[13px] tabular-nums">
            <TableHeader>
              <TableRow>
                <TableHead>Job</TableHead>
                <TableHead>Max</TableHead>
                <TableHead>Holds</TableHead>
                <TableHead>Needs</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {t.jobs.map((id, i) => (
                <TableRow key={id}>
                  <TableCell className="font-medium">{p.name(id)}</TableCell>
                  <TableCell>{tuple(t.max[i]!)}</TableCell>
                  <TableCell>{tuple(t.alloc[i]!)}</TableCell>
                  <TableCell>{tuple(t.need[i]!)}</TableCell>
                </TableRow>
              ))}
              <TableRow>
                <TableCell className="text-muted-foreground">Free now</TableCell>
                <TableCell colSpan={3}>
                  {tuple(t.available)} of {tuple(t.total)}
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </div>
      </div>
      <div className="grid content-start gap-4">
        <div>
          <H icon={ShieldCheck}>Safe order</H>
          <p className="rounded-[4px] border bg-card px-4 py-2 text-[14px]">
            {!p.on
              ? 'Turn on Banker’s algorithm to check for a safe order every frame.'
              : seq
                ? `${seq.map(p.name).join(', then ')} can each finish in turn, so the state is safe.`
                : seq === null
                  ? 'No safe order right now.'
                  : 'Waiting for the first frame.'}
          </p>
        </div>
        <div>
          <H icon={Hand} aside={p.on ? 'Last 120 frames' : undefined}>
            Requests held back
          </H>
          {!p.on || held.length === 0 ? (
            <p className="text-[14px] text-muted-foreground">{p.on ? 'None in the last 120 frames.' : 'Only Banker’s algorithm holds requests back.'}</p>
          ) : (
            <ul className="grid gap-2">
              {held.slice(0, 4).map(d => (
                <li key={`${d.id}:${d.lock}`} className="rounded-[4px] border bg-card px-4 py-2 text-[13px] leading-snug">
                  <span className="font-medium">{p.name(d.id)}</span> asked for the {p.lockName(d.lock).toLowerCase()}.{' '}
                  <span className="text-muted-foreground">
                    Granting it would leave no safe order, so it waited {d.n} frame{d.n === 1 ? '' : 's'} (last at frame {d.last.toLocaleString()}).
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}
