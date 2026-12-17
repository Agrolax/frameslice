/**
 * The top of the Control room: live numbers from the scene as stat cards, then
 * the scene's own settings (time of day, weather, quality, thread) as
 * segmented controls. Everything here comes from main.ts through the Room.
 */
import { useSyncExternalStore } from "react";
import {
  Camera,
  CloudLightning,
  CloudRain,
  Gauge,
  Layers,
  Leaf,
  Microchip,
  Moon,
  Repeat,
  Snowflake,
  Sprout,
  Sun,
  Sunrise,
  Sunset,
  Tornado,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { withParam, type Room } from "../../room";
import { Tip } from "../bits";

const TIMES = [
  { id: "day", label: "Day", icon: Sun },
  { id: "dusk", label: "Dusk", icon: Sunset },
  { id: "night", label: "Night", icon: Moon },
  { id: "dawn", label: "Dawn", icon: Sunrise },
];
const WEATHERS = [
  { id: "auto", label: "Auto", icon: Repeat },
  { id: "clear", label: "Clear", icon: Sun },
  { id: "rain", label: "Rain", icon: CloudRain },
  { id: "storm", label: "Storm", icon: CloudLightning },
  { id: "snow", label: "Snow", icon: Snowflake },
  { id: "sandstorm", label: "Sand", icon: Tornado },
];
const SEASONS = [
  { id: "auto", label: "Auto", icon: Repeat },
  { id: "spring", label: "Spring", icon: Sprout },
  { id: "summer", label: "Summer", icon: Sun },
  { id: "autumn", label: "Autumn", icon: Leaf },
  { id: "winter", label: "Winter", icon: Snowflake },
];
const QUALITIES = ["low", "medium", "high"];

export type Tone = "good" | "warn" | "bad" | "none";
const TONE_TEXT: Record<Tone, string> = {
  good: "text-ran",
  warn: "text-held",
  bad: "text-starve",
  none: "text-foreground",
};

function fpsTone(fps: number): Tone {
  return fps >= 55 ? "good" : fps >= 30 ? "warn" : "bad";
}
export function frameTone(ms: number): Tone {
  return ms <= 20 ? "good" : ms <= 34 ? "warn" : "bad";
}

export function RoomPanel({ room }: { room: Room }) {
  const s = useSyncExternalStore(room.subscribe, room.getState);
  const st = s.stats;
  const simulated = s.renderer === "Simulated GPU";
  return (
    <div className="grid gap-4">
      <section
        aria-label="Live numbers"
        className="grid grid-cols-[1.4fr_repeat(4,1fr)] gap-2 max-[1000px]:grid-cols-2"
      >
        <RendererCard
          renderer={s.renderer}
          timing={s.timing}
          fallback={s.fallback}
          noScheduler={s.noScheduler}
          gpuName={s.gpuName}
          software={s.software}
        />
        {st ? (
          <>
            <Stat
              label="Frame rate"
              value={Math.round(st.fps).toString()}
              unit="fps"
              tone={fpsTone(st.fps)}
              hint="New pictures per second, over the last two seconds"
            />
            <Stat
              label="Slowest frames"
              value={st.p95Ms.toFixed(0)}
              unit="ms"
              tone={frameTone(st.p95Ms)}
              hint="The slowest 5% of frames took at least this long. 60 fps needs 16.7 ms."
            />
            <Stat
              label="Main thread"
              value={st.mainMs.toFixed(1)}
              unit="ms"
              tone="none"
              note={
                st.workerMs === null
                  ? undefined
                  : `Worker ${st.workerMs.toFixed(1)} ms`
              }
              hint="Main-thread time per frame: the scene loop (unless it runs in the worker), the scheduler and this dashboard"
            />
            <Stat
              label="GPU"
              value={st.gpuMs === null ? "–" : st.gpuMs.toFixed(1)}
              unit={st.gpuMs === null ? "" : "ms"}
              tone="none"
              note={st.gpuMs === null ? "Not timed here" : undefined}
              hint="GPU time per frame, from timer queries where the browser has them"
            />
          </>
        ) : (
          <p className="col-span-4 grid place-items-center rounded-2xl border border-dashed px-4 py-4 text-[14px] text-muted-foreground max-[1000px]:col-span-2">
            {simulated
              ? "No live numbers on the simulated GPU"
              : "Numbers appear after the first second"}
          </p>
        )}
      </section>

      <section
        aria-label="Scene settings"
        className="grid gap-4 lg:grid-cols-2"
      >
        <Card
          title="World"
          aside={
            [
              s.weather === "auto" && s.weatherNow,
              s.season === "auto" && s.live?.season,
            ]
              .filter(Boolean)
              .join(", ") || undefined
          }
        >
          <Field label="Time of day">
            <ToggleGroup
              type="single"
              value={s.time ?? ""}
              onValueChange={(v) => v && room.setTime(v)}
              disabled={!room.actions.setTime}
              aria-label="Time of day"
              className="w-full"
            >
              {TIMES.map((t) => (
                <ToggleGroupItem key={t.id} value={t.id} className="h-10">
                  <t.icon aria-hidden />
                  {t.label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </Field>
          <Field
            label="Weather"
            help="Auto changes the weather every few minutes; the others hold it."
          >
            <ToggleGroup
              type="single"
              value={s.weather}
              onValueChange={(v) => v && room.setWeather(v)}
              disabled={!room.actions.setWeather}
              aria-label="Weather"
              className="w-full"
            >
              {WEATHERS.map((w) => (
                <ToggleGroupItem
                  key={w.id}
                  value={w.id}
                  className="h-10 px-2 max-[420px]:h-14 max-[420px]:flex-col max-[420px]:gap-1 max-[420px]:text-[12px]"
                >
                  <w.icon aria-hidden />
                  <span>{w.label}</span>
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </Field>
          <Field
            label="Season"
            help="Auto runs a year in 8 minutes. Snow settles a few ground tiles at a time."
          >
            <ToggleGroup
              type="single"
              value={s.season}
              onValueChange={(v) => v && room.setSeason(v)}
              disabled={!room.actions.setSeason}
              aria-label="Season"
              className="w-full"
            >
              {SEASONS.map((w) => (
                <ToggleGroupItem
                  key={w.id}
                  value={w.id}
                  className="h-10 px-2 max-[420px]:h-14 max-[420px]:flex-col max-[420px]:gap-1 max-[420px]:text-[12px]"
                >
                  <w.icon aria-hidden />
                  <span>{w.label}</span>
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </Field>
        </Card>

        <RoadCard room={room} />

        <Card title="Display" aside="Reloads the page">
          <Field
            label="Quality"
            help={
              s.qualityLowered
                ? "Lowered by the page to keep up. Pick one to hold it."
                : undefined
            }
          >
            <ToggleGroup
              type="single"
              value={s.quality ?? ""}
              onValueChange={(v) =>
                v && (location.search = withParam("quality", v))
              }
              disabled={!s.quality}
              aria-label="Quality"
              className="w-full"
            >
              {QUALITIES.map((q) => (
                <ToggleGroupItem key={q} value={q} className="h-10 capitalize">
                  <Layers aria-hidden />
                  {q}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </Field>
          <Field
            label="Scene runs on"
            help={
              s.canWorker ? undefined : "This browser cannot draw in a worker."
            }
          >
            <ToggleGroup
              type="single"
              value={
                s.thread === "worker" ? "1" : s.thread === "main" ? "0" : ""
              }
              onValueChange={(v) =>
                v && (location.search = withParam("worker", v))
              }
              disabled={!s.thread}
              aria-label="Scene runs on"
              className="w-full"
            >
              <ToggleGroupItem value="0" className="h-10">
                Main thread
              </ToggleGroupItem>
              <ToggleGroupItem
                value="1"
                className="h-10"
                disabled={!s.canWorker}
              >
                Worker
              </ToggleGroupItem>
            </ToggleGroup>
          </Field>
        </Card>
      </section>
    </div>
  );
}

function RoadCard({ room }: { room: Room }) {
  const s = useSyncExternalStore(room.subscribe, room.getState);
  const l = s.live;
  const waiting = l?.photo === "waiting";
  const cam =
    l?.cameraKmh == null
      ? "No reading yet"
      : `${Math.round(l.cameraKmh)} km/h${l.cameraOver ? ", over the limit" : ""}`;
  return (
    <Card
      title="On the road"
      aside={l ? `${l.landmarks} landmarks built` : undefined}
    >
      <div className="grid grid-cols-2 gap-2">
        <Tip
          text={`A gantry over the road reads the jeep's speed. The limit is ${l?.speedLimit ?? 60} km/h. If the landmarks job is skipped while the jeep passes, the camera misses it.`}
        >
          <div className="grid content-between gap-2 rounded-xl border p-4">
            <span className="flex items-center gap-2 text-[13px] text-muted-foreground">
              <Gauge className="size-4" aria-hidden />
              Speed camera
            </span>
            <span
              className={cn(
                "num text-[18px] font-semibold",
                l?.cameraOver ? "text-starve" : "text-foreground",
              )}
            >
              {cam}
            </span>
            <span className="text-[13px] text-muted-foreground">
              {l && l.camerasMissed > 0
                ? `Missed ${l.camerasMissed}`
                : l?.cameraAgo != null
                  ? `${Math.round(l.cameraAgo)} s ago`
                  : "Every 640 m"}
            </span>
          </div>
        </Tip>
        <Tip text="Mud builds on the jeep on wet ground and at lake edges, and wears off on dry road.">
          <div className="grid content-between gap-2 rounded-xl border p-4">
            <span className="text-[13px] text-muted-foreground">
              Mud on the jeep
            </span>
            <span className="num text-[18px] font-semibold">
              {l ? `${Math.round(l.dirt * 100)}%` : "–"}
            </span>
            <span className="text-[13px] text-muted-foreground">
              {l ? `Snow ${Math.round(l.snow * 100)}%` : ""}
            </span>
          </div>
        </Tip>
      </div>
      <Field
        label="Photo"
        help="A large still without the minimap. It is the lowest-priority job, so it waits until the frame has room."
      >
        <div className="flex flex-wrap items-center gap-4">
          <Button
            onClick={() => room.takePhoto()}
            disabled={!room.actions.takePhoto || waiting}
            className="h-10"
          >
            <Camera aria-hidden />
            {waiting ? "Waiting for room" : "Take photo"}
          </Button>
          <span
            className="num text-[13px] text-muted-foreground"
            aria-live="polite"
          >
            {waiting ? `Waited ${l!.photoWaited} frames` : (s.photoNote ?? "")}
          </span>
        </div>
      </Field>
    </Card>
  );
}

const SOFTWARE_TIP =
  "The browser is drawing on the CPU, not the graphics card, so every frame is slow whatever the scheduler does. Check chrome://gpu: hardware acceleration may be off, or the graphics driver may be blocked.";

function RendererCard(p: {
  renderer: string;
  timing: string;
  fallback: string;
  noScheduler: boolean;
  gpuName: string | null;
  software: boolean;
}) {
  const webgpu = p.renderer === "WebGPU" && !p.software;
  const sim = p.renderer === "Simulated GPU";
  const bad = p.software && !sim;
  const sub = sim
    ? "No 3D view yet"
    : bad
      ? "Software: drawing on the CPU"
      : p.noScheduler
        ? "No scheduler"
        : p.fallback
          ? "Fell back from WebGPU"
          : `Timed with ${p.timing}`;
  const card = (
    <div
      className={cn(
        "grid content-between gap-2 rounded-2xl border p-4 max-[1000px]:col-span-2",
        bad
          ? "border-starve/40 bg-starve/10"
          : webgpu
            ? "border-ran/40 bg-ran/10"
            : sim
              ? "bg-card"
              : "border-held/40 bg-held/10",
      )}
    >
      <span className="text-[13px] text-muted-foreground">Renderer</span>
      <span className="flex items-center gap-2 font-display text-[32px] leading-none font-semibold tracking-tight">
        <Microchip
          className={cn(
            "size-6",
            bad
              ? "text-starve"
              : webgpu
                ? "text-ran"
                : sim
                  ? "text-muted-foreground"
                  : "text-held",
          )}
          aria-hidden
        />
        {p.renderer}
      </span>
      <span className="text-[13px] text-muted-foreground">
        {sub}
        {p.gpuName && !sim && (
          <span className="block truncate" title={p.gpuName}>
            {p.gpuName}
          </span>
        )}
      </span>
    </div>
  );
  const tip = bad ? SOFTWARE_TIP : p.fallback;
  return tip ? <Tip text={tip}>{card}</Tip> : card;
}

export function Stat(p: {
  label: string;
  value: string;
  unit: string;
  tone: Tone;
  note?: string | undefined;
  hint: string;
}) {
  return (
    <Tip text={p.hint}>
      <div className="grid content-between gap-2 rounded-2xl border bg-card p-4">
        <span className="text-[13px] text-muted-foreground">{p.label}</span>
        <span className="flex items-baseline gap-1">
          <span
            className={cn(
              "num font-display text-[32px] leading-none font-semibold tracking-tight",
              TONE_TEXT[p.tone],
            )}
          >
            {p.value}
          </span>
          {p.unit && (
            <span className="text-[14px] text-muted-foreground">{p.unit}</span>
          )}
        </span>
        <span className="min-h-4 text-[13px] leading-4 text-muted-foreground">
          {p.note ?? ""}
        </span>
      </div>
    </Tip>
  );
}

export function Card(p: {
  title: string;
  aside?: string | undefined;
  children: React.ReactNode;
}) {
  return (
    <div className="grid content-start gap-4 rounded-2xl border bg-card p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2">
        <h3 className="font-display text-[18px] font-semibold tracking-[-0.01em]">
          {p.title}
        </h3>
        {p.aside && (
          <span className="text-[13px] text-muted-foreground">{p.aside}</span>
        )}
      </div>
      {p.children}
    </div>
  );
}

export function Field(p: {
  label: string;
  help?: string | undefined;
  children: React.ReactNode;
}) {
  return (
    <div className="grid gap-2">
      <span className="text-[14px] font-medium">{p.label}</span>
      {p.children}
      {p.help && (
        <p className="text-[13px] leading-4 text-muted-foreground">{p.help}</p>
      )}
    </div>
  );
}
