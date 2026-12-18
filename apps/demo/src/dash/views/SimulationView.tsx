/**
 * Simulation: artificial load that is real work on this device (CPU busy work,
 * extra GPU passes, Power save), the governor that picks the policy from the
 * load, and dynamic resolution. Every number here is measured on the scene's
 * thread; nothing is scaled or made up.
 */
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  BatteryLow,
  Cpu,
  Gauge,
  History,
  Microchip,
  RotateCcw,
  ScanLine,
  Sparkles,
  Timer,
  Weight,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import type { LabStore } from "../../lab";
import type { LabReport, LabSample } from "../../tuner";
import { useDash } from "../bits";
import { Stat, frameTone, type Tone } from "./RoomPanel";

/** Policy colours: categorical slots in a fixed order, one per policy, never reused for anything else. */
export const POLICY_COLOR: Record<string, string> = {
  FCFS: "#6e6e6e",
  "Round Robin": "#a6a6a6",
  SJF: "#d6d6d6",
  "Priority + aging": "#e8833a",
  Priority: "#8a8a8a",
};
const policyColor = (p: string) => POLICY_COLOR[p] ?? "#8a8a8a";

export const CPU_MAX_MS = 20;
export const GPU_MAX_PASSES = 48;

/** The governor's frame chart and switch log, for the Bench workspace. */
export function LabCharts() {
  const { opts } = useDash();
  const lab = opts.lab;
  const r = useSyncExternalStore(lab?.subscribe ?? noSub, lab?.getState ?? noState);
  if (!lab?.live || !r) return null;
  return (
    <div className="grid gap-4">
      <FrameChart r={r} />
      <SwitchLog r={r} />
    </div>
  );
}
const noSub = () => () => {};
const noState = () => null;

export function SimulationView() {
  const { opts } = useDash();
  if (!opts.lab)
    return (
      <Empty>
        The Simulation needs the 3D scene. It appears here once the scene has
        loaded.
      </Empty>
    );
  return <Lab lab={opts.lab} />;
}

function Empty({ children }: { children: ReactNode }) {
  return (
    <p className="grid max-w-[1100px] place-items-center rounded-[4px] border border-dashed px-4 py-8 text-[15px] text-muted-foreground">
      {children}
    </p>
  );
}

function Lab({ lab }: { lab: LabStore }) {
  const r = useSyncExternalStore(lab.subscribe, lab.getState);
  if (!lab.live || !r)
    return (
      <Empty>
        The Simulation needs the 3D scene. It appears here once the scene has
        loaded.
      </Empty>
    );
  const s = r.settings;
  const loaded = s.cpuMs > 0 || s.gpuLoad > 0 || s.powerSave;
  return (
    <div className="grid max-w-[1100px] gap-6">
      <header className="grid gap-2">
        <h2 className="font-display text-[24px] font-semibold tracking-[-0.015em]">
          Simulation
        </h2>
        <p className="max-w-[70ch] text-[15px] text-muted-foreground">
          Extra work this device really does, standing in for a bigger game. The
          frame times are measured, not made up.
        </p>
      </header>

      <section
        aria-label="Live numbers"
        className="grid grid-cols-5 gap-2 max-[1000px]:grid-cols-2"
      >
        <Stat
          label="Slowest 5%"
          value={r.stats.p95Ms.toFixed(0)}
          unit="ms"
          tone={frameTone(r.stats.p95Ms)}
          hint="95th percentile frame time over the last two seconds"
        />
        <Stat
          label="Slowest 1%"
          value={r.stats.p99Ms.toFixed(0)}
          unit="ms"
          tone={frameTone(r.stats.p99Ms)}
          hint="99th percentile frame time: the worst hitches"
        />
        <Stat
          label="Missed frames"
          value={r.stats.missesPerMin.toFixed(0)}
          unit="a minute"
          tone={missTone(r.stats.missesPerMin)}
          hint="Frames more than half a frame late, or with no new picture, scaled to a minute"
        />
        <Stat
          label="Minimap waited"
          value={(r.stats.minimapWaitMs / 1000).toFixed(1)}
          unit="s"
          tone={
            r.stats.minimapWaitMs > 2000
              ? "bad"
              : r.stats.minimapWaitMs > 500
                ? "warn"
                : "good"
          }
          note="Longest, last 10 s"
          hint="The longest the minimap went without an update in the last 10 seconds. It has the lowest priority, so it starves first."
        />
        <Stat
          label="Resolution"
          value={Math.round(r.scale * 100).toString()}
          unit="%"
          tone={r.scale < 1 ? "warn" : "none"}
          note={s.dynRes ? "Dynamic" : "Fixed"}
          hint="Share of the normal pixel width and height the scene draws"
        />
      </section>

      <section className="grid gap-4 lg:grid-cols-2">
        <Card
          icon={Weight}
          title="Artificial load"
          aside={
            loaded && (
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  lab.set({ cpuMs: 0, gpuLoad: 0, powerSave: false })
                }
              >
                <RotateCcw />
                Clear
              </Button>
            )
          }
        >
          <Knob
            icon={Cpu}
            label="CPU work"
            value={s.cpuMs === 0 ? "Off" : `${s.cpuMs} ms a frame`}
            help="Busy work on the scene’s thread, like a bigger game’s physics and AI."
            max={CPU_MAX_MS}
            v={s.cpuMs}
            onChange={(v) => lab.set({ cpuMs: v })}
          />
          <Knob
            icon={Microchip}
            label="GPU work"
            value={s.gpuLoad === 0 ? "Off" : `${s.gpuLoad} passes`}
            help="Full-screen noise passes inside the draw job, like heavier lighting. Fewer pixels make them cheaper."
            max={GPU_MAX_PASSES}
            v={s.gpuLoad}
            onChange={(v) => lab.set({ gpuLoad: v })}
          />
          <Toggle
            icon={BatteryLow}
            label="Power save"
            help="30 fps and a 33 ms budget, like a phone on low battery."
            on={s.powerSave}
            onChange={(on) => lab.set({ powerSave: on })}
          />
        </Card>

        <Card icon={Sparkles} title="Governor">
          <Toggle
            icon={Gauge}
            label="Pick the policy for me"
            help="Twice a second it reads the load, missed frames and the longest wait, then picks FCFS, Round Robin, SJF or aging. It holds each pick for at least 2 s."
            on={s.auto}
            onChange={(on) => lab.set({ auto: on })}
          >
            <Now
              color={policyColor(r.policy)}
              title={r.policy}
              sub={
                s.auto
                  ? /load/i.test(r.reason)
                    ? r.reason
                    : `${cap(r.load)} load. ${r.reason}`
                  : "Picked by hand. Turn this on to let the load decide."
              }
            />
          </Toggle>
          <Toggle
            icon={ScanLine}
            label="Dynamic resolution"
            help="Draws fewer pixels when the GPU runs over, down to half, and more again when there is room."
            on={s.dynRes}
            onChange={(on) => lab.set({ dynRes: on })}
          >
            <Now
              color="var(--pine)"
              title={`${Math.round(r.scale * 100)}% pixels`}
              sub={r.scaleReason}
            />
          </Toggle>
        </Card>
      </section>

      <FrameChart r={r} />
      <SwitchLog r={r} />
    </div>
  );
}

function missTone(n: number): Tone {
  return n < 30 ? "good" : n < 300 ? "warn" : "bad";
}

const cap = (x: string) => (x ? x[0]!.toUpperCase() + x.slice(1) : x);

function Card(p: {
  icon: typeof Gauge;
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  const Icon = p.icon;
  return (
    <div className="grid content-start gap-6 rounded-[4px] border bg-card p-4">
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h3 className="flex items-center gap-2 font-display text-[18px] font-semibold tracking-[-0.01em]">
          <Icon className="size-[18px] text-pine" aria-hidden />
          {p.title}
        </h3>
        {p.aside}
      </div>
      {p.children}
    </div>
  );
}

function Knob(p: {
  icon: typeof Gauge;
  label: string;
  value: string;
  help: string;
  max: number;
  v: number;
  onChange: (v: number) => void;
}) {
  const Icon = p.icon;
  return (
    <div className="grid gap-2">
      <div className="flex items-baseline justify-between gap-4">
        <span className="flex items-center gap-2 text-[15px] font-medium">
          <Icon className="size-4 text-muted-foreground" aria-hidden />
          {p.label}
        </span>
        <span className="num font-display text-[17px] font-semibold">
          {p.value}
        </span>
      </div>
      <Slider
        aria-label={p.label}
        min={0}
        max={p.max}
        step={1}
        value={[p.v]}
        onValueChange={([v]) => p.onChange(v ?? 0)}
      />
      <p className="text-[13px] text-muted-foreground">{p.help}</p>
    </div>
  );
}

function Toggle(p: {
  icon: typeof Gauge;
  label: string;
  help: string;
  on: boolean;
  onChange: (on: boolean) => void;
  children?: ReactNode;
}) {
  const Icon = p.icon;
  const id = `lab-${p.label.replace(/\W+/g, "-").toLowerCase()}`;
  return (
    <div className="grid gap-2">
      <div className="flex items-center justify-between gap-4">
        <label
          htmlFor={id}
          className="flex items-center gap-2 text-[15px] font-medium"
        >
          <Icon className="size-4 text-muted-foreground" aria-hidden />
          {p.label}
        </label>
        <Switch id={id} checked={p.on} onCheckedChange={p.onChange} />
      </div>
      <p className="text-[13px] text-muted-foreground">{p.help}</p>
      {p.children}
    </div>
  );
}

function Now(p: { color: string; title: string; sub: string }) {
  return (
    <div className="flex gap-2 rounded-[4px] bg-muted/60 px-4 py-2">
      <span
        aria-hidden
        className="mt-[7px] size-2.5 shrink-0 rounded-full"
        style={{ background: p.color }}
      />
      <div className="grid gap-0.5">
        <span className="text-[15px] font-semibold">{p.title}</span>
        <span className="text-[13px] leading-snug text-muted-foreground">
          {p.sub}
        </span>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ chart

const PLOT_H = 160;
const BAND_H = 12;
const PAD = { l: 48, r: 8, t: 8, b: 24 };
const H_ALL = PAD.t + PLOT_H + 8 + BAND_H + PAD.b;

/** The chart is drawn at its real width, so its text stays at 11 px on every screen. */
function useWidth<T extends HTMLElement>(fallback: number) {
  const ref = useRef<T>(null);
  const [w, setW] = useState(fallback);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      const next = Math.round(e!.contentRect.width);
      if (next > 0) setW(next);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

export function FrameChart({ r }: { r: LabReport }) {
  const [hover, setHover] = useState<number | null>(null);
  const [box, W] = useWidth<HTMLDivElement>(640);
  const samples = r.samples.filter((x) => x.frameMs > 0 && x.t >= r.now - 30);
  const policies = [...new Set(samples.map((x) => x.policy))];
  const span = 30;
  const t1 = r.now;
  const t0 = t1 - span;
  // Long stalls would flatten everything else, so the scale stops at six frames' worth.
  const cap = r.targetMs * 6;
  const peak = Math.max(
    r.targetMs * 2,
    ...samples.map((x) => Math.max(x.frameMs, x.p95Ms)),
  );
  const clipped = peak > cap;
  const yMax = Math.min(peak * 1.1, cap);
  const x = (t: number) => PAD.l + ((t - t0) / span) * (W - PAD.l - PAD.r);
  const y = (ms: number) =>
    PAD.t + PLOT_H - (Math.min(ms, yMax) / yMax) * PLOT_H;
  const line = (f: (s: LabSample) => number) =>
    samples
      .map(
        (s, i) => `${i ? "L" : "M"}${x(s.t).toFixed(1)},${y(f(s)).toFixed(1)}`,
      )
      .join("");
  const ticks = niceTicks(yMax);
  const bandY = PAD.t + PLOT_H + 8;
  const h = hover !== null ? samples[hover] : undefined;

  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!samples.length) return;
    const box = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W;
    let best = 0;
    for (let i = 1; i < samples.length; i++)
      if (Math.abs(x(samples[i]!.t) - px) < Math.abs(x(samples[best]!.t) - px))
        best = i;
    setHover(best);
  };

  return (
    <section aria-label="Frame time" className="rounded-[4px] border bg-card p-4">
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2">
        <h3 className="flex items-center gap-2 font-display text-[18px] font-semibold tracking-[-0.01em]">
          <Timer className="size-[18px] text-pine" aria-hidden />
          Frame time, last 30 s
        </h3>
        <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-muted-foreground">
          <li className="flex items-center gap-2">
            <span
              aria-hidden
              className="h-0.5 w-4 rounded-full bg-foreground"
            />
            Average
          </li>
          <li className="flex items-center gap-2">
            <span
              aria-hidden
              className="h-0.5 w-4 rounded-full bg-muted-foreground/60"
            />
            Slowest 5%
          </li>
          {policies.map((p) => (
            <li key={p} className="flex items-center gap-2">
              <span
                aria-hidden
                className="size-2.5 rounded-sm"
                style={{ background: policyColor(p) }}
              />
              {p}
            </li>
          ))}
        </ul>
      </div>
      <div ref={box}>
        {samples.length < 2 ? (
          <p className="grid h-[180px] place-items-center text-[14px] text-muted-foreground">
            The chart fills in over the next few seconds
          </p>
        ) : (
          <div className="relative">
            <svg
              viewBox={`0 0 ${W} ${H_ALL}`}
              width={W}
              height={H_ALL}
              className="block w-full touch-none select-none"
              role="img"
              aria-label={`Frame time over the last 30 seconds, average about ${samples.at(-1)!.frameMs.toFixed(0)} ms`}
              onPointerMove={onMove}
              onPointerLeave={() => setHover(null)}
            >
              {ticks.map((t) => (
                <g key={t}>
                  <line
                    x1={PAD.l}
                    x2={W - PAD.r}
                    y1={y(t)}
                    y2={y(t)}
                    stroke="var(--border)"
                    strokeWidth={1}
                  />
                  <text
                    x={PAD.l - 8}
                    y={y(t) + 4}
                    textAnchor="end"
                    fontSize={11}
                    fill="var(--muted-foreground)"
                  >
                    {t}
                  </text>
                </g>
              ))}
              <line
                x1={PAD.l}
                x2={W - PAD.r}
                y1={y(r.targetMs)}
                y2={y(r.targetMs)}
                stroke="var(--foreground)"
                strokeOpacity={0.45}
                strokeDasharray="4 4"
                strokeWidth={1}
              />
              <text
                x={W - PAD.r}
                y={y(r.targetMs) - 4}
                textAnchor="end"
                fontSize={11}
                fill="var(--muted-foreground)"
              >
                {r.targetMs.toFixed(1)} ms target
              </text>
              <path
                d={line((s) => s.p95Ms)}
                fill="none"
                stroke="var(--muted-foreground)"
                strokeOpacity={0.6}
                strokeWidth={2}
                strokeLinejoin="round"
              />
              <path
                d={line((s) => s.frameMs)}
                fill="none"
                stroke="var(--foreground)"
                strokeWidth={2}
                strokeLinejoin="round"
              />
              {samples.map((s, i) => {
                const next = samples[i + 1];
                const xa =
                  i === 0 ? x(s.t) : (x(samples[i - 1]!.t) + x(s.t)) / 2;
                const xb = next ? (x(s.t) + x(next.t)) / 2 : x(s.t);
                return (
                  <rect
                    key={i}
                    x={xa}
                    y={bandY}
                    width={Math.max(0, xb - xa)}
                    height={BAND_H}
                    fill={policyColor(s.policy)}
                  />
                );
              })}
              <text
                x={PAD.l - 8}
                y={bandY + BAND_H - 2}
                textAnchor="end"
                fontSize={11}
                fill="var(--muted-foreground)"
              >
                Policy
              </text>
              {[30, 20, 10, 0].map((ago) => (
                <text
                  key={ago}
                  x={x(t1 - ago)}
                  y={H_ALL - 6}
                  textAnchor={
                    ago === 30 ? "start" : ago === 0 ? "end" : "middle"
                  }
                  fontSize={11}
                  fill="var(--muted-foreground)"
                >
                  {ago === 0 ? "now" : `${ago} s ago`}
                </text>
              ))}
              {h && (
                <g>
                  <line
                    x1={x(h.t)}
                    x2={x(h.t)}
                    y1={PAD.t}
                    y2={bandY + BAND_H}
                    stroke="var(--foreground)"
                    strokeOpacity={0.35}
                    strokeWidth={1}
                  />
                  <circle
                    cx={x(h.t)}
                    cy={y(h.frameMs)}
                    r={4}
                    fill="var(--card)"
                    stroke="var(--foreground)"
                    strokeWidth={2}
                  />
                </g>
              )}
            </svg>
            {clipped && (
              <p className="mt-2 text-[12px] text-muted-foreground">
                Frames slower than {Math.round(cap)} ms run off the top
              </p>
            )}
            {h && (
              <div
                className="pointer-events-none absolute top-2 z-10 grid gap-0.5 rounded-[4px] border bg-popover px-2 py-1 text-[12px]"
                style={{
                  left: `${(x(h.t) / W) * 100}%`,
                  transform:
                    x(h.t) > W / 2
                      ? "translateX(calc(-100% - 8px))"
                      : "translateX(8px)",
                }}
              >
                <span className="font-semibold">
                  {(t1 - h.t).toFixed(0)} s ago
                </span>
                <span>Average {h.frameMs.toFixed(1)} ms</span>
                <span>Slowest 5% {h.p95Ms.toFixed(1)} ms</span>
                <span>{h.policy}</span>
                <span>{Math.round(h.scale * 100)}% pixels</span>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

function niceTicks(max: number): number[] {
  // About four lines: a step of 1, 2, 2.5 or 5 times a power of ten.
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(Math.max(raw, 0.001)));
  const step =
    [1, 2, 2.5, 5, 10].map((m) => m * mag).find((v) => v >= raw) ?? 10 * mag;
  const out: number[] = [];
  for (let t = 0; t <= max; t += step) out.push(t);
  return out;
}

export function SwitchLog({ r }: { r: LabReport }) {
  const items = [...r.switches].reverse();
  return (
    <section aria-label="Changes" className="rounded-[4px] border bg-card p-4">
      <h3 className="mb-4 flex items-center gap-2 font-display text-[18px] font-semibold tracking-[-0.01em]">
        <History className="size-[18px] text-pine" aria-hidden />
        Changes
      </h3>
      {items.length === 0 ? (
        <p className="text-[14px] text-muted-foreground">
          {r.settings.auto || r.settings.dynRes
            ? "Nothing changed yet. Add load above to see it react."
            : "Turn on the governor or dynamic resolution to see what they change and why."}
        </p>
      ) : (
        <ol className="grid gap-2">
          {items.map((c, i) => (
            <li
              key={`${c.t}-${i}`}
              className={cn(
                "flex items-start gap-2 rounded-[4px] px-2 py-2",
                i === 0 && "bg-muted/60",
              )}
            >
              <span
                aria-hidden
                className="mt-[7px] size-2.5 shrink-0 rounded-full"
                style={{
                  background:
                    c.kind === "policy" ? policyColor(c.to) : "var(--pine)",
                }}
              />
              <div className="grid min-w-0 flex-1 gap-0.5">
                <span className="text-[15px] font-semibold">
                  {c.kind === "policy" ? c.to : `${c.to} pixels`}
                </span>
                <span className="text-[13px] leading-snug text-muted-foreground">
                  Was {c.kind === "policy" ? c.from : `${c.from}`}. {c.reason}
                </span>
              </div>
              <span className="num shrink-0 text-[13px] text-muted-foreground">
                {Math.max(0, r.now - c.t).toFixed(0)} s ago
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
