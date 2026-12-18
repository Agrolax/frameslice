# Frameslice

[![npm](https://img.shields.io/npm/v/@frameslice/kit?label=%40frameslice%2Fkit&color=cb3837&logo=npm)](https://www.npmjs.com/package/@frameslice/kit)

A cooperative, frame-level job scheduler for WebGPU, built as a CSE 323
(Operating Systems) project at NSU. Render work is split into jobs. Each job is
treated like a process with a PCB, a state machine, a priority and a measured
burst time. Every display frame the scheduler picks the jobs that fit a GPU time
budget, using FCFS, SJF, Round Robin or Priority with aging, and hands that batch to
the GPU.

The demo is a jeep on a winding dirt road through sunny hills that never end.
Ten jobs compete for each frame. Five are CPU work: four stream the world in as
the jeep drives (terrain chunks, props, grass, dust) and only have work when new
ground comes into range, and one runs the weather (rain, snow and lightning)
while it is not clear. Four are GPU passes (sky, wheel tracks, minimap, bloom);
"draw" renders the frame and always runs. A skipped job keeps its last result: the
clouds stop, the minimap greys out, new ground and lakes stop appearing. Days
turn to night, with Bruno Simon's day cycle, fireflies, water and weather ported
from folio-2025. The weather runs on its own 5-minute loop, apart from the
4-minute day, so all of it shows up within 10 minutes. The dashboard beside the scene says in plain sentences what is
happening, shows a labelled timeline of which job ran, waited or was skipped,
and lets you pause, step one frame and inspect why each job did what it did.
Make one job heavy on purpose (its real code runs N times), switch the policy,
and watch the bottleneck in the scene and on the panel.

Drive with the arrow keys or WASD (Space brakes, Shift boosts, P toggles the autopilot, F or the corner button
goes full screen). On a
phone, hold the left or right half of the scene.

> This is not an operating system and it does not preempt shaders. The GPU runs
> whatever it is given; scheduling happens between frames, in JavaScript, the same
> way a cooperative OS only switches tasks when they yield.

## Quick start

```bash
npm ci
npm test            # 114 unit and integration tests, no GPU needed
npm run typecheck
npm run bench       # policy x budget sweep, writes bench/results/
npm run dev         # demo at http://localhost:5173
npm run build       # static site in apps/demo/dist
```

Node 20 or later. The demo uses WebGPU where the browser offers it and falls back
to WebGL 2 everywhere else: one Three.js `WebGPURenderer` runs the same TSL shaders
on either API. If WebGPU fails while running (device lost, repeated GPU errors), the
scene restarts on WebGL 2 by itself; see [the guide](docs/guide.md) for the rules. The line under the title
says which one is in use and how jobs are timed (GPU timer queries when the browser
has them, the wall clock otherwise). The page always starts on a simulated GPU, so
the dashboard works at once, and switches to the scene when the first real frame
comes back. If neither API can start the scene, it stays on the simulation and shows
the browser's error message.

Page options, which can be combined (for example `?worker=1&bench`):

| Address | What it does |
| --- | --- |
| `?quality=low`, `medium`, `high` | Fixes the quality tier. Without it, desktops start on medium, phones on low, and the page drops a tier when it runs under 50 fps. |
| `?worker=1` | Runs the scene, the scheduler and the frame loop in a Web Worker on an OffscreenCanvas. The page keeps only the dashboard. `?worker=0` (the default) runs everything on the main thread. |
| `?mode=baseline` | No scheduler: every job renders every frame. For comparison. |
| `?bench` | Measures the baseline and the scheduler at pressure ×1, ×2 and ×3 (about 35 seconds) and shows a table. |
| `?webgl` | Skips WebGPU and uses WebGL 2. |
| `?sim` | Skips the GPU and runs the simulation only. |
| `?time=night` | Starts at that time of day (`day`, `dusk`, `night`, `dawn` or 0..1). |
| `?at=300` | Starts the jeep that many metres along the road. Md's boards stand at 70, 300, 530 m and so on. |

The header shows frames per second, the slowest frames, time per frame on the main
thread (and on the worker thread with `?worker=1`), and GPU time when the browser
has timer queries.

Live copy: https://frameslice.vercel.app

## Use it in your own game

The scheduler is on npm as [`@frameslice/kit`](https://www.npmjs.com/package/@frameslice/kit).
It works with any browser game loop (Three.js, Babylon, PixiJS, a plain canvas):
wrap each piece of per-frame work as a job and call `tick()` once per frame.

```bash
npm install @frameslice/kit
```

Usage, the API and the optional panel are in [packages/kit/README.md](packages/kit/README.md).

## What is where

| Folder | What it is |
| --- | --- |
| `packages/core` | The scheduler: PCB and states, the four policies, dependencies, frame budget, cost estimator, metrics. No GPU code. |
| `packages/adapter-fake` | A seeded fake GPU, so tests and the benchmark run in Node. |
| `packages/adapter-three` | Runs a batch on Three.js `WebGPURenderer`, one render target per job, and measures GPU time. |
| `packages/kit` | The scheduler as a package for any game, published on npm as [`@frameslice/kit`](https://www.npmjs.com/package/@frameslice/kit), with an optional lil-gui panel. |
| `packages/dashboard` | PCB table, Gantt chart, metrics and the controls (policy, budget, pressure). Plain TypeScript and canvas. |
| `apps/demo` | The web page: the hill road scene (`src/scene/`), the AI helper (`src/agent/`), controls, and the wiring in `src/main.ts`. |
| `api` | The AI helper's server route (`/api/agent`): prompt, function list, Gemini and Grok adapters. Holds the keys. |
| `bench` | Benchmark harness and its results. |
| `tests` | Vitest unit, integration and world tests. |
| `tools/headless` | Runs the real scene on WebGPU in Node (Dawn) for soak tests and screenshots. |
| `docs/guide.md` | Start here. Maps every OS concept to the exact file and function, and explains how to run, test and deploy. |
| `docs/sounds.md` | How each sound effect is made in code, with no recordings and no music. |

## Deploying

The repo is set up for Vercel (`vercel.json`): install `npm ci`, build
`npm run build`, output `apps/demo/dist`. Steps are in [docs/guide.md](docs/guide.md#deploy).

## Credits

- The trees, bushes, flowers, grass, ground colours, wind and shading are ported from
  [folio-2025](https://github.com/brunosimon/folio-2025) by Bruno Simon (MIT), including
  his tree models and foliage texture. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- The jeep model comes from Md's own "Infinite Jeep World" project.
- Built with [three.js](https://threejs.org) (MIT), Vite and Vitest.
