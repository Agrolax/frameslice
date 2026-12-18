/**
 * The scene's own settings and live numbers, for the Control room tab.
 *
 * main.ts fills this in as the scene starts, falls back or changes quality;
 * the dashboard reads it. Quality and the scene thread take a page reload, so
 * those two are links; time of day and weather change the running scene.
 */
import type { QualityName } from "./scene/quality";
import type { WorldInfo } from "./scene";

/** The world's live extras for the Control room (season, speed camera, mud, photo). */
export interface WorldLive {
  season: string;
  snow: number;
  cameraKmh: number | null;
  cameraOver: boolean;
  cameraAgo: number | null;
  camerasMissed: number;
  speedLimit: number;
  dirt: number;
  landmarks: number;
  photo: "idle" | "waiting";
  photoWaited: number;
  photoSize: [number, number] | null;
}

export function worldLive(i: WorldInfo): WorldLive {
  return {
    season: i.season,
    snow: i.snow,
    cameraKmh: i.cameraKmh,
    cameraOver: i.cameraOver,
    cameraAgo: i.cameraAgo,
    camerasMissed: i.camerasMissed,
    speedLimit: i.speedLimit,
    dirt: i.dirt,
    landmarks: i.landmarks,
    photo: i.photo,
    photoWaited: i.photoWaited,
    photoSize: i.photoSize,
  };
}

export interface RoomStats {
  fps: number;
  /** 95th-percentile frame time. */
  p95Ms: number;
  /** The page's main thread per frame (includes the scene loop when it runs there). */
  mainMs: number;
  /** The worker's frame loop per frame, when the scene runs in a worker. */
  workerMs: number | null;
  /** Measured GPU time per frame, or null when the GPU is not timed. */
  gpuMs: number | null;
}

export interface RoomState {
  /** "WebGPU", "WebGL 2" or "Simulated GPU". */
  renderer: string;
  /** Graphics chip the browser reports, or null when hidden or simulated. */
  gpuName: string | null;
  /** The browser draws on the CPU (SwiftShader, llvmpipe and the like). */
  software: boolean;
  /** How GPU time is measured, or '' for the simulated GPU. */
  timing: string;
  /** Why the renderer is not the first choice, if it isn't. */
  fallback: string;
  noScheduler: boolean;
  stats: RoomStats | null;
  quality: QualityName | null;
  qualityLowered: boolean;
  thread: "main" | "worker" | null;
  canWorker: boolean;
  /** The time of day last picked here, or null before any pick. */
  time: string | null;
  /** The weather picked here (auto follows its own loop). */
  weather: string;
  /** The weather on screen right now. */
  weatherNow: string | null;
  /** The season picked here (auto runs the year). */
  season: string;
  live: WorldLive | null;
  /** The last photo's state on this page: asked, saved, or failed with a reason. */
  photoNote: string | null;
  /** Sound effects on, and their volume 0..1. */
  soundOn: boolean;
  soundVolume: number;
  /** Why sound is quiet right now, or null while it plays (or can't play here). */
  soundNote: string | null;
  /** False when the scene can't make sound here (worker mode, no Web Audio). */
  canSound: boolean;
}

export interface RoomActions {
  setTime?: (t: string) => void;
  setWeather?: (w: string) => void;
  setSeason?: (s: string) => void;
  takePhoto?: () => void;
  setSoundOn?: (on: boolean) => void;
  setSoundVolume?: (v: number) => void;
}

export class Room {
  state: RoomState = {
    renderer: "Simulated GPU",
    gpuName: null,
    software: false,
    timing: "",
    fallback: "",
    noScheduler: false,
    stats: null,
    quality: null,
    qualityLowered: false,
    thread: null,
    canWorker: false,
    time: null,
    weather: "auto",
    weatherNow: null,
    season: "auto",
    live: null,
    photoNote: null,
    soundOn: true,
    soundVolume: 0.7,
    soundNote: null,
    canSound: false,
  };
  actions: RoomActions = {};
  private listeners = new Set<() => void>();

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getState = (): RoomState => this.state;

  patch(p: Partial<RoomState>): void {
    let changed = false;
    for (const k of Object.keys(p) as (keyof RoomState)[]) {
      if (this.state[k] !== p[k]) changed = true;
    }
    if (!changed) return;
    this.state = { ...this.state, ...p };
    for (const fn of this.listeners) fn();
  }

  setActions(a: RoomActions): void {
    this.actions = { ...this.actions, ...a };
    for (const fn of this.listeners) fn();
  }

  setTime(t: string): void {
    this.actions.setTime?.(t);
    this.patch({ time: t });
  }

  setWeather(w: string): void {
    this.actions.setWeather?.(w);
    this.patch({ weather: w });
  }

  setSeason(s: string): void {
    this.actions.setSeason?.(s);
    this.patch({ season: s });
  }

  setSoundOn(on: boolean): void {
    this.actions.setSoundOn?.(on);
  }

  setSoundVolume(v: number): void {
    this.actions.setSoundVolume?.(v);
  }

  takePhoto(): void {
    this.actions.takePhoto?.();
    this.patch({ photoNote: "Asked" });
  }
}

/** This page's address with one parameter changed (quality and thread need a reload). */
export function withParam(
  key: string,
  value: string,
  search = location.search,
): string {
  const p = new URLSearchParams(search);
  p.set(key, value);
  return `?${p}`;
}
