/**
 * Dev-only: start the demo scene on WebGPU in Node and either take
 * screenshots or soak it, logging heap and live GPU objects.
 *
 *   VK_ICD_FILENAMES=/usr/share/vulkan/icd.d/lvp_icd.json \
 *     npx tsx tools/headless/run.ts --seconds 20 --shot out.png --w 1440 --h 900
 *
 * Options: --seconds N  --shot file.png  --w --h  --quality low|medium|high
 *          --soak (log every --every seconds)  --every N  --pressure X
 *          --drive (let the demo's autopilot drive)  --log file.csv
 *          --time day|dusk|night|dawn|0..1  --still (time of day stays put)
 *          --load terrain=8,sky=4 (heavy jobs)  --policy name
 *          --input throttle,steer (drive by hand)  --input-after seconds  --boost
 */
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { FakeCanvas, counters, installWebGPU, writePng } from './gpu-env';

const args = process.argv.slice(2);
const arg = (k: string, d?: string) => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? (args[i + 1] ?? '') : d;
};
const has = (k: string) => args.includes(`--${k}`);

installWebGPU();
// Node's fetch has no file: URLs; the scene loads its jeep model with one.
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const u = input instanceof URL ? input : new URL(String(input));
  if (u.protocol === 'file:') return new Response(readFileSync(fileURLToPath(u)));
  return realFetch(input, init);
}) as typeof fetch;
const W = Number(arg('w', '960'));
const H = Number(arg('h', '600'));
const seconds = Number(arg('seconds', '10'));
const every = Number(arg('every', '30'));
const shot = arg('shot');
const logFile = arg('log');

const consoleErrors: string[] = [];
const origErr = console.error;
console.error = (...a: unknown[]) => {
  if (consoleErrors.length < 50) consoleErrors.push(a.map(String).join(' ').slice(0, 300));
  origErr(...a);
};
process.on('unhandledRejection', e => consoleErrors.push(`unhandledRejection: ${String(e)}`));

const { startScene } = await import('../../apps/demo/src/live');
const canvas = new FakeCanvas(W, H);
const t0 = performance.now();
const run = await startScene(canvas as unknown as HTMLCanvasElement, {
  quality: (arg('quality', 'medium') as 'low' | 'medium' | 'high'),
  forceWebGL: false,
  mode: 'scheduled',
  devicePixelRatio: 1,
  cssSize: { width: W, height: H },
  demo: {
    startZ: Number(arg('start-z', '0')),
    ...(arg('time') ? { time: isNaN(Number(arg('time'))) ? (arg('time') as 'day') : Number(arg('time')) } : {}),
    ...(has('still') ? { dayCycle: false } : {}),
    ...(arg('weather') ? { weather: arg('weather') as 'rain' } : {}),
    ...(arg('weather-start') ? { weatherStart: Number(arg('weather-start')) } : {}),
  },
});
// --load job=N[,job=N]: make jobs heavy on purpose.
for (const kv of (arg('load') ?? '').split(',').filter(Boolean)) {
  const [job, n] = kv.split('=');
  run.demo.setLoad(job as 'terrain', Number(n));
}
if (arg('policy')) {
  const { defaultPolicies } = await import('@frameslice/dashboard');
  const make = defaultPolicies()[arg('policy')!];
  if (!make) throw new Error(`Unknown policy ${arg('policy')}: try ${Object.keys(defaultPolicies()).join(', ')}`);
  run.sched.policy = make();
}
// --deadlock same|opposite|opposite-wait: the deadlock demo's lock order (and no auto-break with -wait).
if (arg('deadlock')) {
  const { applyDeadlockMode } = await import('../../apps/demo/src/deadlock');
  const v = arg('deadlock')!;
  applyDeadlockMode(run.sched, { order: v.startsWith('opposite') ? 'opposite' : (v as 'same'), recovery: v.endsWith('-wait') ? 'wait' : 'preempt' });
}
console.log(`scene up in ${((performance.now() - t0) / 1000).toFixed(1)} s on ${run.demo.adapter.backendName}`);
if (arg('pressure')) run.demo.setPressure(Number(arg('pressure')));
run.demo.setAutopilot(true);
// --input throttle,steer: drive by hand instead (e.g. off the road, to see the wheel tracks).
if (arg('input')) {
  const [throttle, steer] = arg('input')!.split(',').map(Number);
  setTimeout(() => run.demo.setInput({ throttle: throttle ?? 0, steer: steer ?? 0, brake: false, boost: has('boost') }), Number(arg('input-after', '0')) * 1000);
} else if (has('boost')) {
  // Autopilot keeps driving; the boost raises its cruise speed.
  run.demo.setInput({ throttle: 0, steer: 0, brake: false, boost: true });
}

const sample = (t: number) => {
  globalThis.gc?.();
  const m = process.memoryUsage();
  const info = (run.demo.renderer as any).info;
  const s = run.stats();
  return {
    t: Math.round(t),
    frame: run.sched.getTrace().at(-1)?.frame ?? 0,
    fps: s.fps.toFixed(1),
    heapMB: (m.heapUsed / 2 ** 20).toFixed(1),
    rssMB: (m.rss / 2 ** 20).toFixed(0),
    gpuBuffers: counters.buffers,
    gpuBufMB: (counters.bufferBytes / 2 ** 20).toFixed(2),
    gpuTextures: counters.textures,
    gpuTexMB: (counters.textureBytes / 2 ** 20).toFixed(2),
    geometries: info?.memory?.geometries,
    textures3: info?.memory?.textures,
    trace: run.sched.getTrace().length,
    gpuErrors: counters.errors.length,
    consoleErrors: consoleErrors.length,
    lost: counters.lost ?? '',
    sceneError: run.fault ?? "",
    warnings: run.warnings.count,
    ...(run.demo as any).info?.(),
  };
};
if (logFile) writeFileSync(logFile, Object.keys(sample(0)).join(',') + '\n');
const start = performance.now();
let next = every;
// --lose-at N: destroy the GPU device after N seconds, to check that the scene reports a fault.
const loseAt = arg('lose-at');
if (loseAt) {
  setTimeout(() => {
    console.log('destroying the GPU device');
    (run.demo.renderer.backend as any).device?.destroy();
  }, Number(loseAt) * 1000);
}
await new Promise<void>(resolve => {
  const iv = setInterval(() => {
    const t = (performance.now() - start) / 1000;
    if (has('soak') && t >= next) {
      next += every;
      const row = sample(t);
      console.log(JSON.stringify(row));
      if (logFile) appendFileSync(logFile, Object.values(row).join(',') + '\n');
    }
    if (t >= seconds) {
      clearInterval(iv);
      resolve();
    }
  }, 200);
});
if (shot) {
  const img = await canvas.read();
  writePng(shot, img);
  console.log(`wrote ${shot}`);
}
const end = sample((performance.now() - start) / 1000);
console.log('END', JSON.stringify(end));
{
  // What the scheduler did over the last 300 frames, per job, and what the dashboard would say.
  const { summarizeNow } = await import('@frameslice/dashboard');
  const { JOB_LABELS, JOB_EFFECTS } = await import('../../apps/demo/src/scene/plan');
  const recs = run.sched.getTrace().slice(-300);
  const jobs: Record<string, Record<string, number>> = {};
  for (const r of recs) for (const d of r.decisions ?? []) (jobs[d.name] ??= {})[d.outcome] = ((jobs[d.name] ??= {})[d.outcome] ?? 0) + 1;
  const timed = recs.filter(r => r.actualMs !== null && !r.deferred);
  const avg = timed.reduce((a, r) => a + r.actualMs!, 0) / Math.max(1, timed.length);
  console.log('SCHED', JSON.stringify({ policy: run.sched.policy.name, frames: recs.length, avgBatchMs: +avg.toFixed(2), jobs }));
  for (const line of summarizeNow(run.sched.getTrace(), run.sched.getJobs(), { labels: JOB_LABELS, effects: JOB_EFFECTS, window: 300 })) console.log('SAYS', line);
}
if (counters.errors.length) console.log('GPU ERRORS:\n' + [...new Set(counters.errors)].join('\n'));
if (consoleErrors.length) console.log('CONSOLE ERRORS:\n' + [...new Set(consoleErrors)].join('\n'));
run.stop();
process.exit(0);
