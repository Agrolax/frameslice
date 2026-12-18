import { useMemo } from 'react';
import rough from 'roughjs';
import { ChartGantt, Waypoints } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { HealthPill, H, useDash } from '../bits';
import { buildGraph, buildMonitorRows, type Graph, type GraphEdge, type GraphNode, type Health } from '../model';

const gen = rough.generator();

const JOB_RX = 82;
const JOB_RY = 30;
const RES_W = 190;
const RES_H = 70;

const INK = '#e6e6e6';
const PAPER = '#2b2b2b';
const EDGE: Record<GraphEdge['kind'], { stroke: string; dash?: string; width: number; word: string }> = {
  holds: { stroke: '#b4b4b4', width: 2.2, word: 'holds' },
  wants: { stroke: '#e8833a', width: 2, dash: '7 6', word: 'asks for' },
  'waits-work': { stroke: '#8a8a8a', width: 1.6, dash: '3 6', word: 'waits for' },
  'waits-dep': { stroke: '#e8833a', width: 2, dash: '7 6', word: 'waits for' },
  dep: { stroke: '#6e6e6e', width: 1.4, word: 'reads' },
};
const HEALTH_FILL: Record<Health, string> = {
  running: '#4a4a4a',
  ok: '#3a3a3a',
  idle: '#303030',
  slow: '#3a3a3a',
  starving: '#5a3a22',
  locked: '#6b4022',
  done: '#2b2b2b',
};

/** Same seed every redraw, so the shapes hold still while the data moves. */
function seedOf(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) % 2 ** 31 || 1;
}

function paths(d: ReturnType<typeof gen.rectangle>) {
  return gen.toPaths(d);
}

export function GraphView() {
  const store = useDash();
  const { sched, opts } = store;
  const graph = useMemo(
    () => buildGraph(sched.getJobs(), sched.getTrace(), { labels: opts.labels, kinds: opts.kinds, slots: opts.slots, lockLabels: opts.deadlock?.locks, capacity: opts.deadlock?.resources }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [store.version],
  );
  const picked = graph.nodes.find(n => n.jobId !== undefined && n.jobId === store.selectedJob) ?? null;

  return (
    <div className="grid gap-4">
      <H icon={Waypoints} aside="The newest frame, as a resource-allocation graph">
        Who holds what, who waits
      </H>
      <div className="grid gap-4">
        <Sketch graph={graph} minWidth={600} />
        <aside className="grid gap-4 md:grid-cols-2">
          <Notation />
          {picked ? <Picked n={picked} /> : <p className="text-[13.5px] text-muted-foreground">Click a job to see why it is where it is.</p>}
        </aside>
      </div>
    </div>
  );
}

/** The graph in plain 1 px lines (roughjs with no roughness). Jobs are clickable. */
export function Sketch({ graph, minWidth, label }: { graph: Graph; minWidth: number; label?: string }) {
  const store = useDash();
  return (
    <div className="overflow-x-auto rounded-[4px] border bg-card">
      <svg
        viewBox={`0 0 ${graph.width} ${graph.height}`}
        className="block h-auto w-full"
        style={{ minWidth }}
        role="img"
        aria-label={label ?? 'Jobs as circles, resources as boxes. Solid arrows: a job holds the resource. Dashed arrows: a job is asking for it.'}
      >
        <defs>
          {Object.entries(EDGE).map(([k, e]) => (
            <marker key={k} id={`arrow-${k}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M 0 1 L 9 5 L 0 9" fill="none" stroke={e.stroke} strokeWidth="1.6" strokeLinecap="round" />
            </marker>
          ))}
          <marker id="arrow-hot" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 1 L 9 5 L 0 9" fill="none" stroke={HOT} strokeWidth="1.8" strokeLinecap="round" />
          </marker>
        </defs>
        <Edges graph={graph} />
        {graph.nodes.map(n => (n.kind === 'resource' ? <Resource key={n.id} n={n} /> : <Job key={n.id} n={n} on={n.jobId === store.selectedJob} />))}
      </svg>
    </div>
  );
}

const HOT = '#e8833a';

function Edges({ graph }: { graph: Graph }) {
  const at = new Map(graph.nodes.map(n => [n.id, n]));
  return (
    <g>
      {graph.edges.map(e => {
        const a = at.get(e.from);
        const b = at.get(e.to);
        if (!a || !b) return null;
        const p = trim(a, b);
        const base = EDGE[e.kind];
        const look = e.hot ? { ...base, stroke: HOT, width: base.width + 1 } : base;
        // A slight bend reads as hand drawn and keeps two edges between the same pair apart.
        const mx = (p.x1 + p.x2) / 2 + (p.y2 - p.y1) * 0.06;
        const my = (p.y1 + p.y2) / 2 - (p.x2 - p.x1) * 0.06;
        const d = gen.curve(
          [
            [p.x1, p.y1],
            [mx, my],
            [p.x2, p.y2],
          ],
          { seed: seedOf(e.id), roughness: 0, bowing: 0, stroke: look.stroke, strokeWidth: look.width },
        );
        const [path] = paths(d);
        return (
          <g key={e.id}>
            <path
              d={path?.d}
              fill="none"
              stroke={look.stroke}
              strokeWidth={look.width}
              strokeDasharray={look.dash}
              strokeLinecap="round"
              markerEnd={`url(#arrow-${e.hot ? 'hot' : e.kind})`}
            />
            {e.label && (
              <text x={mx} y={my - 6} textAnchor="middle" fontSize={12} fill={look.stroke} paintOrder="stroke" stroke={PAPER} strokeWidth={4}>
                {e.label}
              </text>
            )}
          </g>
        );
      })}
    </g>
  );
}

/** Line endpoints pulled back to the edge of each shape. */
function trim(a: GraphNode, b: GraphNode) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const reach = (n: GraphNode, sx: number, sy: number) => {
    if (n.kind === 'job') return 1 / Math.sqrt((sx * sx) / (JOB_RX * JOB_RX) + (sy * sy) / (JOB_RY * JOB_RY));
    const tx = Math.abs(sx) > 1e-6 ? RES_W / 2 / Math.abs(sx) : Infinity;
    const ty = Math.abs(sy) > 1e-6 ? RES_H / 2 / Math.abs(sy) : Infinity;
    return Math.min(tx, ty);
  };
  const ra = reach(a, ux, uy) + 4;
  const rb = reach(b, ux, uy) + 8;
  return { x1: a.x + ux * ra, y1: a.y + uy * ra, x2: b.x - ux * rb, y2: b.y - uy * rb };
}

function Job({ n, on }: { n: GraphNode; on: boolean }) {
  const store = useDash();
  const fill = HEALTH_FILL[n.health ?? 'ok'];
  const shape = paths(
    gen.ellipse(n.x, n.y, JOB_RX * 2, JOB_RY * 2, {
      seed: seedOf(n.id),
      roughness: 0, bowing: 0,
      stroke: on ? '#e8833a' : INK,
      strokeWidth: on ? 2.6 : 1.4,
      fill,
      fillStyle: 'solid',
      hachureGap: 6,
      fillWeight: 1.2,
    }),
  );
  return (
    <g
      role="button"
      tabIndex={0}
      aria-label={`${n.label}: ${n.sub}`}
      className="cursor-pointer outline-none [&:focus-visible>path:last-of-type]:stroke-[#e8833a]"
      onClick={() => store.set('selectedJob', n.jobId ?? null)}
      onKeyDown={e => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), store.set('selectedJob', n.jobId ?? null))}
    >
      <ellipse cx={n.x} cy={n.y} rx={JOB_RX} ry={JOB_RY} fill={PAPER} />
      {shape.map((p, i) => (
        <path key={i} d={p.d} stroke={p.stroke} strokeWidth={p.strokeWidth} fill={p.fill ?? 'none'} />
      ))}
      <circle cx={n.x - JOB_RX + 18} cy={n.y - 6} r={5} fill={n.color} stroke={INK} strokeWidth={1} />
      <text x={n.x + 6} y={n.y - 2} textAnchor="middle" fontSize={14} fontWeight={500} fill={INK}>
        {n.label}
      </text>
      <text x={n.x + 6} y={n.y + 17} textAnchor="middle" fontSize={11.5} fill="#a6a6a6">
        {n.sub}
      </text>
    </g>
  );
}

function Resource({ n }: { n: GraphNode }) {
  const x = n.x - RES_W / 2;
  const y = n.y - RES_H / 2;
  const box = paths(gen.rectangle(x, y, RES_W, RES_H, { seed: seedOf(n.id), roughness: 0, bowing: 0, stroke: INK, strokeWidth: 1.8, fill: PAPER, fillStyle: 'solid' }));
  const load = Math.max(0, Math.min(1, n.load ?? 0));
  const bar = load > 0 ? paths(gen.rectangle(x + 12, y + RES_H - 18, (RES_W - 24) * load, 8, { seed: seedOf(n.id + 'b'), roughness: 0, bowing: 0, stroke: 'none', fill: n.color, fillStyle: 'solid' })) : [];
  return (
    <g aria-label={`${n.label}: ${n.sub}`}>
      {box.map((p, i) => (
        <path key={i} d={p.d} stroke={p.stroke} strokeWidth={p.strokeWidth} fill={p.fill ?? 'none'} />
      ))}
      <rect x={x + 12} y={y + RES_H - 18} width={RES_W - 24} height={8} rx={2} fill="#eef2ea" />
      {bar.map((p, i) => (
        <path key={i} d={p.d} fill={n.color} stroke="none" />
      ))}
      <text x={n.x} y={y + 25} textAnchor="middle" fontSize={14} fontWeight={600} fill={INK}>
        {n.label}
      </text>
      <text x={n.x} y={y + 42} textAnchor="middle" fontSize={11.5} fill="#a6a6a6">
        {n.sub}
      </text>
    </g>
  );
}

function Notation() {
  const rows: [string, React.ReactNode][] = [
    ['a job (a process)', <ellipse cx="14" cy="9" rx="12" ry="7" fill="#cfe3f5" stroke={INK} strokeWidth="1.2" />],
    ['a resource jobs share', <rect x="2" y="2" width="24" height="14" fill="#fff" stroke={INK} strokeWidth="1.4" />],
    ['holds it (resource → job)', <line x1="2" y1="9" x2="26" y2="9" stroke={EDGE.holds.stroke} strokeWidth="2.2" />],
    ['asks for it, no turn yet', <line x1="2" y1="9" x2="26" y2="9" stroke={EDGE.wants.stroke} strokeWidth="2" strokeDasharray="5 4" />],
    ['waiting for new work', <line x1="2" y1="9" x2="26" y2="9" stroke={EDGE['waits-work'].stroke} strokeWidth="1.6" strokeDasharray="2 4" />],
  ];
  return (
    <div className="rounded-[4px] border bg-card p-3.5 text-[13px]">
      <p className="mb-2 font-display text-[15px] font-semibold">How to read it</p>
      <ul className="grid gap-2">
        {rows.map(([t, s]) => (
          <li key={t} className="flex items-center gap-2">
            <svg width="28" height="18" aria-hidden>
              {s}
            </svg>
            {t}
          </li>
        ))}
      </ul>
      <p className="mt-2 text-muted-foreground">
        The same picture OS books use for deadlock: a cycle of “holds” and “asks for” arrows would mean every job in it waits on another forever.
      </p>
    </div>
  );
}

function Picked({ n }: { n: GraphNode }) {
  const store = useDash();
  const row = buildMonitorRows(store.sched.getJobs(), store.sched.getTrace(), { labels: store.opts.labels, kinds: store.opts.kinds }).find(r => r.id === n.jobId);
  if (!row) return null;
  return (
    <div className="rounded-[4px] border bg-card p-3.5">
      <p className="font-display text-lg font-semibold">{row.label}</p>
      <div className="mt-1">{!row.mandatory && <HealthPill health={row.health} />}</div>
      <p className="mt-2 text-[13.5px] text-muted-foreground">{n.sub}.</p>
      {store.opts.effects?.[row.name] && <p className={cn('mt-2 text-[13.5px]')}>When it does not run, {store.opts.effects[row.name]}.</p>}
      <Button size="sm" variant="outline" className="mt-4" onClick={() => store.go('timeline')}>
        <ChartGantt />
        Open its trace
      </Button>
    </div>
  );
}
