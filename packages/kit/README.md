# @frameslice/kit

[![npm](https://img.shields.io/npm/v/@frameslice/kit?color=cb3837&logo=npm)](https://www.npmjs.com/package/@frameslice/kit)

Frameslice as a package for any browser game. You wrap each piece of
per-frame work as a job, call `tick()` once per animation frame, and the
scheduler decides which jobs fit this frame's time budget. Your game keeps its
own renderer and loop; the kit works with Three.js, Babylon, PixiJS, a plain
canvas or anything else, because it only times and orders your functions.

Beacon Island ([live](https://frameslice.vercel.app/demo-game), code in
[`apps/demo/src/island/`](https://github.com/Md-Mosabbir/frameslice/tree/main/apps/demo/src/island))
is a whole game built this way. It talks to the scheduler only through this API.

## Install

```sh
npm install @frameslice/kit
```

ES modules with TypeScript types. The core scheduler is bundled in; the only
dependency is `lil-gui`, used by the optional panel.

## Use it

```ts
import { createScheduler } from '@frameslice/kit';
import { createPanel } from '@frameslice/kit/panel';

const fs = createScheduler({ budgetMs: 10, policy: 'priority-aging' });

fs.submit({ name: 'input', mandatory: true, run: ({ dt }) => player.update(dt) });
fs.submit({ name: 'water', priority: 1, run: ({ sinceLastRun }) => water.update(sinceLastRun) });
fs.submit({ name: 'tiles', priority: 3, hasWork: () => terrain.hasWork(), run: () => terrain.buildNext() });
fs.submit({ name: 'minimap', priority: 1, every: 3, run: () => minimap.draw() });
fs.submit({ name: 'draw', mandatory: true, last: true, run: () => renderer.render(scene, camera) });

createPanel(fs, { title: 'My game' }); // optional floating panel
renderer.setAnimationLoop(() => fs.tick());
```

## API

`createScheduler({ budgetMs?, policy?, window?, displayMs? })` returns a `Kit`.

| Member | What it does |
| --- | --- |
| `submit(job)` | Adds a job. Returns a handle with `heavy` (run the code n times, for load tests) and `remove()`. |
| `tick()` | Call once per animation frame. Runs the mandatory jobs and the optional jobs that fit. |
| `stats()` | fps, mean and p95 frame time, late frames per minute, and per-job turns, waits and cost. |
| `bench({ seconds, pressures })` | Runs the game with no scheduler and then scheduled, at several loads, and returns rows to compare. |
| `policy`, `budgetMs`, `mode`, `paused` | Live settings. `mode = 'baseline'` runs every job every frame (no scheduler). |
| `job(name)`, `jobs()`, `resetStats()` | Look-ups and reset. |

A job (`KitJob`):

| Field | Meaning |
| --- | --- |
| `name`, `run(ctx)` | Required. `ctx` has `dt`, `frame`, `sinceLastRun` (catch up after a skip) and `extra` (a load-test copy). |
| `priority` | Higher first under the priority policies. |
| `mandatory` | Runs every frame, outside the budget. Use it for input and the draw. |
| `last` | Runs after every other picked job (the draw). |
| `every` | At most once every n frames. |
| `hasWork()` | False means the job waits, like a process blocked on I/O, and is not picked. |
| `costHintMs`, `deps`, `color`, `about` | First cost guess, jobs it reads from, panel colour and a plain description. |

Policies: `'fcfs'`, `'sjf'`, `'rr'`, `'priority'` and `'priority-aging'`
(priority that rises the longer a job waits, so low-priority work is not
starved).

## The panel

`createPanel(kit, { title, closed, assistant })` adds a floating lil-gui
panel: mode, policy, budget, pause, load sliders, a live job table, the
bench, and with `assistant: { endpoint }` a box to ask an AI helper that can
read the live numbers and change settings. The helper needs a server route of
your own that keeps the API key; the repository's
[`api/island.ts`](https://github.com/Md-Mosabbir/frameslice/blob/main/api/island.ts)
is one for Gemini. Leave `assistant` out and the panel has no helper.

## What the numbers mean

Each job is timed with the wall clock around its `run()` call. That is its
CPU time plus the time to record its GPU commands. It is not GPU time, which
the browser does not report per job without timer queries. The main
Frameslice demo measures GPU time through its Three.js adapter; the kit is
the simple, renderer-free version.

MIT licence. Source: [github.com/Md-Mosabbir/frameslice](https://github.com/Md-Mosabbir/frameslice).
