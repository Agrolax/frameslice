/**
 * Demo entry. Wires the three parts together:
 *   scheduler core (@frameslice/core)  ->  decides which jobs run each frame
 *   adapter (Three.js or fake)          ->  runs the chosen batch on the GPU
 *   dashboard (@frameslice/dashboard)   ->  shows PCBs, Gantt and metrics live
 *
 * The page starts on the fake adapter straight away, so the dashboard is never
 * empty. Then it starts the 3D scene in the background, on WebGPU when the
 * browser offers it and on WebGL 2 otherwise. Only once a real batch has
 * finished on the GPU does it switch the dashboard over to the live scene. If
 * anything on that path throws, hangs or reports a GPU error, the simulation
 * keeps running and the note under the scene says what went wrong.
 *
 * Where the scene runs:
 *   ?worker=0 (default)  on the page's main thread, next to the dashboard (live.ts)
 *   ?worker=1            in a Web Worker on an OffscreenCanvas (worker.ts); the
 *                        page keeps only the dashboard, fed by SchedulerMirror
 */
import { PriorityAging, Scheduler, type JobSpec } from "@frameslice/core";
import { FakeAdapter, type FakeJob } from "@frameslice/adapter-fake";
import {
  mount,
  type DashboardHandle,
  type MountOptions,
  type SchedulerView,
} from "@frameslice/dashboard";
import { mountDashboard } from "./dash";
import {
  DEADLOCK_JOBS,
  LOCK_LABELS,
  applyDeadlockMode,
  DEADLOCK_RESOURCES,
  type DeadlockMode,
} from "./deadlock";
import { attachControls } from "./controls";
import {
  BenchControl,
  browserName,
  type BenchDevice,
  type BenchTiers,
} from "./bench";
import { isTouchScreen } from "./touchpad";
import { Room } from "./room";
import { LabStore } from "./lab";
import { createLab, runLabBench } from "./tuner";
import type { Tab } from "./dash/store";
import { mountFullscreen } from "./fullscreen";
import { startPageSound } from "./audio/page-sound";
import type { AirView } from "./scene/airscore";
import {
  BURSTY,
  HEAVY_JOBS,
  JOB_COLORS,
  JOB_COST_HINTS,
  JOB_EFFECTS,
  JOB_KIND,
  JOB_LABELS,
  SIM_JOB_NAMES,
  JOB_PRIORITIES,
  type HeavyJob,
} from "./scene/plan";
import {
  QUALITY_ORDER,
  isQualityName,
  type QualityName,
} from "./scene/quality";
import { WEATHER_NAMES, type WeatherName } from "./scene/weather";
import { SEASON_NAMES, type SeasonName } from "./scene/seasons";
import { worldLive } from "./room";
import {
  SceneStartError,
  ADAPTER_TIMEOUT_MS,
  BUDGET_MS,
  FIRST_BATCH_TIMEOUT_MS,
  Meter,
  SCENE_TIMEOUT_MS,
  TOO_SLOW,
  autoQuality,
  message,
  runBench,
  startScene,
  type BenchRow,
  type LoopMode,
  type Stats,
} from "./live";
import { SchedulerMirror } from "./mirror";
import { mountAgent } from "./agent/panel";
import type { FromWorker, Snapshot, ToWorker } from "./protocol";
import type { NearBoard } from "./scene/boards";
import type { GpuInfo } from "./scene/gpuinfo";

let canvas = document.querySelector<HTMLCanvasElement>("#scene")!;
const panel = document.querySelector<HTMLElement>("#dashboard")!;
const note = document.querySelector<HTMLElement>("#note")!;
const modeLine = document.querySelector<HTMLElement>("#mode")!;
const statsLine = document.querySelector<HTMLElement>("#stats")!;
const qualityLine = document.querySelector<HTMLElement>("#quality")!;
const threadLine = document.querySelector<HTMLElement>("#thread")!;
const dayLine = document.querySelector<HTMLElement>("#daytime");
const weatherLine = document.querySelector<HTMLElement>("#weather");
const params = new URLSearchParams(location.search);
/** Scene settings and live numbers for the dashboard's Control room. */
const room = new Room();
/** The Simulation tab's state (governor, dynamic resolution, artificial load). */
const lab = new LabStore();
/** ?tab=sim (or another tab's id) opens that dashboard tab first. */
const TAB_IDS: readonly Tab[] = [
  "control",
  "sim",
  "monitor",
  "timeline",
  "graph",
  "deadlock",
  "bench",
  "helper",
  "about",
];
const tabParam = (TAB_IDS as readonly string[]).includes(
  params.get("tab") ?? "",
)
  ? (params.get("tab") as Tab)
  : undefined;

const wantWorker = params.get("worker") === "1";
/** ?renderer=webgl forces WebGL 2 (like ?webgl); ?renderer=webgpu keeps WebGPU even when it is slow. */
const rendererParam = params.get("renderer");
const keepWebGPU = rendererParam === "webgpu";
/** ?stretch=off: plan every frame against the fixed budget (no pacing feedback), for comparison. */
const budgetStretch = params.get("stretch") !== "off";
const canWorker =
  typeof canvas.transferControlToOffscreen === "function" &&
  typeof Worker === "function";
const loopMode: LoopMode =
  params.get("mode") === "baseline" ? "baseline" : "scheduled";
/** ?bench opens the Bench tab and starts a run (or, in ?classic, shows the old table over the page). */
const benchParam = params.has("bench");
/** True while a benchmark runs, so automatic quality changes stay out of the numbers. */
let benchBusy = false;
/** The Bench tab lives in the shadcn dashboard, which only the scheduled scene has. */
const benchInTab = !params.has("classic") && loopMode === "scheduled";
/** ?time=day|dusk|night|dawn|0..1 starts the scene at that time of day (the clock keeps running). */
const timeParam = params.get("time");
const startTime: string | number | undefined =
  timeParam === null
    ? undefined
    : Number.isNaN(Number(timeParam))
      ? timeParam
      : Number(timeParam);
/** ?at=metres starts the jeep that far along the road (Md's boards stand at 70, 300, 530, ...). */
const atParam = Number(params.get("at"));
const startZ =
  params.has("at") && Number.isFinite(atParam) ? atParam : undefined;
/** ?weather=clear|rain|storm|snow holds one weather from the start (auto otherwise). */
const weatherParam = params.get("weather");
const startWeather: WeatherName | undefined = (
  WEATHER_NAMES as readonly string[]
).includes(weatherParam ?? "")
  ? (weatherParam as WeatherName)
  : undefined;
/** ?season=spring|summer|autumn|winter holds one season from the start (auto otherwise). */
const seasonParam = params.get("season");
const startSeason: SeasonName | undefined = (
  SEASON_NAMES as readonly string[]
).includes(seasonParam ?? "")
  ? (seasonParam as SeasonName)
  : undefined;
/** ?view=degrees looks at the jeep from that angle (0 behind, 90 its side) instead of chasing it. */
const viewParam = Number(params.get("view"));
const startView =
  params.has("view") && Number.isFinite(viewParam) ? viewParam : undefined;
const demoStart = {
  ...(startView !== undefined ? { view: startView } : {}),
  ...(startSeason ? { season: startSeason } : {}),
  ...(startWeather ? { weather: startWeather } : {}),
  ...(startTime !== undefined ? { time: startTime as "day" } : {}),
  ...(startZ !== undefined ? { startZ } : {}),
};

/** Folded note at the bottom of the panel: which jobs do real work and what is made up. */
const ABOUT_REAL = {
  title: "What is real, and what is made up",
  items: [
    "Ground chunks: real. Builds the hills, road and lakes for each new 64 m square on the CPU, then uploads them.",
    "Trees and props: real. Places trees, bushes, rocks, flowers, fences, lamps, camps and windmills on new ground.",
    "Grass: real. Reads the ground height around the jeep so the blades sit on the hills.",
    "Dust and fireflies: real. Moves the wheel dust, and the fireflies at night.",
    "Weather: real. Lands rain or snow on the ground and runs the lightning whenever the sky is not clear.",
    "Sky: real. A GPU pass that paints the sky for the time of day, with sun, moon, stars and clouds.",
    "Minimap: real. A GPU pass that draws the map in the corner.",
    "Glow: real. The GPU passes that add bloom to bright things.",
    "Draw the frame: real. Never skipped; it draws whatever the other jobs last produced.",
    "Scheduling: real. Each frame the scheduler picks which optional jobs fit the 16 ms budget, from costs it measured. A job left out does not run, and the scene shows it.",
    "GPU pressure: made up. Repeats the same GPU passes so the GPU has more to do.",
    "Make a job heavy: made up. Runs one job’s real code N times and throws the copies away, so it really costs N times more.",
    "Simulated GPU: made up. Used when there is no GPU: every job is a timer with an invented cost.",
  ],
};

// ---------------------------------------------------------------- dashboard

/** ?classic keeps the older single-column dashboard. */
const CLASSIC = new URLSearchParams(location.search).has("classic");

/** Deadlock demo controls for the dashboard, and the badge over the scene. */
function deadlockOptions(
  apply: (m: DeadlockMode) => void,
  breakNow: () => void,
): MountOptions["deadlock"] {
  return {
    jobs: DEADLOCK_JOBS,
    locks: LOCK_LABELS,
    resources: DEADLOCK_RESOURCES,
    onMode: (order, recovery, avoidance) => apply({ order, recovery, avoidance: avoidance ?? "none" }),
    onBreak: breakNow,
  };
}

const deadlockBadge = (() => {
  const el = document.createElement("p");
  el.className = "stage-deadlock";
  el.hidden = true;
  document.querySelector(".stage")?.append(el);
  return el;
})();

/** Shows over the scene when the minimap and glow are deadlocked, and when the scheduler breaks it. */
function watchDeadlock(sched: SchedulerView): () => void {
  let flash = 0;
  const name = (id: number) =>
    JOB_LABELS[sched.getJobs()[id]?.name as keyof typeof JOB_LABELS] ??
    `job ${id}`;
  const off = sched.on("frame", (r) => {
    const dl = r.deadlock;
    if (dl && dl.broken === undefined) {
      deadlockBadge.hidden = false;
      deadlockBadge.dataset.kind = "stuck";
      deadlockBadge.textContent = `Deadlock: ${dl.cycle.map(name).join(" and ")} each hold something the other needs`;
    } else if (dl) {
      flash = performance.now() + 1400;
      deadlockBadge.hidden = false;
      deadlockBadge.dataset.kind = "broken";
      deadlockBadge.textContent = `Deadlock found and broken: ${name(dl.broken!)} gave its resources back`;
    } else if (performance.now() > flash) deadlockBadge.hidden = true;
  });
  return () => (off(), (deadlockBadge.hidden = true));
}

// Ours: the air-time score over the scene (top middle). Shows while the jeep
// is in the air and for a moment after it lands.
const airHud = (() => {
  const el = document.createElement("div");
  el.className = "air-hud";
  el.hidden = true;
  el.setAttribute("aria-live", "polite");
  const top = document.createElement("div");
  top.className = "air-hud-top";
  const tier = document.createElement("span");
  tier.className = "air-hud-tier";
  const pts = document.createElement("span");
  pts.className = "air-hud-points";
  top.append(tier, pts);
  const sub = document.createElement("div");
  sub.className = "air-hud-sub";
  el.append(top, sub);
  document.querySelector(".stage")?.append(el);
  return { el, tier, pts, sub };
})();

const TIER_NAMES = ["Hop", "Big air", "Sky high", "Orbit"];

/** Draws the air-time score from the scene each frame. Returns a stop function. */
function watchAir(read: () => AirView): () => void {
  let raf = 0;
  let perfects = -1;
  let perfectAt = 0;
  let last = "";
  const fmt = (n: number) => n.toLocaleString("en-US");
  const draw = () => {
    raf = requestAnimationFrame(draw);
    const v = read();
    const now = performance.now();
    if (v.phase === "air" && v.perfects > perfects && perfects >= 0) perfectAt = now;
    perfects = v.phase === "air" ? v.perfects : 0;
    let tier = "";
    let points = "";
    let sub = "";
    let kind = "";
    if (v.phase === "air" || v.phase === "landing") {
      tier = v.tier >= 0 ? TIER_NAMES[v.tier]! : "Air";
      points = `+${fmt(v.points)}`;
      const rolls = v.rolls === 1 ? "1 roll" : v.rolls > 1 ? `${v.rolls} rolls` : "";
      sub = now - perfectAt < 700 ? "Perfect roll" : [`${v.time.toFixed(1)} s`, rolls].filter(Boolean).join(", ");
      kind = v.tier >= 1 ? "hot" : "air";
    } else if (v.phase === "result" && v.result) {
      const r = v.result;
      if (r.wiped) {
        tier = "Wiped out";
        points = "+0";
        sub = `Best ${fmt(v.best)}`;
        kind = "wiped";
      } else {
        tier = r.tier >= 0 ? TIER_NAMES[r.tier]! : "Air";
        points = `+${fmt(r.points)}`;
        sub = `${r.clean ? "Clean landing" : "Landed"}, best ${fmt(v.best)}`;
        kind = r.points >= v.best && r.points > 0 ? "best" : "done";
      }
    }
    const key = `${kind}|${tier}|${points}|${sub}`;
    if (key === last) return;
    last = key;
    airHud.el.hidden = !kind;
    airHud.el.dataset.kind = kind;
    airHud.tier.textContent = tier;
    airHud.pts.textContent = points;
    airHud.sub.textContent = sub;
  };
  raf = requestAnimationFrame(draw);
  return () => {
    cancelAnimationFrame(raf);
    airHud.el.hidden = true;
  };
}

const boardChip = (() => {
  const a = document.createElement("a");
  a.className = "stage-board";
  a.target = "_blank";
  a.rel = "noopener";
  a.hidden = true;
  document.querySelector(".stage")?.append(a);
  return a;
})();

// One click (or F) puts the game view on the whole screen.
const stageEl = document.querySelector<HTMLElement>(".stage");
if (stageEl) mountFullscreen(stageEl);

const BOARD_WORDS: Record<NearBoard["id"], string> = {
  site: "Visit mosabbir.tech",
  youtube: "Watch @mister_code.76 on YouTube",
  instagram: "See @mister_code.76 on Instagram",
};

/** While the jeep drives past one of Md's boards, its link shows over the scene. */
function showBoard(b: NearBoard | null | undefined): void {
  if (!b) {
    boardChip.hidden = true;
    return;
  }
  if (boardChip.dataset.id !== b.id) {
    boardChip.dataset.id = b.id;
    boardChip.href = b.url;
    boardChip.textContent = BOARD_WORDS[b.id];
  }
  boardChip.hidden = false;
}

function mountPanel(
  el: HTMLElement,
  sched: SchedulerView,
  opts: MountOptions & {
    bench?: BenchControl | undefined;
    startTab?: Tab | undefined;
  },
): DashboardHandle {
  document.body.classList.toggle("classic", CLASSIC);
  document.body.classList.toggle("has-room", !CLASSIC);
  return CLASSIC
    ? mount(el, sched, opts)
    : mountDashboard(el, sched, {
        ...opts,
        kinds: JOB_KIND,
        slots: 2,
        room,
        lab,
      });
}

// ---------------------------------------------------------------- simulation

/** The simulated scheduler, its dashboard and its frame loop, stopped as a unit. */
interface Running {
  stop(): void;
}

function startSimulated(): Running {
  const adapter = new FakeAdapter({ seed: 7 });
  const sched = new Scheduler({
    policy: new PriorityAging(),
    adapter,
    frameBudgetMs: BUDGET_MS,
  });
  // The CPU jobs have work in bursts, as when the jeep drives into new ground.
  const burst = (phase: number) => () =>
    Math.sin(performance.now() / 1300 + phase) > 0.1;
  const jobs: JobSpec<FakeJob>[] = SIM_JOB_NAMES.map((name, i) => ({
    name,
    priority: JOB_PRIORITIES[name],
    costHintMs: JOB_COST_HINTS[name],
    color: JOB_COLORS[name],
    handle: { meanMs: JOB_COST_HINTS[name] },
    ...(BURSTY.has(name) ? { hasWork: burst(i * 1.7) } : {}),
  }));
  jobs.push({
    name: "draw",
    mandatory: true,
    costHintMs: JOB_COST_HINTS.draw,
    color: JOB_COLORS.draw,
    handle: { meanMs: JOB_COST_HINTS.draw },
  });
  for (const job of jobs) sched.register(job);
  Object.assign(globalThis, { frameslice: { sched, adapter } });

  let paused = false;
  let steps = 0;
  let dash: DashboardHandle | null = mountPanel(panel, sched, {
    pressure: 1,
    onPressure: (x) => (adapter.pressure = x),
    labels: JOB_LABELS,
    effects: JOB_EFFECTS,
    heavy: {
      // No GPU here: each job is a timer, so heavier only means a bigger made-up cost.
      jobs: Object.fromEntries(
        Object.keys(HEAVY_JOBS).map((k) => [
          k,
          "gives this simulated job a made-up cost N times bigger (no real work runs without a GPU)",
        ]),
      ),
      onLoad: (name, times) => {
        const job = jobs.find((j) => j.name === name);
        if (job) job.handle.meanMs = JOB_COST_HINTS[name as HeavyJob] * times;
      },
    },
    onPause: (p) => ((paused = p), (steps = 0)),
    onStep: () => steps++,
    deadlock: deadlockOptions(
      (m) => applyDeadlockMode(sched, m),
      () => sched.breakDeadlock(),
    ),
    about: ABOUT_REAL,
  });
  const stopDeadlockBadge = watchDeadlock(sched);
  mountAgent(dash, {
    sched,
    labels: JOB_LABELS,
    effects: JOB_EFFECTS,
    kinds: JOB_KIND,
    simulated: true,
    mode: () =>
      "Simulated GPU: no usable GPU was found (or ?sim is in the address), so every job is a timer with a made-up cost and nothing is drawn",
  });
  let stopped = false;
  const loop = () => {
    if (stopped) return;
    if (!paused) sched.tick();
    else if (steps > 0) (steps--, sched.tick());
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  return {
    stop() {
      stopped = true;
      stopDeadlockBadge();
      dash?.destroy();
      dash = null;
      panel.replaceChildren();
    },
  };
}

// ---------------------------------------------------------------- notes and header

function escapeHtml(s: string): string {
  return s.replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!,
  );
}

function showNote(title: string, body: string, detail?: string): void {
  canvas.hidden = true;
  note.hidden = false;
  note.classList.remove("corner");
  note.innerHTML = `
    <div class="note">
      <h2>${title}</h2>
      ${body}
      ${detail ? `<p class="detail">What the browser said: <code>${escapeHtml(detail)}</code></p>` : ""}
    </div>`;
}

const SIM_TEXT = `
  <p>Meanwhile the dashboard below runs the same jobs on a simulated GPU.</p>`;

function explainNoScene(reason: string, detail?: string): void {
  showNote(
    "No 3D view in this browser",
    `<p>${reason}</p>
     <p>The scene runs on WebGPU where the browser offers it and on WebGL 2
     everywhere else, so almost any browser from the last few years should show
     it. If yours doesn't, check that hardware acceleration is on in the
     browser's settings.</p>
     ${SIM_TEXT}`,
    detail,
  );
  modeLine.textContent = "Simulated GPU";
  statsLine.hidden = true;
  qualityLine.hidden = true;
  room.patch({
    renderer: "Simulated GPU",
    timing: "",
    stats: null,
    quality: null,
  });
}

/** This page's address with one parameter changed. */
function withParam(key: string, value: string): string {
  const p = new URLSearchParams(location.search);
  p.set(key, value);
  return `?${p}`;
}

function linkRow(
  line: HTMLElement,
  label: string,
  key: string,
  options: [string, string][],
  current: string,
): void {
  line.hidden = false;
  line.replaceChildren(document.createTextNode(label));
  for (const [value, text] of options) {
    const a = document.createElement("a");
    a.href = withParam(key, value);
    a.textContent = text;
    if (value === current) a.setAttribute("aria-current", "true");
    line.append(a);
  }
}

function showQuality(current: QualityName, lowered: boolean): void {
  room.patch({ quality: current, qualityLowered: lowered });
  linkRow(
    qualityLine,
    lowered ? "Quality (lowered to keep up):" : "Quality:",
    "quality",
    QUALITY_ORDER.map((q) => [q, q]),
    current,
  );
}

/** Buttons that jump the scene to a time of day without reloading. */
function showDayTime(jump: (t: string) => void): void {
  room.setActions({ setTime: jump });
  if (typeof startTime === "string") room.patch({ time: startTime });
  if (!dayLine) return;
  dayLine.hidden = false;
  dayLine.replaceChildren(document.createTextNode("Time of day:"));
  const buttons: HTMLButtonElement[] = [];
  for (const name of ["day", "dusk", "night", "dawn"]) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = name;
    b.setAttribute("aria-pressed", String(name === startTime));
    b.addEventListener("click", () => {
      jump(name);
      for (const o of buttons) o.setAttribute("aria-pressed", String(o === b));
    });
    buttons.push(b);
    dayLine.append(b);
  }
}

/** The season row and the photo button in the Control room. */
function showWorldExtras(
  setSeason: (s: string) => void,
  takePhoto: () => void,
): void {
  room.setActions({ setSeason, takePhoto });
  room.patch({ season: startSeason ?? "auto" });
}

/** Saves the photo the "photo" job took as a download. */
function savePhoto(blob: Blob, size: [number, number] | null): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "frameslice-photo.jpg";
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  room.patch({ photoNote: size ? `Saved, ${size[0]} × ${size[1]}` : "Saved" });
}

function photoFailed(e: unknown): void {
  console.warn("[frameslice] photo failed", e);
  room.patch({ photoNote: "This browser could not save the picture" });
}

/**
 * Buttons that set the weather. Auto runs its own 6-minute loop, apart from
 * the time of day; the others hold one weather until Auto is pressed again.
 * `now` reads the weather on screen so the row can say what Auto is showing.
 */
function showWeather(set: (w: string) => void, now: () => string | null): void {
  room.setActions({ setWeather: set });
  room.patch({ weather: startWeather ?? "auto" });
  setInterval(() => room.patch({ weatherNow: now() }), 500);
  if (!weatherLine) return;
  weatherLine.hidden = false;
  weatherLine.replaceChildren(document.createTextNode("Weather:"));
  const buttons: HTMLButtonElement[] = [];
  for (const name of WEATHER_NAMES) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = name;
    b.setAttribute("aria-pressed", String(name === (startWeather ?? "auto")));
    b.addEventListener("click", () => {
      set(name);
      for (const o of buttons) o.setAttribute("aria-pressed", String(o === b));
    });
    buttons.push(b);
    weatherLine.append(b);
  }
  const label = document.createElement("span");
  label.className = "weather-now";
  weatherLine.append(label);
  setInterval(() => {
    const w = now();
    label.textContent = w ? `now ${w}` : "";
  }, 500);
}

function showThread(inWorker: boolean): void {
  room.patch({ thread: inWorker ? "worker" : "main", canWorker });
  if (inWorker) room.patch({ canSound: false, soundNote: "Main thread only" });
  linkRow(
    threadLine,
    "Scene runs on:",
    "worker",
    [
      ["0", "main thread"],
      ["1", "worker"],
    ],
    inWorker ? "1" : "0",
  );
}

/**
 * The header's numbers. `sceneMs` is the frame loop's own time on whichever
 * thread runs the scene; `mainMs` is everything the page's main thread spent
 * per frame (the loop too, when the scene runs there).
 */
function showStats(s: Stats, mainMs: number, inWorker: boolean): void {
  if (s.fps <= 0) return;
  room.patch({
    stats: {
      fps: s.fps,
      p95Ms: s.p95Ms,
      mainMs,
      workerMs: inWorker ? s.cpuMs : null,
      gpuMs: s.gpuMs,
    },
  });
  const gpu =
    s.gpuMs === null ? "GPU not timed" : `GPU ${s.gpuMs.toFixed(1)} ms`;
  const threads = inWorker
    ? `worker thread ${s.cpuMs.toFixed(1)} ms, main thread ${mainMs.toFixed(1)} ms`
    : `main thread ${mainMs.toFixed(1)} ms`;
  statsLine.hidden = false;
  statsLine.textContent = `${Math.round(s.fps)} fps, slowest frames ${s.p95Ms.toFixed(0)} ms, ${threads}, ${gpu}`;
}

function backendLine(
  backend: string,
  timestamps: boolean,
  gpu: GpuInfo,
): string {
  room.patch({
    renderer: backend,
    gpuName: gpu.name,
    software: gpu.software,
    timing: timestamps ? "GPU timer queries" : "the wall clock",
    noScheduler: loopMode === "baseline",
  });
  return loopMode === "baseline"
    ? `${backend}, no scheduler`
    : `${backend}, timed with ${timestamps ? "GPU timer queries" : "the wall clock"}`;
}

function showBaselinePanel(): void {
  panel.innerHTML = `<div class="note baseline-note"><h2>No scheduler</h2>
    <p>This is the baseline: every job renders every frame, in the same render
    targets, with no scheduler and no GPU timing. Compare its frame rate with
    the normal page, or open <code>?bench</code> to measure both.</p></div>`;
}

/** What the benchmark ran on, shown beside its numbers and sent with them to the helper. */
function benchDevice(
  backend: string,
  timestamps: boolean,
  quality: string,
  thread: BenchDevice["thread"],
  gpu: GpuInfo,
): BenchDevice {
  const dpr = globalThis.devicePixelRatio || 1;
  return {
    backend,
    timed: timestamps ? "GPU timer queries" : "the wall clock",
    quality,
    thread,
    browser: browserName(navigator.userAgent, 'brave' in navigator),
    screen: `${screen.width}×${screen.height} at ${Number(dpr.toFixed(2))}x`,
    cores: navigator.hardwareConcurrency || null,
    touch: isTouchScreen(),
    gpu: gpu.name,
    software: gpu.software,
    fallback: backendFallback,
    grass: "near field (same as runs before Dec 18 evening; the live scene's wider grass is off while the bench runs)",
  };
}

/** Why this page left WebGPU for WebGL 2, or null (kept in bench results). */
let backendFallback: string | null = null;

function showBenchRunning(): void {
  showNote("Measuring…", "<p>About 35 seconds. Keep this tab in front.</p>");
  canvas.hidden = false;
  note.classList.add("corner");
}

function showBenchTable(
  rows: BenchRow[],
  backend: string,
  quality: string,
  inWorker: boolean,
): void {
  console.table(rows);
  const cells = rows
    .map(
      (
        r,
      ) => `<tr><td>${r.mode === "baseline" ? "No scheduler" : "Scheduler"}</td><td>×${r.pressure}</td>
        <td>${r.drawnFps.toFixed(0)}</td><td>${r.p95Ms.toFixed(1)}</td><td>${r.cpuMs.toFixed(1)}</td>
        <td>${r.heldBack === null ? "–" : `${Math.round(r.heldBack * 100)}%`}</td></tr>`,
    )
    .join("");
  showNote(
    "Benchmark",
    `<p>${backend}, ${quality} quality, 16 ms budget, scene on the ${inWorker ? "worker thread" : "main thread"}.</p>
     <table class="bench"><thead><tr><th>Run</th><th>Pressure</th><th>New frames a second</th><th>Slowest frames, ms</th>
     <th>Scene thread, ms</th><th>Frames held back</th></tr></thead><tbody>${cells}</tbody></table>
     <p>Reload the page to go back to the scene.</p>`,
  );
}

const qualityParam = params.get("quality");

/** A Full bench run reopens the page at each quality (bench.ts, BenchTiers). */
function benchTiers(current: QualityName): BenchTiers {
  return {
    current,
    order: QUALITY_ORDER,
    open(q) {
      const url = new URL(location.href);
      url.searchParams.set("quality", q);
      url.searchParams.delete("bench");
      location.replace(url.toString());
    },
  };
}
/** Set by ?quality=low|medium|high. Then the page never changes it by itself. */
const pinnedQuality: QualityName | null = isQualityName(qualityParam)
  ? qualityParam
  : null;

/** Phones and tablets start on "low", everything else on "medium". */
function startQuality(): QualityName {
  if (pinnedQuality) return pinnedQuality;
  const small =
    matchMedia("(pointer: coarse)").matches ||
    Math.min(screen.width, screen.height) < 700;
  return small ? "low" : "medium";
}

/** Frame rate of the page's own main thread, to turn "ms per second" into "ms per frame". */
function pageMeter(): Meter {
  const m = new Meter();
  const loop = (now: number) => {
    m.frame(now, 0);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  return m;
}

// ---------------------------------------------------------------- scene on the main thread

/** What a running scene (main thread or worker) gives back to the page. */
interface Live {
  backend: string;
  stop(): void;
}

/** Called once when a running scene breaks. `webgpu`: it was running on WebGPU. */
type OnFault = (reason: string, webgpu: boolean) => void;

/**
 * A canvas can hold one kind of context for its whole life, and a transferred
 * canvas is gone for good, so every restart gets a fresh <canvas>.
 */
function freshCanvas(): void {
  const next = canvas.cloneNode(false) as HTMLCanvasElement;
  canvas.replaceWith(next);
  canvas = next;
}

async function tryMainThread(
  sim: Running,
  forceWebGL: boolean,
  onFault: OnFault,
): Promise<Live> {
  canvas.hidden = false;
  const r = await startScene(canvas, {
    quality: startQuality(),
    forceWebGL,
    keepWebGPU,
    budgetStretch,
    mode: loopMode,
    cssSize: { width: canvas.clientWidth, height: canvas.clientHeight },
    demo: demoStart,
  });
  const sceneCanvas = canvas;
  const resize = new ResizeObserver(() =>
    r.demo.resize(sceneCanvas.clientWidth, sceneCanvas.clientHeight),
  );
  resize.observe(sceneCanvas);
  const stopControls = attachControls(
    sceneCanvas,
    {
      input: (i) => r.demo.setInput(i),
      autopilot: (on) => r.demo.setAutopilot(on),
    },
    stageEl ?? undefined,
  );

  sim.stop();
  note.hidden = true;
  const stopSound = startPageSound(room, r.demo, () => benchBusy);
  const stopAir = watchAir(() => r.demo.air);
  const tuner = createLab(r);
  lab.connect((p) => tuner.set(p));
  const labTimer = setInterval(() => lab.update(tuner.report()), 500);
  const bench = benchInTab
    ? new BenchControl((opts) => {
        benchBusy = true;
        runLabBench(r, tuner, opts, (done, total, label) =>
          bench!.progress(done, label, total),
        )
          .then(
            (rows) => bench!.finish(rows, { quality: r.demo.quality.name }),
            (err: unknown) =>
              bench!.fail(err instanceof Error ? err.message : String(err)),
          )
          .finally(() => (benchBusy = false));
      })
    : undefined;
  bench?.setDevice(
    benchDevice(
      r.demo.adapter.backendName,
      r.demo.adapter.hasTimestamps,
      r.demo.quality.name,
      "main thread",
      r.demo.gpu,
    ),
  );
  const resumed = bench?.useTiers(benchTiers(r.demo.quality.name)) ?? false;
  const dash =
    loopMode === "scheduled"
      ? mountPanel(panel, r.sched, {
          bench,
          startTab: (benchParam || resumed) && bench ? "bench" : tabParam,
          pressure: 1,
          onPressure: (x) => r.demo.setPressure(x),
          labels: JOB_LABELS,
          effects: JOB_EFFECTS,
          heavy: {
            jobs: HEAVY_JOBS,
            onLoad: (job, times) => r.demo.setLoad(job as HeavyJob, times),
          },
          onPause: (p) => (r.paused = p),
          onStep: () => r.step(),
          deadlock: deadlockOptions(
            (m) => applyDeadlockMode(r.sched, m),
            () => r.sched.breakDeadlock(),
          ),
          about: ABOUT_REAL,
        })
      : null;
  if (dash) watchDeadlock(r.sched);
  r.sched.on("frame", (f) => {
    if (f.frame % 6 === 0) showBoard(r.demo.info().nearBoard);
  });
  showDayTime((t) => r.demo.setTimeOfDay(t as "day"));
  showWeather(
    (w) => r.demo.setWeather(w as WeatherName),
    () => r.demo.info().weather,
  );
  showWorldExtras(
    (s) => r.demo.setSeason(s as SeasonName),
    () =>
      r.demo.takePhoto().then(
        (blob) => savePhoto(blob, r.demo.info().photoSize),
        (e) => photoFailed(e),
      ),
  );
  setInterval(() => room.patch({ live: worldLive(r.demo.info()) }), 500);
  if (dash)
    mountAgent(dash, {
      sched: r.sched,
      labels: JOB_LABELS,
      effects: JOB_EFFECTS,
      kinds: JOB_KIND,
      simulated: false,
      mode: () =>
        `Real GPU through ${r.demo.adapter.backendName}, scene on the page's main thread` +
        (r.demo.adapter.hasTimestamps
          ? ", with GPU timestamps"
          : ", timed on the CPU (no GPU timestamps)"),
      timeOfDay: () => r.demo.info().timeOfDay,
      setTimeOfDay: (t) => r.demo.setTimeOfDay(t),
    });
  if (!dash) showBaselinePanel();
  modeLine.textContent = backendLine(
    r.demo.adapter.backendName,
    r.demo.adapter.hasTimestamps,
    r.demo.gpu,
  );
  showQuality(r.demo.quality.name, false);
  const statsTimer = setInterval(() => {
    const s = r.stats();
    const dashMs = dash && s.fps > 0 ? dash.workMsPerSecond() / s.fps : 0;
    showStats(s, s.cpuMs + dashMs, false);
  }, 500);
  const stopAuto = pinnedQuality
    ? () => {}
    : autoQuality(
        r,
        () => benchBusy,
        (q) => showQuality(q, true),
      );
  Object.assign(globalThis, {
    frameslice: { sched: r.sched, demo: r.demo, run: r, lab, tuner },
  });
  if (benchParam && bench && !resumed) bench.start();
  else if (benchParam) {
    benchBusy = true;
    showBenchRunning();
    r.demo.setGrassWide(false);
    r.demo.setStunts(false);
    void runBench(r, { kind: "quick" })
      .then((rows) =>
        showBenchTable(
          rows,
          r.demo.adapter.backendName,
          r.demo.quality.name,
          false,
        ),
      )
      .finally(() => {
        r.demo.setGrassWide(true);
        r.demo.setStunts(true);
        benchBusy = false;
      });
  }

  let stopped = false;
  const live: Live = {
    backend: r.backend,
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(watch);
      clearInterval(statsTimer);
      clearInterval(labTimer);
      tuner.stop();
      lab.disconnect();
      stopAuto();
      stopSound();
      stopAir();
      stopControls();
      resize.disconnect();
      dash?.destroy();
      panel.replaceChildren();
      r.stop();
    },
  };
  const watch = setInterval(() => {
    if (!r.fault) return;
    const reason = r.fault;
    live.stop();
    onFault(reason, r.backend === "WebGPU");
  }, 500);
  return live;
}

// ---------------------------------------------------------------- scene in a worker

/** Longest the worker may take from start to its first snapshot. */
const WORKER_START_MS =
  ADAPTER_TIMEOUT_MS + SCENE_TIMEOUT_MS + FIRST_BATCH_TIMEOUT_MS;
/** A running worker that sends no snapshot for this long counts as stuck. */
const WORKER_SILENT_MS = 5000;

async function tryWorker(
  sim: Running,
  forceWebGL: boolean,
  onFault: OnFault,
): Promise<Live> {
  const worker = new Worker(new URL("./worker.ts", import.meta.url), {
    type: "module",
  });
  const post = (m: ToWorker, transfer: Transferable[] = []) =>
    worker.postMessage(m, transfer);
  canvas.hidden = false;
  const sceneCanvas = canvas;
  const offscreen = canvas.transferControlToOffscreen();
  post(
    {
      type: "init",
      canvas: offscreen,
      width: canvas.clientWidth,
      height: canvas.clientHeight,
      devicePixelRatio: globalThis.devicePixelRatio || 1,
      quality: startQuality(),
      autoQuality: !pinnedQuality,
      forceWebGL,
      keepWebGPU,
      budgetStretch,
      mode: loopMode,
      ...(startTime !== undefined ? { time: startTime } : {}),
      ...(startZ !== undefined ? { startZ } : {}),
      ...(startSeason ? { season: startSeason } : {}),
      ...(startWeather ? { weather: startWeather } : {}),
    },
    [offscreen],
  );

  // Wait for the worker's first snapshot, which means one batch came back from the GPU.
  let backend = "";
  let timestamps = false;
  let gpu: GpuInfo = { name: null, software: false };
  const first = await new Promise<Snapshot>((resolve, reject) => {
    const t = setTimeout(
      () =>
        reject(
          new SceneStartError(
            `The worker took longer than ${WORKER_START_MS / 1000} s to start the scene`,
            !forceWebGL,
          ),
        ),
      WORKER_START_MS,
    );
    worker.onerror = (e) => (
      clearTimeout(t),
      reject(
        new SceneStartError(
          e.message || "The worker script failed to load",
          false,
        ),
      )
    );
    worker.onmessage = (e: MessageEvent<FromWorker>) => {
      const m = e.data;
      if (m.type === "ready") {
        backend = m.backend;
        timestamps = m.hasTimestamps;
        gpu = m.gpu;
      } else if (m.type === "snapshot") {
        clearTimeout(t);
        resolve(m);
      } else if (m.type === "error") {
        clearTimeout(t);
        reject(new SceneStartError(m.message, m.webgpu));
      }
    };
  }).catch((err) => {
    worker.terminate();
    throw err;
  });

  sim.stop();
  note.hidden = true;
  const mirror = new SchedulerMirror(post, first.budgetMs, first.policyName);
  mirror.apply(first);
  lab.connect((settings) => post({ type: "lab", settings }));
  lab.update(first.lab);
  let labAt = 0;
  const bench = benchInTab
    ? new BenchControl((opts) => post({ type: "bench", opts }))
    : undefined;
  bench?.setDevice(
    benchDevice(backend, timestamps, first.quality, "worker", gpu),
  );
  const resumed = bench?.useTiers(benchTiers(first.quality)) ?? false;
  const dash =
    loopMode === "scheduled"
      ? mountPanel(panel, mirror, {
          bench,
          startTab: (benchParam || resumed) && bench ? "bench" : tabParam,
          pressure: 1,
          onPressure: (x) => post({ type: "pressure", x }),
          labels: JOB_LABELS,
          effects: JOB_EFFECTS,
          heavy: {
            jobs: HEAVY_JOBS,
            onLoad: (job, times) => mirror.load(job, times),
          },
          onPause: (p) => mirror.pause(p),
          onStep: () => mirror.step(),
          deadlock: deadlockOptions(
            (mode) => post({ type: "deadlock", mode }),
            () => post({ type: "breakDeadlock" }),
          ),
          about: ABOUT_REAL,
        })
      : null;
  if (dash) watchDeadlock(mirror);
  showDayTime((t) => post({ type: "time", t }));
  let weatherNow: string | null = null;
  if (startWeather) post({ type: "weather", w: startWeather });
  showWeather(
    (w) => post({ type: "weather", w }),
    () => weatherNow,
  );
  showWorldExtras(
    (s) => post({ type: "season", s }),
    () => post({ type: "photo" }),
  );
  let timeNow: string | null = typeof startTime === "string" ? startTime : null;
  if (dash)
    mountAgent(dash, {
      sched: mirror,
      labels: JOB_LABELS,
      effects: JOB_EFFECTS,
      kinds: JOB_KIND,
      simulated: false,
      mode: () =>
        `Real GPU through ${backend}, scene in a Web Worker` +
        (timestamps ? ", with GPU timestamps" : ""),
      timeOfDay: () => timeNow,
      setTimeOfDay: (t) => {
        timeNow = t;
        post({ type: "time", t });
      },
    });
  if (!dash) showBaselinePanel();
  modeLine.textContent = `${backendLine(backend, timestamps, gpu)}, in a worker`;
  showQuality(first.quality, first.qualityLowered);
  const resize = new ResizeObserver(() =>
    post({
      type: "resize",
      width: sceneCanvas.clientWidth,
      height: sceneCanvas.clientHeight,
    }),
  );
  resize.observe(sceneCanvas);
  const stopControls = attachControls(
    sceneCanvas,
    {
      input: (input) => post({ type: "drive", input }),
      autopilot: (on) => post({ type: "autopilot", on }),
    },
    stageEl ?? undefined,
  );
  if (benchParam && bench && !resumed) bench.start();
  else if (benchParam) {
    showBenchRunning();
    post({ type: "bench", opts: { kind: "quick" } });
  }

  // Main-thread time spent taking in snapshots, per second (snapshots arrive ~10 times a second).
  const applied: { t: number; ms: number }[] = [];
  const page = pageMeter();
  let last = first;
  let lastSeen = performance.now();
  let stopped = false;
  const live: Live = {
    backend,
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(statsTimer);
      lab.disconnect();
      stopControls();
      resize.disconnect();
      worker.terminate();
      dash?.destroy();
      panel.replaceChildren();
    },
  };
  const fail = (reason: string, webgpu: boolean) => {
    if (stopped) return;
    live.stop();
    onFault(reason, webgpu);
  };
  // An uncaught error inside the worker no longer ends the scene by itself:
  // the worker's frame loop survives it, and only a fault report or silence does.
  worker.onerror = (e) => {
    e.preventDefault();
    console.warn("[frameslice] worker error", e.message);
  };
  worker.onmessage = (e: MessageEvent<FromWorker>) => {
    const m = e.data;
    lastSeen = performance.now();
    if (m.type === "snapshot") {
      const t0 = performance.now();
      mirror.apply(m);
      const t1 = performance.now();
      applied.push({ t: t1, ms: t1 - t0 });
      while (applied.length > 0 && applied[0]!.t < t1 - 2000) applied.shift();
      if (
        m.quality !== last.quality ||
        m.qualityLowered !== last.qualityLowered
      )
        showQuality(m.quality, m.qualityLowered);
      showBoard(m.board);
      weatherNow = m.weather;
      room.patch({ live: m.live });
      // The lab's numbers move twice a second; redrawing its tab at 10 Hz would be wasted work.
      if (t1 - labAt > 450) {
        labAt = t1;
        lab.update(m.lab);
      }
      last = m;
    } else if (m.type === "benchStep") {
      bench?.progress(m.done, m.label, m.total);
    } else if (m.type === "bench") {
      if (bench) bench.finish(m.rows, { quality: m.quality });
      else showBenchTable(m.rows, m.backend, m.quality, true);
    } else if (m.type === "photo") {
      savePhoto(m.blob, [m.width, m.height]);
    } else if (m.type === "photoError") {
      photoFailed(m.message);
    } else if (m.type === "benchError") {
      if (bench) bench.fail(m.message);
      else console.warn("[frameslice] bench failed", m.message);
    } else if (m.type === "error") {
      fail(m.message, m.webgpu);
    }
  };
  const statsTimer = setInterval(() => {
    // Background tabs throttle timers, so silence only counts while the page is visible.
    if (
      document.visibilityState === "visible" &&
      performance.now() - lastSeen > WORKER_SILENT_MS
    ) {
      fail(
        `The worker sent nothing for ${WORKER_SILENT_MS / 1000} s`,
        backend === "WebGPU",
      );
      return;
    }
    const perSecond =
      applied.reduce((a, w) => a + w.ms, 0) / 2 +
      (dash?.workMsPerSecond() ?? 0);
    const fps = page.fps || 60;
    showStats(last.stats, perSecond / fps, true);
  }, 500);
  document.addEventListener(
    "visibilitychange",
    () => (lastSeen = performance.now()),
  );
  Object.assign(globalThis, { frameslice: { mirror, worker, lab } });
  return live;
}

// ---------------------------------------------------------------- start and fall back

const inWorker = wantWorker && canWorker;
/**
 * Renderer order: WebGPU, then WebGL 2 with the full scene, then the
 * simulated GPU. Each step down happens at start-up (WebGPU would not start)
 * or while running (device lost, repeated GPU errors, a stuck worker).
 */
async function launch(
  sim: Running,
  forceWebGL: boolean,
  fellBack: string | null,
): Promise<void> {
  backendFallback = fellBack;
  try {
    const live = await (inWorker ? tryWorker : tryMainThread)(
      sim,
      forceWebGL,
      (reason, webgpu) => {
        console.warn("[frameslice] the scene stopped:", reason);
        const next = startSimulated();
        freshCanvas();
        if (webgpu) {
          const slow = reason.startsWith(TOO_SLOW);
          backendFallback = reason;
          showNote(
            "Switching to WebGL 2…",
            slow
              ? `<p>WebGPU runs very slowly in this browser, so the scene is restarting on WebGL 2.</p>${SIM_TEXT}`
              : `<p>WebGPU stopped on this device, so the scene is restarting on WebGL 2.</p>${SIM_TEXT}`,
            reason,
          );
          modeLine.textContent = "Simulated GPU while the scene restarts";
          room.patch({ renderer: "Simulated GPU", timing: "", stats: null });
          void launch(
            next,
            true,
            slow
              ? `${TOO_SLOW}, using WebGL 2 (${reason.slice(TOO_SLOW.length + 2)})`
              : `WebGPU stopped (${reason})`,
          );
        } else {
          explainNoScene(
            "The 3D scene stopped with a GPU error on this device.",
            reason,
          );
        }
      },
    );
    if (wantWorker && !canWorker)
      modeLine.textContent += " (this browser cannot run it in a worker)";
    if (fellBack) {
      modeLine.textContent += ", fell back from WebGPU";
      modeLine.title = fellBack;
      room.patch({ fallback: fellBack });
    }
    void live;
  } catch (err) {
    if (!forceWebGL && err instanceof SceneStartError && err.webgpu) {
      console.warn(
        "[frameslice] WebGPU could not start, trying WebGL 2:",
        message(err),
      );
      freshCanvas();
      return launch(sim, true, `WebGPU could not start (${message(err)})`);
    }
    console.error(
      "[frameslice] scene setup failed, staying on the simulation",
      err,
    );
    if (inWorker) {
      explainNoScene(
        `The scene could not start in a worker thread. <a href="${withParam("worker", "0")}">Try it on the main thread</a>.`,
        message(err),
      );
    } else {
      explainNoScene(
        "Neither WebGPU nor WebGL 2 could start the scene on this device.",
        message(err),
      );
    }
  }
}

async function main(): Promise<void> {
  const sim = startSimulated();
  if (params.has("sim")) {
    explainNoScene(
      "You opened the page with <code>?sim</code>, so it skips the GPU.",
    );
    return;
  }
  showThread(inWorker);
  showNote("Loading the 3D view…", SIM_TEXT);
  modeLine.textContent = "Simulated GPU while the scene loads";
  await launch(sim, params.has("webgl") || rendererParam === "webgl", null);
}

void main();
