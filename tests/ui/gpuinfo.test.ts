import { describe, expect, it } from 'vitest';
import { adapterName, gpuInfo, isSoftwareName, realName } from '../../apps/demo/src/scene/gpuinfo';
import { browserName, findings, type BenchResult } from '../../apps/demo/src/bench';
import { SlowProbe } from '../../apps/demo/src/live';

describe('graphics chip', () => {
  it('spots software renderers by name', () => {
    expect(isSoftwareName('Google SwiftShader')).toBe(true);
    expect(isSoftwareName('llvmpipe (LLVM 15.0.7, 256 bits)')).toBe(true);
    expect(isSoftwareName('ANGLE (NVIDIA, NVIDIA GeForce GT 1030 (0x00001D01), OpenGL 4.5)')).toBe(false);
    expect(isSoftwareName(null)).toBe(false);
  });

  it('reads a WebGPU adapter, falling back from description to vendor and architecture', () => {
    expect(adapterName({ description: 'NVIDIA GeForce GT 1030' })).toBe('NVIDIA GeForce GT 1030');
    expect(adapterName({ vendor: 'nvidia', architecture: 'pascal', description: '' })).toBe('nvidia pascal');
    expect(adapterName({})).toBeNull();
    expect(gpuInfo({ device: { adapterInfo: { vendor: 'google', isFallbackAdapter: true } } })).toEqual({
      name: 'google',
      software: true,
    });
    expect(gpuInfo({})).toEqual({ name: null, software: false });
  });
});

const run = (gpuMs: number, software = false): BenchResult => ({
  id: 'x',
  at: '2026-12-17T18:00:00Z',
  kind: 'quick',
  device: {
    backend: 'WebGPU',
    timed: 'GPU timer queries',
    quality: 'low',
    thread: 'main thread',
    browser: 'Chrome on Linux',
    screen: '2560×1440 at 1x',
    cores: 4,
    touch: false,
    gpu: software ? 'Google SwiftShader' : null,
    software,
  },
  rows: [
    { mode: 'baseline', pressure: 1, fps: 0.9, drawnFps: 0.9, p95Ms: 1080, cpuMs: 13, gpuMs },
    { mode: 'scheduled', pressure: 1, fps: 1.9, drawnFps: 0.7, p95Ms: 2147, cpuMs: 5, gpuMs: gpuMs * 0.75 },
  ],
});

describe('device findings', () => {
  it('says first when the browser drew on the CPU', () => {
    expect(findings(run(1088, true))[0]).toMatch(/drew this on the CPU \(Google SwiftShader\)/);
  });
  it('flags a GPU far over the frame even when the chip name is hidden', () => {
    expect(findings(run(1088))[0]).toMatch(/GPU took 1088 ms for one frame/);
    expect(findings(run(9))[0]).not.toMatch(/GPU took/);
  });
});

describe('slow WebGPU probe', () => {
  const run = (gapMs: number, frames = 40) => {
    const p = new SlowProbe();
    let hit = false;
    for (let i = 0, t = 0; i < frames && !hit; i++, t += i < 10 ? 16 : gapMs) hit = p.frame(t, true);
    return { hit, p };
  };
  it('moves a one-second-a-frame WebGPU to WebGL 2', () => {
    const { hit, p } = run(1000);
    expect(hit).toBe(true);
    expect(p.verdict()).toMatch(/^WebGPU too slow in this browser: new pictures took 1000 ms each$/);
  });
  it('leaves a 60 fps WebGPU alone and stops probing', () => {
    expect(run(16.7, 400).hit).toBe(false);
  });
  it('leaves a slow start alone: 150 ms pictures for 4 s, then 60 fps', () => {
    const p = new SlowProbe();
    let t = 0;
    let hit = false;
    for (let i = 0; i < 400 && !hit; i++) {
      t += t < 4000 ? 150 : 16;
      hit = p.frame(t, true);
    }
    expect(hit).toBe(false);
  });
  it('leaves a steady 5 fps alone (slow, but not the broken path)', () => {
    expect(run(200, 200).hit).toBe(false);
  });
  it('ignores the warm-up and one long stall', () => {
    const p = new SlowProbe();
    let t = 0;
    let hit = false;
    for (let i = 0; i < 200 && !hit; i++) {
      t += i === 120 ? 5000 : i < 100 ? 40 : 16;
      hit = p.frame(t, true);
    }
    expect(hit).toBe(false);
  });
});

describe('masked graphics names', () => {
  it('treats a browser placeholder as hidden, keeps real chip names', () => {
    expect(realName('Brave')).toBeNull();
    expect(realName('WebKit WebGL')).toBeNull();
    expect(realName('Mesa Intel(R) UHD Graphics 630 (CFL GT2)')).toBe('Mesa Intel(R) UHD Graphics 630 (CFL GT2)');
    expect(realName('Apple GPU')).toBe('Apple GPU');
  });
  it('names Brave, which reports itself as Chrome', () => {
    const ua = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
    expect(browserName(ua)).toBe('Chrome on Linux');
    expect(browserName(ua, true)).toBe('Brave on Linux');
  });
});
