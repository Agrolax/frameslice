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
