/**
 * The scene's own settings and live numbers, for the Control room tab.
 *
 * main.ts fills this in as the scene starts, falls back or changes quality;
 * the dashboard reads it. Quality and the scene thread take a page reload, so
 * those two are links; time of day and weather change the running scene.
 */
import type { QualityName } from './scene/quality';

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
  /** How GPU time is measured, or '' for the simulated GPU. */
  timing: string;
  /** Why the renderer is not the first choice, if it isn't. */
  fallback: string;
  noScheduler: boolean;
  stats: RoomStats | null;
  quality: QualityName | null;
  qualityLowered: boolean;
  thread: 'main' | 'worker' | null;
  canWorker: boolean;
  /** The time of day last picked here, or null before any pick. */
  time: string | null;
  /** The weather picked here (auto follows its own loop). */
  weather: string;
  /** The weather on screen right now. */
  weatherNow: string | null;
}

export interface RoomActions {
  setTime?: (t: string) => void;
  setWeather?: (w: string) => void;
}

export class Room {
  state: RoomState = {
    renderer: 'Simulated GPU',
    timing: '',
    fallback: '',
    noScheduler: false,
    stats: null,
    quality: null,
    qualityLowered: false,
    thread: null,
    canWorker: false,
    time: null,
    weather: 'auto',
    weatherNow: null,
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
}

/** This page's address with one parameter changed (quality and thread need a reload). */
export function withParam(key: string, value: string, search = location.search): string {
  const p = new URLSearchParams(search);
  p.set(key, value);
  return `?${p}`;
}
