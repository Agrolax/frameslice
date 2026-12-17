/**
 * Turns per-pass GPU timestamps into per-frame and per-job GPU time.
 *
 * Adding up each pass's own (end - start) over-counts on GPUs that overlap
 * work: Apple's tile-based GPUs start the next pass's vertex work while the
 * last one is still shading, and a pass of frame N can start while frame N-1
 * is still on the GPU. On an iPhone at pressure x8 the summed passes came to
 * 80 ms a frame while frames arrived every 27 ms, which cannot be.
 *
 * So a frame's GPU time is the length of the union of its pass intervals,
 * each clipped to start no earlier than the previous frame's last pass ended
 * (the GPU works through the queue in order). Each job gets its share of that
 * time in proportion to its summed pass durations. Without start and end
 * times (WebGL timer queries give durations only, and never overlap) the
 * durations are used as they are.
 */

export interface PassTime<Id> {
  id: Id;
  /** (end - start) of the pass, ms. */
  ms: number;
  /** Start and end on the GPU clock, ms. Absent when only durations are known. */
  start?: number;
  end?: number;
}

export interface FrameGpuTime<Id> {
  /** GPU time of the frame, ms. */
  totalMs: number;
  /** Plain sum of the pass durations, ms (what was reported before Dec 17). */
  summedMs: number;
  /** Each job's share of totalMs. */
  perJob: Map<Id, number>;
  /** End of the frame's last pass on the GPU clock, when known. */
  end: number | null;
}

/** Length covered by a set of intervals. */
export function unionLength(spans: ReadonlyArray<readonly [number, number]>): number {
  const sorted = spans.filter(([s, e]) => e > s).sort((a, b) => a[0] - b[0]);
  let total = 0;
  let curS = Number.NEGATIVE_INFINITY;
  let curE = Number.NEGATIVE_INFINITY;
  for (const [s, e] of sorted) {
    if (s > curE) {
      if (curE > curS) total += curE - curS;
      curS = s;
      curE = e;
    } else if (e > curE) curE = e;
  }
  if (curE > curS) total += curE - curS;
  return total;
}

/**
 * GPU time of one frame. `prevEnd` is when the previous frame's last pass
 * ended on the same clock (null when unknown).
 */
export function frameGpuTime<Id>(passes: ReadonlyArray<PassTime<Id>>, prevEnd: number | null): FrameGpuTime<Id> {
  let summed = 0;
  const raw = new Map<Id, number>();
  for (const p of passes) {
    const ms = Math.max(0, p.ms);
    summed += ms;
    raw.set(p.id, (raw.get(p.id) ?? 0) + ms);
  }
  // Spans that all collapse to a point (a coarse clock) say nothing: keep the durations.
  const timed =
    passes.length > 0 && passes.every(p => p.start !== undefined && p.end !== undefined) && passes.some(p => p.end! > p.start!);
  let total = summed;
  let end: number | null = null;
  if (timed) {
    const floor = prevEnd ?? Number.NEGATIVE_INFINITY;
    const spans: Array<[number, number]> = passes.map(p => [Math.max(p.start!, floor), p.end!]);
    end = Math.max(...passes.map(p => p.end!));
    total = Math.min(summed, unionLength(spans));
  }
  const k = summed > 0 ? total / summed : 0;
  const perJob = new Map<Id, number>();
  for (const [id, ms] of raw) perJob.set(id, ms * k);
  return { totalMs: total, summedMs: summed, perJob, end };
}

/** Pool internals read by tapSpans (three's WebGPUTimestampQueryPool). */
interface PoolInternals {
  queryOffsets?: Map<string, number>;
  resultBuffer?: { getMappedRange(offset?: number, size?: number): ArrayBuffer };
  _resolveQueries?: () => Promise<number>;
  __framesliceSpans?: Map<string, [number, number]>;
}

/**
 * Keeps the start and end time of every pass three's WebGPU timestamp pool
 * reads back (three keeps only the duration). Returns the map it fills, keyed
 * by pass uid, or null when the pool is not the WebGPU one.
 */
export function tapSpans(pool: unknown): Map<string, [number, number]> | null {
  const p = pool as PoolInternals | null;
  if (!p) return null;
  if (p.__framesliceSpans) return p.__framesliceSpans;
  const buffer = p.resultBuffer;
  if (typeof p._resolveQueries !== 'function' || !buffer || typeof buffer.getMappedRange !== 'function' || !(p.queryOffsets instanceof Map)) {
    return null;
  }
  const spans = new Map<string, [number, number]>();
  let offsets: Map<string, number> | null = null;
  const resolve = p._resolveQueries.bind(p);
  p._resolveQueries = () => {
    offsets = new Map(p.queryOffsets);
    return resolve();
  };
  const mapped = buffer.getMappedRange.bind(buffer);
  buffer.getMappedRange = (offset?: number, size?: number) => {
    const range = mapped(offset, size);
    try {
      if (offsets) {
        const t = new BigUint64Array(range);
        spans.clear();
        for (const [uid, at] of offsets) {
          const s = t[at];
          const e = t[at + 1];
          if (s !== undefined && e !== undefined && e >= s) spans.set(uid, [Number(s) / 1e6, Number(e) / 1e6]);
        }
      }
    } catch {
      spans.clear();
    }
    offsets = null;
    return range;
  };
  p.__framesliceSpans = spans;
  return spans;
}
