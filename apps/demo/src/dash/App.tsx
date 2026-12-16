import { useLayoutEffect, useMemo } from 'react';
import { Activity, Bot, ChartGantt, Info, Lock, OctagonX, Pause, Play, Radio, SlidersHorizontal, StepForward, Waypoints } from 'lucide-react';
import { findDeadlock } from '@frameslice/core';
import { Button } from '@/components/ui/button';
import { TooltipProvider } from '@/components/ui/tooltip';
import { fmtMs } from '@frameslice/dashboard';
import { cn } from '@/lib/utils';
import { StoreContext, Tip, useDash } from './bits';
import { buildMonitorRows } from './model';
import type { DashStore, Tab } from './store';
import { ControlView } from './views/ControlView';
import { MonitorView } from './views/MonitorView';
import { TimelineView } from './views/TimelineView';
import { GraphView } from './views/GraphView';
import { DeadlockView } from './views/DeadlockView';
import { HelperView, AboutView } from './views/MiscViews';

const TABS: { id: Tab; label: string; icon: typeof Play; hint: string }[] = [
  { id: 'control', label: 'Control', icon: SlidersHorizontal, hint: 'Policy, budget, pressure, heavy jobs' },
  { id: 'monitor', label: 'Monitor', icon: Activity, hint: 'Every job, like a task manager' },
  { id: 'timeline', label: 'Timeline', icon: ChartGantt, hint: 'Frame by frame, and one job’s whole story' },
  { id: 'graph', label: 'Graph', icon: Waypoints, hint: 'Who holds what, and who is waiting' },
  { id: 'deadlock', label: 'Deadlock', icon: Lock, hint: 'Two jobs, two locks, and what happens when they wait on each other' },
  { id: 'helper', label: 'Ask', icon: Bot, hint: 'Ask the AI helper' },
  { id: 'about', label: 'About', icon: Info, hint: 'What is real and what is simulated' },
];

export function App({ store }: { store: DashStore }) {
  return (
    <StoreContext.Provider value={store}>
      <TooltipProvider delayDuration={250}>
        <Shell />
      </TooltipProvider>
    </StoreContext.Provider>
  );
}

function Shell() {
  const store = useDash();
  useLayoutEffect(() => store.committed());
  const starving = useMemo(
    () => buildMonitorRows(store.sched.getJobs(), store.sched.getTrace(), { window: 60 }).filter(r => r.health === 'starving').length,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [store.version],
  );
  const stuck = findDeadlock(store.sched.getJobs()) !== null;
  return (
    <div className="fsx flex h-full min-h-0 bg-background text-foreground max-[760px]:flex-col-reverse">
      <nav
        aria-label="Dashboard sections"
        className="flex w-[76px] shrink-0 flex-col items-center gap-1 bg-rail py-3 text-rail-foreground max-[760px]:sticky max-[760px]:bottom-0 max-[760px]:z-20 max-[760px]:w-full max-[760px]:flex-row max-[760px]:justify-around max-[760px]:py-1"
      >
        {TABS.map(t => {
          const on = store.tab === t.id;
          const Icon = t.icon;
          return (
            <Tip key={t.id} text={t.hint} side="right">
              <button
                type="button"
                aria-current={on ? 'page' : undefined}
                onClick={() => store.set('tab', t.id)}
                className={cn(
                  'relative flex w-[64px] flex-col items-center gap-1 rounded-xl py-2 text-[11.5px] max-[760px]:w-auto max-[760px]:min-w-0 max-[760px]:flex-1 max-[760px]:text-[10.5px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-primary',
                  on ? 'bg-primary text-primary-foreground' : 'hover:bg-white/10',
                )}
              >
                <Icon className="size-5" aria-hidden />
                {t.label}
                {t.id === 'deadlock' && stuck && (
                  <span className="absolute top-1 right-2 size-2.5 animate-pulse rounded-full bg-starve ring-2 ring-rail" aria-label="Deadlocked now" />
                )}
                {t.id === 'monitor' && starving > 0 && (
                  <span className="absolute top-1 right-2 grid size-4 place-items-center rounded-full bg-starve text-[10px] font-semibold text-white">
                    {starving}
                  </span>
                )}
              </button>
            </Tip>
          );
        })}
      </nav>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <TopBar />
        <main className="min-h-0 flex-1 overflow-y-auto px-5 pt-4 pb-10 max-[760px]:px-3">
          {store.tab === 'control' && <ControlView />}
          {store.tab === 'monitor' && <MonitorView />}
          {store.tab === 'timeline' && <TimelineView />}
          {store.tab === 'graph' && <GraphView />}
          {store.tab === 'deadlock' && <DeadlockView />}
          {store.tab === 'helper' && <HelperView />}
          {store.tab === 'about' && <AboutView />}
        </main>
      </div>
    </div>
  );
}

function TopBar() {
  const store = useDash();
  const { sched, control } = store;
  const trace = sched.getTrace();
  const last = trace.length ? trace[trace.length - 1]! : null;
  const frame = last?.frame ?? 0;
  const paused = store.paused;
  const used = last ? last.predictedMs : 0;
  const budget = sched.frameBudgetMs;
  const pct = Math.min(100, (100 * used) / budget);
  const over = last?.actualMs != null && last.actualMs > last.budgetMs;
  return (
    <header className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b bg-card/70 px-5 py-2.5 backdrop-blur max-[760px]:px-3">
      <div className="flex items-baseline gap-2">
        <span className="font-display text-[22px] leading-none font-semibold tracking-tight">Frame {frame.toLocaleString()}</span>
        <span className="text-[13px] text-muted-foreground">{control.policy() ?? sched.policy.name}</span>
      </div>
      <div className="flex items-center gap-1.5">
        <Button size="sm" variant={paused ? 'default' : 'outline'} onClick={() => control.setPaused(!paused)} aria-label={paused ? 'Resume' : 'Pause'}>
          {paused ? <Play /> : <Pause />}
          {paused ? 'Resume' : 'Pause'}
        </Button>
        <Tip text={paused ? 'Run exactly one frame' : 'Pause first, then step one frame at a time'}>
          <span>
            <Button size="sm" variant="outline" disabled={!paused || !store.opts.onStep} onClick={() => control.step()}>
              <StepForward />
              Step
            </Button>
          </span>
        </Tip>
        {findDeadlock(sched.getJobs()) && (
          <button
            type="button"
            onClick={() => store.set('tab', 'deadlock')}
            className="ml-1 inline-flex items-center gap-1 rounded-full bg-starve px-2 py-0.5 text-xs font-semibold text-white"
          >
            <OctagonX className="size-3" aria-hidden /> Deadlock
          </button>
        )}
        {paused ? (
          <span className="ml-1 inline-flex items-center gap-1 rounded-full bg-held/15 px-2 py-0.5 text-xs font-medium text-held">
            <Pause className="size-3" aria-hidden /> Paused
          </span>
        ) : (
          <span className="ml-1 inline-flex items-center gap-1 rounded-full bg-ran/12 px-2 py-0.5 text-xs font-medium text-ran">
            <Radio className="size-3" aria-hidden /> Live
          </span>
        )}
      </div>
      <Tip text="The newest frame: what the picked jobs were expected to cost, against the budget">
        <div className="ml-auto flex min-w-[180px] items-center gap-2 text-[13px]">
          <div className="h-2 w-28 overflow-hidden rounded-full bg-muted">
            <div className={cn('h-full rounded-full', over ? 'bg-starve' : 'bg-ran')} style={{ width: `${pct}%` }} />
          </div>
          <span className="num text-muted-foreground">
            <b className="font-semibold text-foreground">{fmtMs(used)}</b> of {fmtMs(budget)} ms
          </span>
        </div>
      </Tip>
    </header>
  );
}
