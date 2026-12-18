/**
 * Four live numbers over the game, like a game's stats overlay: frames a
 * second, CPU time, GPU time and missed frames a minute. I shows and hides it,
 * and the choice is kept for the next visit.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { cn } from '@/lib/utils';
import type { DashStore } from '../store';
import { useDash } from '../bits';

const KEY = 'fs-stats';
const none = () => () => {};
const nothing = () => null;

export function toggleStats(store: DashStore): void {
  store.statsOn = !store.statsOn;
  localStorage.setItem(KEY, store.statsOn ? '1' : '0');
  store.bump();
}

export function useStatsKey(): void {
  const store = useDash();
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.code !== 'KeyI' || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
      toggleStats(store);
    };
    addEventListener('keydown', down);
    return () => removeEventListener('keydown', down);
  }, [store]);
}

export function StatsOverlay() {
  const store = useDash();
  const lab = store.opts.lab;
  const report = useSyncExternalStore(lab?.subscribe ?? none, lab?.getState ?? nothing);
  if (!store.statsOn) return null;
  const s = report?.stats;
  const budget = store.sched.frameBudgetMs;
  const rows: [string, string, boolean][] = s
    ? [
        ['FPS', s.fps.toFixed(0), s.fps < 50],
        ['CPU', `${s.cpuMs.toFixed(1)} ms`, s.cpuMs > budget],
        ['GPU', s.gpuMs === null ? 'not timed' : `${s.gpuMs.toFixed(1)} ms`, s.gpuMs !== null && s.gpuMs > budget],
        ['Missed a min', s.missesPerMin.toFixed(0), s.missesPerMin > 60],
      ]
    : [];
  return (
    <div className="stage-stats" role="status" aria-label="Live stats">
      {rows.length === 0 ? (
        <span className="text-muted-foreground">Stats start with the live scene</span>
      ) : (
        rows.map(([k, v, bad]) => (
          <div key={k} className="flex items-baseline justify-between gap-4">
            <span className="text-muted-foreground">{k}</span>
            <span className={cn('tabular-nums', bad && 'text-primary')}>{v}</span>
          </div>
        ))
      )}
    </div>
  );
}
