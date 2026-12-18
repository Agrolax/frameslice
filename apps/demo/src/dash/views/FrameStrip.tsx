/**
 * A thin strip of the last frames, one bar each: height is the measured GPU
 * time against the budget line, orange when a frame ran over. Clicking a bar
 * pauses on that frame and opens it in the Timeline; Live goes back to now.
 * The strip and the Timeline share one selected frame.
 */
import { useEffect, useRef, useState } from 'react';
import { Radio } from 'lucide-react';
import { fmtMs } from '@frameslice/dashboard';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useDash } from '../bits';

const BAR = 3;
const GAP = 1;
const H = 32;
const COL = {
  bar: '#6b6b6b',
  over: '#e8833a',
  pending: '#3f3f3f',
  deferred: '#4a4a4a',
  budget: 'rgba(230, 230, 230, 0.35)',
  sel: '#e6e6e6',
};

export function FrameStrip({ className }: { className?: string }) {
  const store = useDash();
  const { sched, control } = store;
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(600);
  const shown = useRef<number[]>([]);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(Math.max(80, Math.floor(el.clientWidth))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const trace = sched.getTrace();
  const count = Math.floor(width / (BAR + GAP));
  const recs = trace.slice(-count);
  const sel = store.selectedFrame;
  const picked = sel === null ? null : trace.find(r => r.frame === sel) ?? null;
  const live = !control.paused() && sel === null;

  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    c.width = Math.round(width * dpr);
    c.height = Math.round(H * dpr);
    const g = c.getContext('2d');
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, width, H);
    // Twice the budget fills the strip, so the budget line sits half way up.
    const budget = sched.frameBudgetMs;
    const scale = (H - 2) / (budget * 2);
    const x0 = width - recs.length * (BAR + GAP);
    shown.current = recs.map(r => r.frame);
    recs.forEach((r, i) => {
      const x = x0 + i * (BAR + GAP);
      if (r.deferred) {
        g.fillStyle = COL.deferred;
        g.fillRect(x, H - 2, BAR, 2);
      } else {
        const ms = r.actualMs ?? r.predictedMs;
        const h = Math.max(2, Math.min(H - 2, ms * scale));
        g.fillStyle = r.actualMs === null ? COL.pending : ms > r.budgetMs ? COL.over : COL.bar;
        g.fillRect(x, H - h, BAR, h);
      }
      if (r.frame === sel) {
        g.fillStyle = COL.sel;
        g.fillRect(x - 1, 0, BAR + 2, 2);
        g.fillRect(x - 1, H - 2, BAR + 2, 2);
      }
    });
    g.fillStyle = COL.budget;
    g.fillRect(0, H - 1 - budget * scale, width, 1);
  });

  const pick = (clientX: number) => {
    const c = canvas.current;
    if (!c) return;
    const x = clientX - c.getBoundingClientRect().left;
    const x0 = width - shown.current.length * (BAR + GAP);
    const i = Math.floor((x - x0) / (BAR + GAP));
    const frame = shown.current[Math.max(0, Math.min(shown.current.length - 1, i))];
    if (frame === undefined) return;
    if (control.selectFrame(frame) && store.focus !== 'timeline') store.show('timeline');
  };

  return (
    <div className={cn('flex h-10 shrink-0 items-center gap-3 border-b bg-card px-3', className)}>
      <span className="w-[9.5rem] shrink-0 truncate text-[13px] tabular-nums text-muted-foreground max-[760px]:w-[7.5rem]">
        {picked
          ? `Frame ${picked.frame}, ${picked.actualMs === null ? 'not timed yet' : fmtMs(picked.actualMs)}`
          : 'Last frames'}
      </span>
      <div ref={wrap} className="min-w-0 flex-1">
        <canvas
          ref={canvas}
          aria-label="Recent frames. Pick one to pause on it."
          role="img"
          className="block cursor-pointer"
          style={{ width, height: H }}
          onClick={e => pick(e.clientX)}
        />
      </div>
      <Button
        size="sm"
        variant={live ? 'ghost' : 'outline'}
        disabled={live}
        onClick={() => {
          store.selectedFrame = null;
          control.setPaused(false);
          store.bump();
        }}
      >
        <Radio /> Live
      </Button>
    </div>
  );
}
