/**
 * ?worker=1: the scene, the scheduler and the frame loop run here, on a
 * separate OS thread, drawing into an OffscreenCanvas the page handed over.
 * The page keeps only the dashboard. About 10 times a second this thread
 * posts a snapshot of the scheduler for the dashboard to draw.
 */
import type { TransitionEvent } from "@frameslice/core";
import { defaultPolicies } from "@frameslice/dashboard";
import {
  SceneStartError,
  autoQuality,
  message,
  startScene,
  type BenchOptions,
  type SceneRun,
} from "./live";
import { createLab, runLabBench, type Lab } from "./tuner";
import type { FromWorker, PcbData, ToWorker } from "./protocol";
import { HEAVY_JOBS, type HeavyJob } from "./scene/plan";
import type { TimeName } from "./scene/daycycle";
import { WEATHER_NAMES, type WeatherName } from "./scene/weather";
import { SEASON_NAMES, type SeasonName } from "./scene/seasons";
import { worldLive } from "./room";
import { applyDeadlockMode } from "./deadlock";

/** Rows of the trace sent with each snapshot: the timeline can show up to 480 frames. */
const TRACE_SENT = 480;
const SNAPSHOT_MS = 100;

const scope = self as unknown as {
  postMessage(m: FromWorker): void;
  onmessage: ((e: MessageEvent<ToWorker>) => void) | null;
};
const post = (m: FromWorker) => scope.postMessage(m);

let run: SceneRun | null = null;
let lab: Lab | null = null;
let qualityLowered = false;
let benching = false;
const transitions: TransitionEvent[] = [];
/** Messages that arrive while the scene is still starting. */
const queued: ToWorker[] = [];

function snapshot(r: SceneRun): void {
  const s = r.sched;
  // Functions cannot cross postMessage: drop the handle and hasWork.
  const info = r.demo.info();
  const jobs: PcbData[] = s
    .getJobs()
    .map(({ handle: _h, hasWork: _w, ...j }) => ({ ...j, handle: null }));
  post({
    type: "snapshot",
    jobs,
    trace: s.getTrace().slice(-TRACE_SENT),
    transitions: transitions.splice(0),
    metrics: s.metrics(),
    budgetMs: s.frameBudgetMs,
    policyName: s.policy.name,
    stats: r.stats(),
    quality: r.demo.quality.name,
    qualityLowered,
    board: info.nearBoard,
    weather: info.weather,
    live: worldLive(info),
    lab: lab!.report(),
  });
}

function handle(r: SceneRun, m: ToWorker): void {
  switch (m.type) {
    case "resize":
      r.demo.resize(m.width, m.height);
      break;
    case "pressure":
      r.demo.setPressure(m.x);
      break;
    case "drive":
      r.demo.setInput(m.input);
      break;
    case "autopilot":
      r.demo.setAutopilot(m.on);
      break;
    case "budget":
      r.sched.frameBudgetMs = m.ms;
      break;
    case "policy": {
      const make = Object.values(defaultPolicies()).find(
        (f) => f().name === m.name,
      );
      if (make) r.sched.policy = make();
      break;
    }
    case "resetStats":
      r.sched.resetStats();
      break;
    case "pause":
      r.paused = m.on;
      break;
    case "step":
      r.step();
      break;
    case "load":
      if (m.job in HEAVY_JOBS) r.demo.setLoad(m.job as HeavyJob, m.times);
      break;
    case "time":
      r.demo.setTimeOfDay(m.t as TimeName | number);
      break;
    case "season":
      if ((SEASON_NAMES as readonly string[]).includes(m.s))
        r.demo.setSeason(m.s as SeasonName);
      break;
    case "photo":
      r.demo.takePhoto().then(
        (blob) => {
          const size = r.demo.info().photoSize ?? [0, 0];
          post({ type: "photo", blob, width: size[0], height: size[1] });
        },
        (e) =>
          post({
            type: "photoError",
            message: e instanceof Error ? e.message : String(e),
          }),
      );
      break;
    case "weather":
      if ((WEATHER_NAMES as readonly string[]).includes(m.w))
        r.demo.setWeather(m.w as WeatherName);
      break;
    case "deadlock":
      applyDeadlockMode(r.sched, m.mode);
      break;
    case "breakDeadlock":
      r.sched.breakDeadlock();
      break;
    case "bench":
      void bench(r, m.opts);
      break;
    case "lab":
      lab?.set(m.settings);
      break;
    case "init":
      break;
  }
}

async function start(m: Extract<ToWorker, { type: "init" }>): Promise<void> {
  try {
    run = await startScene(m.canvas, {
      quality: m.quality,
      forceWebGL: m.forceWebGL,
      keepWebGPU: m.keepWebGPU,
      budgetStretch: m.budgetStretch !== false,
      mode: m.mode,
      devicePixelRatio: m.devicePixelRatio,
      cssSize: { width: m.width, height: m.height },
      demo: {
        ...(m.time !== undefined ? { time: m.time as TimeName } : {}),
        ...(m.startZ !== undefined ? { startZ: m.startZ } : {}),
        ...(m.season && (SEASON_NAMES as readonly string[]).includes(m.season)
          ? { season: m.season as SeasonName }
          : {}),
        ...(m.weather &&
        (WEATHER_NAMES as readonly string[]).includes(m.weather)
          ? { weather: m.weather as WeatherName }
          : {}),
      },
    });
  } catch (err) {
    post({
      type: "error",
      message: message(err),
      stage: "start",
      webgpu: err instanceof SceneStartError && err.webgpu,
    });
    return;
  }
  const r = run;
  lab = createLab(r);
  for (const q of queued.splice(0)) handle(r, q);
  r.sched.on("transition", (t) => {
    transitions.push(t);
    if (transitions.length > 2000)
      transitions.splice(0, transitions.length - 2000);
  });
  post({
    type: "ready",
    backend: r.demo.adapter.backendName,
    hasTimestamps: r.demo.adapter.hasTimestamps,
    gpu: r.demo.gpu,
  });
  snapshot(r);
  const timer = setInterval(() => {
    if (r.fault) {
      clearInterval(timer);
      post({
        type: "error",
        message: r.fault,
        stage: "running",
        webgpu: r.backend === "WebGPU",
      });
      lab?.stop();
      r.stop();
      run = null;
      return;
    }
    try {
      snapshot(r);
    } catch (err) {
      console.warn("[frameslice] snapshot failed", err);
    }
  }, SNAPSHOT_MS);
  if (m.autoQuality)
    autoQuality(
      r,
      () => benching,
      () => (qualityLowered = true),
    );
}

async function bench(r: SceneRun, opts: BenchOptions): Promise<void> {
  if (benching) return;
  benching = true;
  try {
    const rows = await runLabBench(r, lab!, opts, (done, total, label) =>
      post({ type: "benchStep", done, total, label }),
    );
    post({
      type: "bench",
      rows,
      backend: r.demo.adapter.backendName,
      quality: r.demo.quality.name,
    });
  } catch (err) {
    post({ type: "benchError", message: message(err) });
  } finally {
    benching = false;
  }
}

scope.onmessage = (e) => {
  const m = e.data;
  if (m.type === "init") void start(m);
  else if (run) handle(run, m);
  else queued.push(m);
};
