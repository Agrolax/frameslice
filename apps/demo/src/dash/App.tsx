/**
 * The dashboard as one screen, laid out like a profiler in Blender's greys:
 * a top bar with workspaces (Live, Bench, Learn), the game with an inspector
 * beside it, and a dock below for the job views. Desktop never scrolls the
 * page; the phone keeps the game on top and scrolls only the panel under it.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Activity, Bot, BookOpen, Gauge, ChartGantt, CircleHelp, Info, Lock, OctagonX, Pause, Play, StepForward, Waypoints } from 'lucide-react';
import { findDeadlock } from '@frameslice/core';
import { fmtMs } from '@frameslice/dashboard';
import { Button } from '@/components/ui/button';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { StoreContext, Tip, useDash } from './bits';
import { buildMonitorRows } from './model';
import type { DashStore, DockTab, Focus, InspectorTab, Workspace } from './store';
import { MonitorView } from './views/MonitorView';
import { TimelineView } from './views/TimelineView';
import { GraphView } from './views/GraphView';
import { DeadlockView } from './views/DeadlockView';
import { HelperView, AboutView } from './views/MiscViews';
import { BenchView } from './views/BenchView';
import { LabCharts } from './views/SimulationView';
import { LoadPanel, SchedulerPanel, ScenePanel } from './views/Inspector';
import { FrameStrip } from './views/FrameStrip';
import { StatsOverlay, toggleStats, useStatsKey } from './views/StatsOverlay';

const WORKSPACES: { id: Workspace; label: string; hint: string }[] = [
  { id: 'live', label: 'Live', hint: 'The scheduler at work, frame by frame' },
  { id: 'bench', label: 'Bench', hint: 'Measure this device with and without the scheduler' },
  { id: 'learn', label: 'Learn', hint: 'What is real, what is made up, and the docs' },
  { id: 'ask', label: 'Ask', hint: 'Chat with the AI helper: it reads the scheduler and can press its controls' },
];
const INSPECTOR: { id: InspectorTab; label: string }[] = [
  { id: 'scheduler', label: 'Scheduler' },
  { id: 'load', label: 'Load' },
  { id: 'scene', label: 'Scene' },
];
const DOCK: { id: DockTab; label: string; icon: typeof Activity }[] = [
  { id: 'monitor', label: 'Jobs', icon: Activity },
  { id: 'timeline', label: 'Timeline', icon: ChartGantt },
  { id: 'graph', label: 'Graph', icon: Waypoints },
  { id: 'deadlock', label: 'Deadlock', icon: Lock },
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

const PHONE = '(max-width: 760px), (orientation: landscape) and (max-height: 520px)';

function usePhone(): boolean {
  const [phone, setPhone] = useState(() => matchMedia(PHONE).matches);
  useEffect(() => {
    const mq = matchMedia(PHONE);
    const on = () => setPhone(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return phone;
}

function Shell() {
  const store = useDash();
  useLayoutEffect(() => store.committed());
  const phone = usePhone();
  return (
    <div className="fsx dark flex h-full min-h-0 flex-col bg-background text-foreground">
      <TopBar phone={phone} />
      {phone ? <PhoneBody /> : <DesktopBody />}
    </div>
  );
}

// ------------------------------------------------------------ top bar

function TopBar({ phone }: { phone: boolean }) {
  const store = useDash();
  const { sched, control } = store;
  const trace = sched.getTrace();
  const last = trace.length ? trace[trace.length - 1]! : null;
  const paused = store.paused;
  const used = last ? last.predictedMs : 0;
  const budget = sched.frameBudgetMs;
  const over = last?.actualMs != null && last.actualMs > last.budgetMs;
  const stuck = findDeadlock(sched.getJobs(), store.opts.deadlock?.resources) !== null;
  const policy = control.policy() ?? '';
  return (
    <header className="flex h-12 shrink-0 items-center gap-4 border-b bg-card px-4 max-[760px]:h-11 max-[760px]:gap-2 max-[760px]:px-2">
      <a href="/" className="text-[15px] font-semibold tracking-tight">
        Frameslice
      </a>
      {!phone && (
        <nav aria-label="Workspaces" className="flex h-full items-stretch">
          {WORKSPACES.map(w => {
            const on = store.workspace === w.id;
            return (
              <Tip key={w.id} text={w.hint} side="bottom">
                <button
                  type="button"
                  aria-current={on ? 'page' : undefined}
                  onClick={() => store.set('workspace', w.id)}
                  className={cn(
                    'relative px-3 text-[13px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
                    on ? 'text-foreground after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:bg-primary' : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {w.label}
                </button>
              </Tip>
            );
          })}
        </nav>
      )}
      <div className="ml-auto flex items-center gap-2">
        {stuck && (
          <button
            type="button"
            onClick={() => store.go('deadlock')}
            className="inline-flex h-7 items-center gap-1 rounded bg-primary px-2 text-[12px] font-semibold text-primary-foreground"
          >
            <OctagonX className="size-3.5" aria-hidden /> Deadlock
          </button>
        )}
        <Select value={policy} onValueChange={v => control.setPolicy(v)}>
          <SelectTrigger aria-label="Scheduling policy" className="h-8 w-[168px] text-[13px] max-[760px]:w-[136px]">
            <SelectValue placeholder="Policy" />
          </SelectTrigger>
          <SelectContent>
            {control.policies().map(k => (
              <SelectItem key={k} value={k}>
                {k}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Tip text={paused ? 'Run again' : 'Freeze the scheduler on this frame'}>
          <Button size="icon-sm" variant={paused ? 'default' : 'secondary'} onClick={() => control.setPaused(!paused)} aria-label={paused ? 'Resume' : 'Pause'}>
            {paused ? <Play /> : <Pause />}
          </Button>
        </Tip>
        {!phone && (
          <Tip text={paused ? 'Run exactly one frame' : 'Pause first, then step one frame at a time'}>
            <span>
              <Button size="icon-sm" variant="secondary" disabled={!paused || !store.opts.onStep} onClick={() => control.step()} aria-label="Step one frame">
                <StepForward />
              </Button>
            </span>
          </Tip>
        )}
        <Tip text="The newest frame: what the picked jobs were expected to cost, against the budget">
          <span className="num inline-flex min-w-[112px] items-baseline justify-end gap-1 text-[13px] max-[760px]:hidden">
            <b className={cn('font-semibold', over ? 'text-primary' : 'text-foreground')}>{fmtMs(used)}</b>
            <span className="text-muted-foreground">/ {fmtMs(budget)} ms</span>
          </span>
        </Tip>
        <HelpMenu />
      </div>
    </header>
  );
}

function HelpMenu() {
  const store = useDash();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="icon-sm" variant="ghost" aria-label="Help and docs">
          <CircleHelp />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => store.go('about')}>
          <Info />
          What is real
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <a href="/docs">
            <BookOpen />
            Docs
          </a>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => toggleStats(store)}>
          <Gauge />
          {store.statsOn ? 'Hide stats' : 'Show stats'}
          <span className="ml-auto pl-4 text-xs text-muted-foreground">I</span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => store.go('helper')}>
          <Bot />
          Ask the helper
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// ------------------------------------------------------------ the game

/**
 * The game's <section class="stage"> lives in index.html, outside React. This
 * moves it into the layout, and puts it back when the dashboard is unmounted
 * (the page remounts the dashboard when the live scene takes over).
 */
function StageHost({ className }: { className?: string }) {
  const store = useDash();
  useStatsKey();
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const host = ref.current;
    const stage = document.querySelector<HTMLElement>('.stage');
    if (!host || !stage) return;
    const home = stage.parentElement;
    host.prepend(stage);
    return () => {
      if (home && home.isConnected) home.prepend(stage);
      else document.body.append(stage);
    };
  }, []);
  return (
    <div ref={ref} className={cn('fsx-stage-host relative min-h-0 min-w-0 overflow-hidden bg-black', className)}>
      <StatsOverlay />
    </div>
  );
}

// ------------------------------------------------------------ desktop

function useStored(key: string, fallback: number): [number, (v: number) => void] {
  const [v, setV] = useState(() => {
    const s = Number(localStorage.getItem(key));
    return Number.isFinite(s) && s > 0 ? s : fallback;
  });
  return [
    v,
    (x: number) => {
      setV(x);
      localStorage.setItem(key, String(x));
    },
  ];
}

/** A 4 px handle between two panels. Drag it, or focus it and use the arrow keys. */
function Splitter({ dir, onDrag, label }: { dir: 'x' | 'y'; onDrag(d: number): void; label: string }) {
  return (
    <div
      role="separator"
      aria-orientation={dir === 'x' ? 'vertical' : 'horizontal'}
      aria-label={label}
      tabIndex={0}
      onKeyDown={e => {
        const step = e.shiftKey ? 64 : 16;
        if (dir === 'x' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) onDrag(e.key === 'ArrowLeft' ? -step : step);
        if (dir === 'y' && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) onDrag(e.key === 'ArrowUp' ? -step : step);
      }}
      onPointerDown={e => {
        const el = e.currentTarget;
        el.setPointerCapture(e.pointerId);
        let last = dir === 'x' ? e.clientX : e.clientY;
        const move = (m: PointerEvent) => {
          const now = dir === 'x' ? m.clientX : m.clientY;
          onDrag(now - last);
          last = now;
        };
        const up = () => {
          el.removeEventListener('pointermove', move);
          el.removeEventListener('pointerup', up);
          el.removeEventListener('pointercancel', up);
        };
        el.addEventListener('pointermove', move);
        el.addEventListener('pointerup', up);
        el.addEventListener('pointercancel', up);
      }}
      className={cn(
        'shrink-0 touch-none bg-border outline-none transition-colors hover:bg-primary focus-visible:bg-primary',
        dir === 'x' ? 'w-1 cursor-col-resize' : 'h-1 cursor-row-resize',
      )}
    />
  );
}

function DesktopBody() {
  const store = useDash();
  const box = useRef<HTMLDivElement>(null);
  const [side, setSide] = useStored('fs-inspector-w', 380);
  const [topFrac, setTopFrac] = useStored('fs-top-frac', 0.56);
  const sideW = Math.min(560, Math.max(300, side));
  const frac = Math.min(0.8, Math.max(0.3, topFrac));
  // Drags arrive faster than React commits, so keep the running values in refs.
  const live = useRef({ sideW, frac });
  live.current = { sideW, frac };
  const ask = store.workspace === 'ask';
  const resize = (dx: number) => {
    live.current.sideW = Math.min(560, Math.max(300, live.current.sideW - dx));
    setSide(live.current.sideW);
  };
  return (
    <div className="flex min-h-0 flex-1">
    <div ref={box} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex min-h-0" style={{ flex: `0 0 ${frac * 100}%` }}>
        <StageHost className="flex-1" />
        {!ask && <Splitter dir="x" label="Resize the inspector" onDrag={resize} />}
        {ask ? null : (
        <aside aria-label="Inspector" className="flex min-h-0 shrink-0 flex-col bg-card" style={{ width: sideW }}>
          <Tabs value={store.inspector} onValueChange={v => store.show(v as InspectorTab)} className="flex-1">
            <TabsList>
              {INSPECTOR.map(t => (
                <TabsTrigger key={t.id} value={t.id}>
                  {t.label}
                </TabsTrigger>
              ))}
            </TabsList>
            <TabsContent value="scheduler" className="overflow-y-auto">
              <SchedulerPanel />
            </TabsContent>
            <TabsContent value="load" className="overflow-y-auto">
              <LoadPanel />
            </TabsContent>
            <TabsContent value="scene" className="overflow-y-auto">
              <ScenePanel />
            </TabsContent>
          </Tabs>
        </aside>
        )}
      </div>
      <Splitter
        dir="y"
        label="Resize the dock"
        onDrag={dy => {
          const h = box.current?.clientHeight ?? 800;
          live.current.frac = Math.min(0.8, Math.max(0.3, live.current.frac + dy / h));
          setTopFrac(live.current.frac);
        }}
      />
      <section aria-label="Dock" className="flex min-h-0 flex-1 flex-col bg-card">
        {(store.workspace === 'live' || store.workspace === 'ask') && <FrameStrip />}
        {(store.workspace === 'live' || store.workspace === 'ask') && <LiveDock />}
        {store.workspace === 'bench' && (
          <Scroll>
            <BenchPane />
          </Scroll>
        )}
        {store.workspace === 'learn' && (
          <Scroll>
            <LearnView />
          </Scroll>
        )}
      </section>
    </div>
    {ask && <Splitter dir="x" label="Resize the chat" onDrag={resize} />}
    {ask && (
      <aside aria-label="Ask the helper" className="flex min-h-0 shrink-0 flex-col bg-card" style={{ width: Math.max(360, sideW) }}>
        <HelperView />
      </aside>
    )}
    </div>
  );
}

function Scroll({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable] p-4 max-[760px]:p-2', className)}>{children}</div>;
}

function BenchPane() {
  return (
    <div className="grid gap-6">
      <BenchView />
      <LabCharts />
    </div>
  );
}

function useStarving(): number {
  const store = useDash();
  return useMemo(
    () => buildMonitorRows(store.sched.getJobs(), store.sched.getTrace(), { window: 60 }).filter(r => r.health === 'starving').length,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [store.version],
  );
}

function DockTabs({ extra }: { extra?: ReactNode }) {
  const store = useDash();
  const starving = useStarving();
  const stuck = findDeadlock(store.sched.getJobs(), store.opts.deadlock?.resources) !== null;
  return (
    <TabsList>
      {DOCK.map(t => (
        <TabsTrigger key={t.id} value={t.id}>
          <t.icon aria-hidden />
          {t.label}
          {t.id === 'monitor' && starving > 0 && (
            <span className="num rounded-sm bg-primary px-1 text-[11px] font-semibold text-primary-foreground" aria-label={`${starving} starving`}>
              {starving}
            </span>
          )}
          {t.id === 'deadlock' && stuck && <span className="size-2 rounded-full bg-primary" aria-label="Deadlocked now" />}
        </TabsTrigger>
      ))}
      {extra}
    </TabsList>
  );
}

function DockView({ tab }: { tab: DockTab }) {
  return (
    <>
      {tab === 'monitor' && <MonitorView />}
      {tab === 'timeline' && <TimelineView />}
      {tab === 'graph' && <GraphView />}
      {tab === 'deadlock' && <DeadlockView />}
    </>
  );
}

function LiveDock() {
  const store = useDash();
  return (
    <Tabs value={store.dock} onValueChange={v => store.show(v as DockTab)} className="flex-1">
      <DockTabs />
      <Scroll>
        <DockView tab={store.dock} />
      </Scroll>
    </Tabs>
  );
}

function LearnView() {
  return (
    <div className="grid max-w-[1100px] gap-6">
      <AboutView />
      <section className="grid gap-2">
        <h3 className="text-[15px] font-semibold">Docs</h3>
        <p className="text-[13px] text-muted-foreground">How WebGL 2 and WebGPU work, side by side, and a guide to the code.</p>
        <div>
          <Button asChild variant="secondary" size="sm">
            <a href="/docs">
              <BookOpen />
              Open the docs
            </a>
          </Button>
        </div>
      </section>
    </div>
  );
}

// ------------------------------------------------------------ phone

type PhoneTab = 'monitor' | 'scheduler' | 'load' | 'ask' | 'more';
const MORE: { id: Focus; label: string }[] = [
  { id: 'timeline', label: 'Timeline' },
  { id: 'graph', label: 'Graph' },
  { id: 'deadlock', label: 'Deadlock' },
  { id: 'scene', label: 'Scene' },
  { id: 'bench', label: 'Bench' },
  { id: 'learn', label: 'Learn' },
];

function PhoneBody() {
  const store = useDash();
  const f = store.focus;
  const tab: PhoneTab = f === 'monitor' || f === 'scheduler' || f === 'load' || f === 'ask' ? f : 'more';
  const lastMore = useRef<Focus>('timeline');
  if (tab === 'more') lastMore.current = f;
  return (
    <div className="fsx-phone flex min-h-0 flex-1 flex-col">
      <StageHost className="h-[48svh] min-h-[280px] w-full shrink-0" />
      <FrameStrip />
      <Tabs value={tab} onValueChange={v => store.show(v === 'more' ? lastMore.current : (v as Focus))} className="fsx-phone-panels min-h-0 flex-1 bg-card">
        <TabsList className="h-10">
          {(
            [
              ['monitor', 'Jobs'],
              ['scheduler', 'Sched'],
              ['load', 'Load'],
              ['ask', 'Ask'],
              ['more', 'More'],
            ] as const
          ).map(([id, label]) => (
            <TabsTrigger key={id} value={id} className="flex-1 justify-center">
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
        {tab === 'more' && (
          <div role="tablist" aria-label="More views" className="flex h-9 shrink-0 items-center gap-1 overflow-x-auto border-b px-2 [scrollbar-width:none]">
            {MORE.map(m => (
              <button
                key={m.id}
                type="button"
                role="tab"
                aria-selected={f === m.id}
                onClick={() => store.show(m.id)}
                className={cn('h-7 shrink-0 rounded px-2 text-[12px] font-medium', f === m.id ? 'bg-[#575757] text-foreground' : 'text-muted-foreground')}
              >
                {m.label}
              </button>
            ))}
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          {f === 'scheduler' && <SchedulerPanel />}
          {f === 'load' && <LoadPanel />}
          {f === 'scene' && <ScenePanel />}
          {(f === 'monitor' || f === 'timeline' || f === 'graph' || f === 'deadlock') && (
            <div className="p-2">
              <DockView tab={f} />
            </div>
          )}
          {f === 'bench' && (
            <div className="p-2">
              <BenchPane />
            </div>
          )}
          {f === 'learn' && (
            <div className="p-2">
              <LearnView />
            </div>
          )}
          {f === 'ask' && <HelperView />}
        </div>
      </Tabs>
    </div>
  );
}
