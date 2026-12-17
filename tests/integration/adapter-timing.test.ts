import { describe, expect, it } from 'vitest';
import type { WebGPURenderer } from 'three/webgpu';
import type { PCB } from '@frameslice/core';
import { ThreeAdapter, type ThreeLayer } from '../../packages/adapter-three/src/three-adapter';

// A renderer stand-in: no GPU, no timestamps. Layers that "draw" call the
// inspector hook the way three.js does at the start of a render pass.
function fakeRenderer() {
  return { backend: { trackTimestamp: false }, inspector: null } as unknown as WebGPURenderer & {
    inspector: { beginRender(uid?: string): void };
  };
}

const cpuLayer = (spinMs: number): ThreeLayer => ({
  target: null,
  weight: 0,
  render() {
    const end = performance.now() + spinMs;
    while (performance.now() < end) {
      /* busy CPU work, like building a chunk */
    }
  },
});

const gpuLayer: ThreeLayer = {
  target: null,
  render(r) {
    (r as unknown as { inspector: { beginRender(uid?: string): void } }).inspector.beginRender('pass-1');
  },
};

const pcb = (id: number, handle: ThreeLayer) => ({ id, handle }) as unknown as PCB;

describe('ThreeAdapter per-job timing', () => {
  it('times CPU-only jobs with the CPU clock, so the batch keeps per-job times', async () => {
    const a = new ThreeAdapter(fakeRenderer());
    const res = await a.runBatch([pcb(1, cpuLayer(3)), pcb(2, cpuLayer(0))], 1);
    expect(res.perJobMs).not.toBeNull();
    expect(res.perJobMs!.get(1)!).toBeGreaterThanOrEqual(2.5);
    expect(res.perJobMs!.get(2)!).toBeLessThan(2);
    expect(a.lastTiming).toBe('timestamp');
  });

  it('falls back to the wall clock when a job drew but no GPU time exists', async () => {
    const a = new ThreeAdapter(fakeRenderer());
    const res = await a.runBatch([pcb(1, cpuLayer(1)), pcb(2, gpuLayer)], 1);
    expect(res.perJobMs).toBeNull();
    expect(res.totalMs).toBeGreaterThan(0);
    expect(a.lastTiming).toBe('wallclock');
  });
});

describe('ThreeAdapter with GPU timestamps', () => {
  // Each submission gets a "work done" promise that the test resolves by hand,
  // like Safari calling back a display refresh late.
  function timedRenderer() {
    const pending: Array<() => void> = [];
    const queue = {
      onSubmittedWorkDone: () => new Promise<void>(res => pending.push(res)),
    };
    const r = {
      backend: { trackTimestamp: true, hasTimestamp: true, device: { queue }, timestampQueryPool: {} },
      inspector: null,
    } as unknown as WebGPURenderer;
    return { r, pending };
  }
  const settled = async (p: Promise<unknown>) => {
    let done = false;
    void p.then(() => (done = true));
    for (let i = 0; i < 5; i++) await Promise.resolve();
    return done;
  };

  it('releases a batch at once and reports busy while two frames are on the GPU', async () => {
    const { r, pending } = timedRenderer();
    const a = new ThreeAdapter(r);
    expect(await settled(a.runBatch([pcb(1, cpuLayer(0))], 1))).toBe(true);
    expect(a.busy()).toBe(false);
    expect(await settled(a.runBatch([pcb(1, cpuLayer(0))], 2))).toBe(true);
    // Two frames of work not finished: the scheduler should wait a frame.
    expect(a.busy()).toBe(true);
    pending[0]!();
    await settled(Promise.resolve());
    expect(a.busy()).toBe(false);
  });

  it('still waits for its own work without timestamps', async () => {
    const { r, pending } = timedRenderer();
    (r as unknown as { backend: { trackTimestamp: boolean } }).backend.trackTimestamp = false;
    const a = new ThreeAdapter(r);
    const first = a.runBatch([pcb(1, cpuLayer(0))], 1);
    expect(await settled(first)).toBe(false);
    pending[0]!();
    expect(await settled(first)).toBe(true);
  });
});
