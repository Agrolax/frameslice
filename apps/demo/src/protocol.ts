/** Messages between the page (main.ts) and the scene worker (worker.ts). */
import type { GpuInfo } from "./scene/gpuinfo";
import type { WorldLive } from "./room";
import type {
  FrameRecord,
  Metrics,
  PCB,
  TransitionEvent,
} from "@frameslice/core";
import type { BenchOptions, BenchRow, LoopMode, Stats } from "./live";
import type { QualityName } from "./scene/quality";
import type { DriveInput } from "./scene/vehicle";
import type { DeadlockMode } from "./deadlock";
import type { NearBoard } from "./scene/boards";
import type { LabReport, LabSettings } from "./tuner";

export type ToWorker =
  | {
      type: "init";
      canvas: OffscreenCanvas;
      width: number;
      height: number;
      devicePixelRatio: number;
      quality: QualityName;
      autoQuality: boolean;
      forceWebGL: boolean;
      keepWebGPU: boolean;
      budgetStretch?: boolean;
      mode: LoopMode;
      /** Time of day to start at (?time=). */
      time?: string | number;
      /** Metres along the road to start at (?at=). */
      startZ?: number;
      /** Season and weather to start in (?season=, ?weather=). */
      season?: string;
      weather?: string;
    }
  | { type: "resize"; width: number; height: number }
  | { type: "pressure"; x: number }
  | { type: "budget"; ms: number }
  | { type: "policy"; name: string }
  | { type: "resetStats" }
  | { type: "drive"; input: DriveInput }
  | { type: "autopilot"; on: boolean }
  | { type: "pause"; on: boolean }
  | { type: "step" }
  | { type: "load"; job: string; times: number }
  | { type: "time"; t: number | string }
  | { type: "weather"; w: string }
  | { type: "season"; s: string }
  /** Ask the "photo" job for a still; it comes back as photo (or photoError). */
  | { type: "photo" }
  | { type: "deadlock"; mode: DeadlockMode }
  | { type: "breakDeadlock" }
  /** Simulation tab: governor, dynamic resolution and artificial load. */
  | { type: "lab"; settings: Partial<LabSettings> }
  /** Run the benchmark (Bench tab); progress comes back as benchStep, the result as bench. */
  | { type: "bench"; opts: BenchOptions };

/** A PCB without its handle (the handle holds GPU objects and cannot be copied). */
export type PcbData = Omit<PCB, "handle" | "hasWork"> & { handle: null };

export interface Snapshot {
  type: "snapshot";
  jobs: PcbData[];
  /** The newest records, enough for the Gantt chart. Older ones stay in the worker. */
  trace: FrameRecord[];
  transitions: TransitionEvent[];
  metrics: Metrics;
  budgetMs: number;
  policyName: string;
  stats: Stats;
  quality: QualityName;
  qualityLowered: boolean;
  /** Md's board the jeep is passing, for the link over the scene. */
  board: NearBoard | null;
  /** The weather on screen (clear, cloudy, rain, storm or snow). */
  weather: string;
  /** The Simulation tab's state, measured on the scene's thread. */
  lab: LabReport;
  /** Season, speed camera, mud and photo, for the Control room. */
  live: WorldLive;
}

export type FromWorker =
  | { type: "ready"; backend: string; hasTimestamps: boolean; gpu: GpuInfo }
  | Snapshot
  | { type: "benchStep"; done: number; total: number; label: string }
  | { type: "bench"; rows: BenchRow[]; backend: string; quality: QualityName }
  | { type: "benchError"; message: string }
  | { type: "photo"; blob: Blob; width: number; height: number }
  | { type: "photoError"; message: string }
  | {
      type: "error";
      message: string;
      stage: "start" | "running";
      webgpu: boolean;
    };
