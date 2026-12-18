/** Small pieces every view shares: the store hook, state icons, the activity strip. */
import { createContext, useContext, useSyncExternalStore, type ReactNode } from 'react';
import { CircleCheck, CircleDashed, Cpu, Flame, Hourglass, Lock, Microchip, MoonStar, Play, Snail, Zap } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import type { DashStore } from './store';
import type { Beat, Health, Kind } from './model';

export const StoreContext = createContext<DashStore | null>(null);

/** The store, re-rendering the caller whenever it bumps its version. */
export function useDash(): DashStore {
  const store = useContext(StoreContext);
  if (!store) throw new Error('useDash outside the dashboard');
  useSyncExternalStore(store.subscribe, store.getVersion);
  return store;
}

export const BEAT_VAR: Record<Beat, string> = {
  ran: 'var(--beat-ran)',
  held: 'var(--beat-held)',
  waited: 'var(--beat-held)',
  locked: 'var(--beat-starve)',
  idle: 'var(--beat-idle)',
  busy: 'var(--beat-busy)',
  none: 'var(--beat-none)',
};

export const BEAT_WORD: Record<Beat, string> = {
  ran: 'ran',
  held: 'had work, held back',
  waited: 'waited on another job',
  locked: 'stuck on a lock',
  idle: 'nothing to do',
  busy: 'still on the GPU',
  none: 'not looked at',
};

export const HEALTH: Record<Health, { word: string; icon: typeof Play; cls: string }> = {
  running: { word: 'On the GPU', icon: Zap, cls: 'text-ran bg-ran/12' },
  ok: { word: 'Ready', icon: CircleCheck, cls: 'text-ready bg-ready/12' },
  idle: { word: 'No work', icon: MoonStar, cls: 'text-idle bg-idle/12' },
  slow: { word: 'Held back', icon: Snail, cls: 'text-held bg-held/12' },
  starving: { word: 'Starving', icon: Flame, cls: 'text-starve bg-starve/12' },
  locked: { word: 'Stuck on a lock', icon: Lock, cls: 'text-primary-foreground bg-starve' },
  done: { word: 'Finished', icon: CircleDashed, cls: 'text-muted-foreground bg-muted' },
};

export function HealthPill({ health, className }: { health: Health; className?: string }) {
  const h = HEALTH[health];
  const Icon = h.icon;
  return (
    <span className={cn('inline-flex items-center gap-1 rounded-full px-2 py-1 text-xs font-medium', h.cls, className)}>
      <Icon className="size-3.5" aria-hidden />
      {h.word}
    </span>
  );
}

export function KindTag({ kind }: { kind: Kind | null }) {
  if (!kind) return null;
  const Icon = kind === 'CPU' ? Cpu : Microchip;
  return (
    <Tip text={kind === 'CPU' ? 'Builds data on the CPU, then uploads it' : 'A GPU pass'}>
      <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-muted-foreground">
        <Icon className="size-3.5" aria-hidden />
        {kind}
      </span>
    </Tip>
  );
}

export function Dot({ color, className }: { color: string; className?: string }) {
  return <span aria-hidden className={cn('inline-block size-2.5 shrink-0 rounded-full', className)} style={{ background: color }} />;
}

/** A row of small cells, one per frame, oldest left. */
export function Strip({ beats, className, cell = 4 }: { beats: readonly Beat[]; className?: string; cell?: number }) {
  return (
    <span className={cn('inline-flex items-center gap-px', className)} aria-hidden>
      {beats.map((b, i) => (
        <span
          key={i}
          style={{ width: cell, height: b === 'ran' ? 14 : b === 'none' || b === 'idle' ? 4 : 9, background: BEAT_VAR[b] }}
          className="rounded-[1px]"
        />
      ))}
    </span>
  );
}

export function Tip({ text, children, side }: { text: ReactNode; children: ReactNode; side?: 'top' | 'right' | 'bottom' | 'left' }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side={side}>{text}</TooltipContent>
    </Tooltip>
  );
}

/** Section heading: display face, no label above it. */
export function H({ icon: Icon, children, aside }: { icon?: typeof Play; children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
      <h3 className="flex items-center gap-2 font-display text-[17px] font-semibold tracking-[-0.01em]">
        {Icon && <Icon className="size-[18px] text-pine" aria-hidden />}
        {children}
      </h3>
      {aside && <div className="text-[13px] text-muted-foreground">{aside}</div>}
    </div>
  );
}

export const Wait = Hourglass;
