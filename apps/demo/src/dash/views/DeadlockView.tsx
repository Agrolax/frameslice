import { useMemo } from 'react';
import { ArrowLeftRight, Hand, Lock, LockOpen, OctagonX, Repeat, Search, ShieldCheck, Unlink } from 'lucide-react';
import { findDeadlock, type FrameRecord } from '@frameslice/core';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';
import { H, useDash } from '../bits';
import { buildLockGraph } from '../model';
import type { LockOrder } from '../store';
import { Sketch } from './GraphView';

const ORDERS: { id: LockOrder; title: string; line: string; icon: typeof Lock }[] = [
  { id: 'off', title: 'No shared locks', line: 'The two jobs run as usual.', icon: LockOpen },
  { id: 'same', title: 'Same order', line: 'Both take the render target, then the depth copy. A loop cannot form.', icon: ShieldCheck },
  { id: 'opposite', title: 'Opposite order', line: 'Each grabs a different lock first, then waits for the other’s.', icon: ArrowLeftRight },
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
  const live = findDeadlock(jobs);
  const eps = useMemo(() => episodes(trace), [trace, store.version]);
  const name = (id: number) => {
    const n = jobs[id]?.name ?? '';
    return opts.labels?.[n] ?? n;
  };
  const stuckFor = live ? (eps.find(e => e.broken === undefined)?.to ?? 0) - (eps.find(e => e.broken === undefined)?.from ?? 0) + 1 : 0;
  const broken = eps.filter(e => e.broken !== undefined).length;

  if (!dlOpts) return <p className="text-muted-foreground">The deadlock demo is not wired up in this mode.</p>;
  const [a, b] = dlOpts.jobs.map(j => opts.labels?.[j] ?? j);

  return (
    <div className="grid max-w-[1100px] gap-6">
      <Status live={!!live} order={store.lockOrder} stuckFor={stuckFor} broken={broken} cycle={live ? live.cycle.map(name) : []} onBreak={() => store.breakDeadlock()} />

      <section aria-label="Lock order">
        <H icon={Lock} aside={`${a} and ${b} both need two locks to run`}>
          How the two jobs take their locks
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
                  'flex items-start gap-3 rounded-xl border p-3 text-left outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50',
                  on ? (o.id === 'opposite' ? 'border-starve bg-starve/10' : 'border-primary bg-primary/15') : 'bg-card hover:bg-accent',
                )}
              >
                <span
                  className={cn(
                    'grid size-9 shrink-0 place-items-center rounded-lg',
                    on ? (o.id === 'opposite' ? 'bg-starve text-white' : 'bg-primary text-primary-foreground') : 'bg-muted text-pine',
                  )}
                >
                  <Icon className="size-[18px]" aria-hidden />
                </span>
                <span>
                  <span className="block text-[14.5px] font-semibold">{o.title}</span>
                  <span className="mt-0.5 block text-[13px] leading-snug text-muted-foreground">{o.line}</span>
                </span>
              </button>
            );
          })}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3 rounded-xl border bg-card px-3.5 py-2.5">
          <Switch
            id="auto-break"
            checked={store.recovery === 'preempt'}
            onCheckedChange={on => store.setLockMode(store.lockOrder, on ? 'preempt' : 'wait')}
          />
          <Label htmlFor="auto-break" className="text-[14px] font-medium">
            Break deadlocks by itself
          </Label>
          <span className="text-[13px] text-muted-foreground">
            {store.recovery === 'preempt' ? 'The scheduler takes the locks back from one job as soon as it sees a loop.' : 'Off: a deadlock stays until you break it.'}
          </span>
        </div>
      </section>

      <section aria-label="Lock graph" className="grid gap-4 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
        <div>
          <H icon={Repeat} aside="Live">
            Who holds which lock
          </H>
          {graph.nodes.some(n => n.kind === 'resource') ? (
            <Sketch graph={graph} minWidth={420} label="The two jobs and the two locks. Red arrows going all the way round are a deadlock." />
          ) : (
            <div className="grid h-[220px] place-items-center rounded-2xl border border-dashed bg-card/60 px-6 text-center text-[14px] text-muted-foreground">
              Pick an order above to give {a} and {b} two shared locks.
            </div>
          )}
        </div>
        <HowItWorks />
      </section>

      <section aria-label="Deadlocks so far">
        <H icon={Search} aside="Click one to see that frame on the Timeline">
          Deadlocks found
        </H>
        {eps.length === 0 ? (
          <p className="text-[14px] text-muted-foreground">None yet.</p>
        ) : (
          <ul className="grid gap-1.5">
            {eps.slice(0, 8).map(e => (
              <li key={e.from}>
                <button
                  type="button"
                  onClick={() => (store.control.selectFrame(e.from), store.set('tab', 'timeline'))}
                  className="flex w-full items-center gap-3 rounded-lg border bg-card px-3 py-2 text-left text-[14px] hover:bg-accent"
                >
                  <span className={cn('grid size-7 place-items-center rounded-md', e.broken === undefined ? 'bg-starve text-white' : 'bg-ran/15 text-ran')}>
                    {e.broken === undefined ? <OctagonX className="size-4" aria-hidden /> : <Unlink className="size-4" aria-hidden />}
                  </span>
                  <span className="font-medium tabular-nums">Frame {e.from.toLocaleString()}</span>
                  <span className="text-muted-foreground">
                    {e.cycle.map(name).join(' and ')} wait on each other
                    {e.broken === undefined ? `, stuck ${e.to - e.from + 1} frames so far` : `; ${name(e.broken)} gave its locks back`}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <p className="max-w-[80ch] rounded-xl bg-muted/60 px-3.5 py-2.5 text-[13px] leading-relaxed text-muted-foreground">
        What is real: the scheduler enforces these locks (a job cannot run until it holds both, and keeps what it took while it waits), finds the
        loop and breaks it, and in the 3D view the minimap and glow really stop updating while they are stuck. What is set up for the demo: the
        renderer does not make these two jobs share a texture, so the two locks stand in for one.
      </p>
    </div>
  );
}

function Status(p: { live: boolean; order: LockOrder; stuckFor: number; broken: number; cycle: string[]; onBreak(): void }) {
  if (p.live)
    return (
      <section className="flex flex-wrap items-center gap-4 rounded-2xl bg-starve p-4 text-white shadow-sm" aria-live="polite">
        <OctagonX className="size-9 shrink-0" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="font-display text-[22px] leading-tight font-semibold">Deadlock</p>
          <p className="text-[14.5px] opacity-95">
            {p.cycle.join(' and ')} each hold a lock the other needs. Stuck for {p.stuckFor} frames.
          </p>
        </div>
        <Button onClick={p.onBreak} className="bg-white text-starve hover:bg-white/90">
          <Unlink />
          Break it now
        </Button>
      </section>
    );
  const line =
    p.order === 'off'
      ? 'No shared locks right now. Pick “Opposite order” to make the two jobs deadlock.'
      : p.order === 'same'
        ? 'Both jobs take the locks in the same order, so they take turns and never get stuck.'
        : p.broken
          ? `The jobs keep running into each other, and the scheduler has broken ${p.broken} deadlock${p.broken === 1 ? '' : 's'} so far.`
          : 'Waiting for the two jobs to grab their first locks.';
  return (
    <section className="flex items-center gap-4 rounded-2xl border bg-card p-4 shadow-xs" aria-live="polite">
      <span className={cn('grid size-10 shrink-0 place-items-center rounded-xl', p.order === 'opposite' ? 'bg-held/15 text-held' : 'bg-ran/12 text-ran')}>
        {p.order === 'opposite' ? <Repeat className="size-5" aria-hidden /> : <ShieldCheck className="size-5" aria-hidden />}
      </span>
      <div>
        <p className="font-display text-[19px] leading-tight font-semibold">{p.order === 'opposite' ? 'Deadlocks get broken' : 'No deadlock'}</p>
        <p className="text-[14px] text-muted-foreground">{line}</p>
      </div>
    </section>
  );
}

function HowItWorks() {
  const steps: { icon: typeof Lock; title: string; body: string }[] = [
    { icon: Hand, title: 'Hold and wait', body: 'A job takes one lock per frame and keeps it while it waits for the next.' },
    { icon: Search, title: 'Find the loop', body: 'Every frame, each waiting job points at the job holding its lock. Following the arrows back to the start means a deadlock.' },
    { icon: Unlink, title: 'Break it', body: 'Take every lock from the job that loses least: lowest priority, then fewest locks held. It sits out one frame and starts over.' },
    { icon: ShieldCheck, title: 'Or prevent it', body: 'If every job takes locks in one fixed order, the arrows can never close a loop.' },
  ];
  return (
    <div>
      <H icon={Search}>How the scheduler deals with it</H>
      <ol className="grid gap-2.5">
        {steps.map((s, i) => (
          <li key={s.title} className="flex gap-3 rounded-xl border bg-card p-3">
            <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-pine">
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
