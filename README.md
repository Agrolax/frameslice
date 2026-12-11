# Frameslice

A cooperative, frame-level job scheduler for WebGPU, built as a CSE 323
(Operating Systems) project at NSU. Render work is split into jobs. Each job is
treated like a process with a PCB, a state machine, a priority and a measured
burst time. Every display frame the scheduler picks the jobs that fit a GPU time
budget, using FCFS, SJF, Round Robin or Priority with aging, and hands that batch to
the GPU.

The demo is a small floating island at golden hour. Six jobs compete for each frame:
grass, lagoon, trees, clouds, particles and post. A job that is skipped keeps its
last picture, so it freezes, and it fades to grey the longer it waits. The
dashboard beside the island shows the PCBs, a Gantt chart and live metrics. Switch the
policy or squeeze the budget, and you can see starvation and aging happen.

> This is not an operating system and it does not preempt shaders. The GPU runs
> whatever it is given; scheduling happens between frames, in JavaScript, the same
> way a cooperative OS only switches tasks when they yield.

## Quick start

```bash
npm ci
npm test            # 59 unit and integration tests, no GPU needed
npm run typecheck
npm run bench       # policy x budget sweep, writes bench/results/
npm run dev         # demo at http://localhost:5173
npm run build       # static site in apps/demo/dist
```

Node 20 or later. The demo uses WebGPU where the browser offers it and falls back
to WebGL 2 everywhere else, the same way Bruno Simon's folio-2025 does: one Three.js
`WebGPURenderer` runs the same TSL shaders on either API. The line under the title
says which one is in use and how jobs are timed (GPU timer queries when the browser
has them, the wall clock otherwise). The page always starts on a simulated GPU, so
the dashboard works at once, and switches to the island when the first real frame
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

The header shows frames per second, the slowest frames, time per frame on the main
thread (and on the worker thread with `?worker=1`), and GPU time when the browser
has timer queries.

Live copy: https://frameslice.vercel.app

## What is where

| Folder | What it is |
| --- | --- |
| `packages/core` | The scheduler: PCB and states, the four policies, dependencies, frame budget, cost estimator, metrics. No GPU code. |
| `packages/adapter-fake` | A seeded fake GPU, so tests and the benchmark run in Node. |
| `packages/adapter-three` | Runs a batch on Three.js `WebGPURenderer`, one render target per job, and measures GPU time. |
| `packages/dashboard` | PCB table, Gantt chart, metrics and the controls (policy, budget, pressure). Plain TypeScript and canvas. |
| `apps/demo` | The web page: the Sunny island scene and the wiring in `src/main.ts`. |
| `bench` | Benchmark harness and its results. |
| `tests` | Vitest unit and integration tests. |
| `docs/guide.md` | Start here. Maps every OS concept to the exact file and function, and explains how to run, test and deploy. |

## Deploying

The repo is set up for Vercel (`vercel.json`): install `npm ci`, build
`npm run build`, output `apps/demo/dist`. Steps are in [docs/guide.md](docs/guide.md#deploy).

## Credits

- The grass with its trail, the tree foliage and the wind are adapted from
  [folio-2025](https://github.com/brunosimon/folio-2025) by Bruno Simon (MIT).
  The adapted files keep his copyright notice. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
  No models, textures or other assets were copied; all shapes in the scene are our own.
- Built with [three.js](https://threejs.org) (MIT), Vite and Vitest.
