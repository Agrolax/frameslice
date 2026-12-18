# Frameslice guide: where everything is

This is the map of the codebase. For every OS idea in the course, it lists the
file and the function that implements it, and how to see it in the demo. The last
sections cover running, testing, benchmarking and deploying.

## 1. The big picture

```
 requestAnimationFrame (apps/demo/src/main.ts)
        │  once per display frame
        ▼
 Scheduler.tick()          packages/core/src/scheduler.ts
   1. settle finished batches  → measure, update cost estimates (EMA)
   2. admit NEW/BLOCKED jobs   → READY
   3. defer if 2 batches are still on the GPU
   4. pickBatch()              → policy.pick() until the budget is used
   5. topoSort the batch       → dependencies first
   6. adapter.runBatch(batch)  → GPU work, returns a Promise
        │
        ▼
 ThreeAdapter.runBatch()   packages/adapter-three/src/three-adapter.ts
   renders each picked job into its own render target, times it
        │
        ▼
 composite job (always runs) apps/demo/src/scene/composite.ts
   stacks every job's target on screen; stale ones fade to grey
```

The core never imports Three.js. It only knows the `Adapter` interface in
`packages/core/src/types.ts`, so the same scheduler runs on the real GPU
(`adapter-three`) and on the seeded fake (`adapter-fake`) used by tests and the
benchmark.

`ThreeAdapter` times each job with GPU timer queries when it can: WebGPU's
`timestamp-query` feature, or `EXT_disjoint_timer_query_webgl2` on WebGL 2. When
neither is there it falls back to the wall clock around the batch, waiting for the
GPU to finish with `queue.onSubmittedWorkDone()` on WebGPU or a fence (`fenceSync`)
on WebGL 2. The scheduler then splits that time across the jobs in proportion to
their cost estimates (`settle` in `scheduler.ts`).

Reading timer queries back is slow: the GPU has to finish and the results buffer
has to be mapped, which can take two or three display frames. The first version
waited for that before reporting the batch done, so with at most two batches in
flight the scheduler deferred whole frames and the scene stuttered. Now
`runBatch` reports the batch done when the GPU is idle (`gpuIdle()`), and
`collectTimestamps()` reads the timer results in the background. A batch is
settled with the newest complete per-job times; until the first ones arrive it
uses the wall clock.

## 2. OS concepts mapped to code

| OS concept | Where | What to look at |
| --- | --- | --- |
| Process | `packages/core/src/types.ts` | `JobSpec` is what you register; each one becomes a process |
| Process control block | `packages/core/src/types.ts` (`PCB`), `pcb.ts` (`createPCB`) | id, state, base and effective priority, estimated burst, wait, served, last run |
| Process states and transitions | `packages/core/src/pcb.ts` | `TRANSITIONS` table and `transition()`; an illegal move throws `IllegalTransitionError` |
| Admission (new → ready) | `scheduler.ts`, `admit()` | NEW jobs and BLOCKED jobs whose dependencies are met become READY |
| Dispatcher | `scheduler.ts`, `tick()` and `submit()` | moves the chosen jobs to SUBMITTED and hands them to the adapter |
| Cooperative scheduling, no preemption | `scheduler.ts`, `tick()` | decisions happen only between frames; a submitted batch always runs to the end |
| CPU burst → GPU burst | `scheduler.ts`, `settle()` | measured time per job (or the batch time split by estimates) |
| Burst prediction | `packages/core/src/estimator.ts` | `ema()`: exponential average, alpha 0.3, the textbook τ(n+1) = α·t(n) + (1-α)·τ(n) |
| Time quantum / frame budget | `scheduler.ts`, `pickBatch()` | jobs are picked until `frameBudgetMs` would be exceeded |
| FCFS | `policies/fcfs.ts` | oldest `readySince` first; `blocksOnMiss = true` so a job that doesn't fit stops the batch (convoy effect) |
| SJF | `policies/sjf.ts` | smallest estimated burst first; long jobs can starve |
| Round Robin | `policies/round-robin.ts` | each frame starts at the first job that missed its turn last frame |
| Priority | `policies/priority-aging.ts` with `k: 0` | highest priority first; low ones starve under pressure |
| Aging | `policies/priority-aging.ts` | effective = base + k × frames waited; `onFrameEnd()` updates it |
| Starvation | `PCB.waitFrames`, `maxWaitFrames` | shown as wait and max wait in the dashboard, and as grey frozen layers in the scene |
| Precedence / dependencies | `packages/core/src/eligibility.ts` | `depsSatisfied()`, `topoSort()` (Kahn's algorithm), `assertAcyclic()` |
| Blocked state | `scheduler.ts`, `tick()` | a READY job whose dependencies haven't produced output yet goes BLOCKED |
| System processes | `JobSpec.mandatory` | the composite always runs and is never scheduled |
| Limited concurrency | `SchedulerOptions.maxInFlight` (2) | a frame is deferred when two batches are still on the GPU |
| Context-switch overhead | `FrameRecord.overheadMs` | time the scheduler itself spent deciding |
| Performance metrics | `packages/core/src/metrics.ts` | miss %, deferred %, fairness index, max wait, mean overhead |
| Process termination | `scheduler.ts`, `terminate()` | moves a job to TERMINATED |
| Mutual exclusion (locks) | `JobSpec.locks`, `scheduler.ts` `acquireLocks()` | a job needs every lock in its list to run; it takes one per frame and keeps it while it waits (hold and wait); all are given back when its batch finishes; a free lock goes to the job that waited longest |
| Deadlock detection | `packages/core/src/locks.ts`, `findDeadlock()` | the wait-for graph: each waiting job points at the job holding its lock; a loop is a deadlock. Checked every frame, written to `FrameRecord.deadlock` |
| Deadlock recovery | `locks.ts` `pickVictim()`, `scheduler.ts` `preempt()`, `breakDeadlock()` | takes every lock back from the job that loses least (lowest priority, fewest locks held); it sits out one frame and starts over. `deadlockRecovery: 'wait'` only reports it |
| Deadlock prevention | `apps/demo/src/deadlock.ts` | the "same order" setting: one global lock order means no loop can form |

## 3. The demo scene: "hill road"

A jeep drives (by itself, or with the keys) along a winding dirt road through
hills that never end. Every piece of work that keeps that world going is a
scheduler job, so the scheduler is not only juggling render passes but also
the streaming that a real open-world game does. All files are in
`apps/demo/src/scene/`.

| Job | Kind | File | What one run does | When it is starved |
| --- | --- | --- | --- | --- |
| terrain | CPU, bursty | `chunks.ts`, `terrain.ts`, `water.ts` | builds the nearest 64 m ground chunk that is missing (heights, normals, colours, lake water, one upload) | ground and lakes ahead appear later, then not at all; the minimap shows gaps |
| props | CPU, bursty | `props.ts`, `foliage.ts`, `kit.ts` | scatters trees, bushes, rocks, flowers and the prop kit (basalt, fences, lamps, camps, windmills, standing stones, logs, hay, mushrooms) on up to two new chunks | new chunks are bare for a moment |
| grass | CPU, bursty | `grass.ts` | bakes the ground map (height and grass amount, 0.5 m cells) for the strip of ground that came into the grass field | no blades on the cells not baked yet, at the front edge |
| dust | CPU, bursty | `dust.ts`, `fireflies.ts` | moves the dust puffs behind the rear wheels, and the fireflies at night | puffs hang in the air, fireflies freeze |
| weather | CPU, bursty | `weather.ts`, `weatherfx.ts` | moves the weather clock, finds the ground under each raindrop or snowflake that changed cell (plus a rolling eighth of them), and starts and ages lightning strikes | rain and snow freeze in the air and no new strikes begin |
| sky | GPU | `sky.ts`, `daycycle.ts` | paints the sky panorama (gradient, sun or moon, stars, clouds) for the time of day | clouds stop drifting, the sky stops following the time of day |
| minimap | GPU | `index.ts` | renders the top-down map | the map greys out and lags |
| bloom | GPU | `bloom.ts` | quarter-size glow from the brightest pixels | the glow lags behind the camera |
| draw | GPU, mandatory | `composite.ts`, `index.ts` | renders the 3D scene and composes the frame | never skipped |

The four world CPU jobs are **bursty**: they only have work while the jeep moves into
new ground. The weather job is bursty too: it has work only while it rains,
snows or a strike is running. `JobSpec.hasWork` tells the scheduler that. A job with no work sits
in BLOCKED (`waitingFor: 'work'`, the same state an I/O wait would use), does not
age, and is not counted as starved. When the jeep crosses into a new chunk, all
four wake up at once, which is exactly when a good policy matters.

Other files: `plan.ts` (job names, colours, priorities and cost guesses, shared
with the simulated mode and the benchmark), `vehicle.ts` (the arcade driving
model and the autopilot, plain math), `jeep.ts` (the jeep model, from Md's own
jeep game, see `THIRD_PARTY_NOTICES.md`), `palette.ts`, and `quality.ts` (three
tiers: pixel ratio, MSAA, view distance, grass count, prop density, shadow map
size, fog distance). Controls are in `apps/demo/src/controls.ts`: arrows or WASD
to drive, Space to brake, P for autopilot, and on a phone hold the left or right
half of the scene (both halves brake).

The trees, bushes and flowers are Bruno Simon's from folio-2025 (MIT),
ported in `foliage.ts`: his trunk models and leaf texture (extracted into
`folio-data.ts` by `tools/folio2ts.mjs`), his 80-plane leaf balls, his wind,
and his shading (warm light, a purple "core shadow" from the normal, drop
shadows caught from the shadow map). Two things had to change for an endless
world with a chase camera. His camera never turns, so he points each leaf
ball at it once; ours turn to face the camera in the vertex shader. And his
props are placed by hand; ours live in fixed pools of instance slots that a
chunk borrows and gives back, so streaming never creates or frees GPU
buffers for them.

About one tree in five is a different kind: the tree from Misha Kiiatkin's
infinite-terrain (MIT), in `kiiatkin.ts`. It has white and black bark and
leaf cards cut out by his leaf picture, and its leaves wiggle along their
normal as in his shader. It is coloured through the same shading as Bruno's
trees, and each one gets its own leaf colours (green, orange or olive), height
and width, turn and size, picked from its position. It uses one more pool of
instance slots, filled by the same "props" job.

The grass is his too (`grass.ts`, from his `Grass.js`): one mesh of small
triangles, about 78,000 on high, that wraps around a centre a few metres
ahead of the jeep in the vertex shader, so the field moves with the jeep
without touching its vertex buffer. Each blade faces the camera, bends in his
wind, and is in shade at the base and lit at the tip. His ground is flat with
a painted map of where grass grows; ours is endless hills, so the "grass" job
bakes a 64 m map around the jeep (height and grass amount per 0.5 m cell) and
only re-bakes the strip that comes into range. The floor uses his colours
(olive grass, orange dirt) and his floor shading: dark under the blades,
fading to lit grass where the field ends, so the far hills match the blade
tips.

Everything a dropped chunk used is freed on the spot: its geometry, and also the
renderer's per-object state (`mesh.dispatchEvent({ type: 'dispose' })`). Without
that last line three.js keeps uniform buffers for every pass that ever drew the
mesh, and the GPU buffer count grew by about 100 a minute in the soak test.

One three.js detail cost an evening: a TSL `uniform()` lives in the object group
by default, and three only refreshes object-group uniforms when that object
changes. Static meshes (the ground chunks) kept an old fog camera position, so
the ground faded to fog colour after 20 seconds. Every uniform that changes per
frame now calls `.setGroup(renderGroup)`.

### Renderer order and what happens on a crash

1. **WebGPU** first, when `navigator.gpu` gives an adapter.
2. **WebGL 2** with the full scene (three's WebGPURenderer with `forceWebGL`),
   when WebGPU is missing, fails to start, or faults while running.
3. **Simulated GPU** (the fake adapter, no picture) only when neither starts.

Why this order: WebGPU gives real GPU timestamps per job, so the scheduler's cost
estimates are exact; WebGL 2 runs everywhere but times jobs on the CPU clock;
the simulation keeps the dashboard useful on any machine. A canvas keeps the
first kind of context it was given, so a fall back always swaps in a fresh canvas
(`freshCanvas()` in `main.ts`).

Only real failures stop the scene (`live.ts`): the device or context was lost,
the GPU reported 5 validation or out-of-memory errors, 3 batches in a row threw,
or 30 frames in a row failed. Warnings and a single bad frame are counted and
shown, not fatal. The scheduler's watchdog (`BatchTimeoutError`, 3 s by default)
stops a batch that never comes back, so a hung GPU cannot freeze the loop. In
worker mode the page also watches for silence from the worker while the tab is
visible. A fault on WebGPU restarts the scene on WebGL 2; a fault on WebGL 2 ends
on the simulation with the reason shown under the heading.

`apps/demo/src/main.ts` starts a scheduler on the fake adapter first
(`startSimulated()`), so the dashboard is never empty. Then it starts the live
scene and only swaps the dashboard over once one batch has come back from the GPU.
The live part is in `live.ts`, which touches no DOM, so it runs in either place:

- `?worker=0` (default): `tryMainThread()` calls `startScene()` on the page's canvas.
  The frame loop and the dashboard share the main thread.
- `?worker=1`: `tryWorker()` hands the canvas to `worker.ts` with
  `transferControlToOffscreen()`. The worker calls the same `startScene()` and posts
  a snapshot of the scheduler about 10 times a second (`protocol.ts`). On the page,
  `SchedulerMirror` (`mirror.ts`) holds the latest snapshot and looks like a
  `Scheduler` to the dashboard; policy, budget and pressure changes go back to the
  worker as messages.

`startScene()` asks for a WebGPU adapter first and passes `forceWebGL: true` to
`createDemo()` when there is none, so the same scene runs on three's WebGL 2
backend. Each start-up step has a timeout, and GPU errors are caught, so a browser
that hangs or fails stays on the simulation and shows the error text under the
heading. `live.ts` also has `autoQuality()` (drops a tier under 50 fps) and
`runBench()` (the `?bench` table).

What to expect when the budget is tight (see `bench/results/summary.md` for numbers):

- **SJF** never runs terrain, the most expensive bursty job, even with a 16 ms
  budget; at tighter budgets minimap, sky and bloom freeze too.
- **Priority** (no aging) keeps terrain and props flowing, and starves sky,
  minimap and bloom (the lowest priorities) from a 12 ms budget down.
- **Priority + aging** runs everything eventually: starved passes build up
  priority and catch up, with waits of about 20 to 30 frames.
- **Round Robin** is the fairest. Every job stutters a little, and none freezes for long.
- **FCFS** also starves no one, because a job that ran goes to the back; its cost
  is the convoy effect, which shows as more missed frames at 8 ms than SJF.

The benchmark gives every job work in every frame, which is harder than the live
scene, where the four CPU jobs only have work while new ground streams in.

### Day and night, fireflies, lakes

`daycycle.ts` moves the time of day (a full day is 4 minutes) and blends four
presets from Bruno Simon's folio-2025 into uniforms that every material reads:
light colour, shadow colour, fog, sky colours, sun direction and a 0..1 "night"
value. Fireflies (`fireflies.ts`) fade in with "night". Lakes are part of the
terrain (`terrain.ts`): a few cells of the world get a round basin and a water
level just under its lowest rim, and in the cells the road runs through the lake
moves next to the road, on its lower side. The road is applied last, so a lake
never bends it. The terrain job builds each chunk's water mesh with its ground,
so a starved terrain job also means no new lakes. The header has a "Time of day"
switch, and `?time=night` starts at night.

### Weather

`weather.ts` ports Bruno Simon's `Weather.js` model: temperature, humidity,
electric field, clouds and wind, and his formulas that turn them into rain,
snow and lightning. Where his values drift on slow noise, ours follow a script
of 300 seconds (`WEATHER_LENGTH`): clear, cloudy, rain, storm, cloudy, snow and
clear again. It has its own clock, apart from the 240-second day, so a viewer
sees a whole day and every weather within 10 minutes. The header's Weather row
holds one weather (clear, rain, storm, snow) or goes back to Auto; a change
eases over 5 seconds. `?weather=storm` starts in a storm.

`weatherfx.ts` draws it. `RainLines` ports his `RainLines.js`: 4096 thin lines
in a square that wraps around the jeep, with his length, speed, wind incline
and "visible ratio" (rain squared). Snow is the same lines, short, wide and
white. On his flat island the drops stop at y = 0; on our hills the weather job
looks up the ground under each drop on the CPU and writes it to the instance
buffer, only for drops that moved to a new cell plus a rolling eighth, so a
starved weather job leaves the rain hanging. `Lightnings` ports his
`Lightnings.js` (purple sparks rising, then the jagged arc from his
`LineGeometry.js`, then an explosion of sparks) with a pool of three strikes
placed ahead of the jeep. Clouds grey and dim the light (`daycycle.ts`), a
strike flashes it, wind shakes the trees harder, and the road darkens while it
is wet. No sound, and no snow on the ground.

### Props and Md's boards

Besides Bruno's trees, bushes and white flowers, the "props" job places a kit of
our own (`kit.ts`): basalt column clusters, rail fences and lamp posts along the
road, logs and stumps at the forest edge, hay bales, an empty campsite with
glowing embers, standing stones, a windmill whose sails turn with the wind, mushrooms,
flower patches in random colours (some glow at night), and small "fun spots":
a bench, a brick pile, crates, a bowling set, cones, an outhouse, a lantern
string and a roadside stand. No animals and no people. Each kind is one instanced
mesh with its colours in the vertices, drawn through the same port of Bruno's
MeshDefaultMaterial, so it gets his light and coloured shadows. `planKit()` is a
pure function of the chunk, so a chunk that is dropped and built again gets the
same props, and every slot goes back to its pool when the chunk is dropped.

Three painted boards (`boards.ts`) stand beside the road in turn, every 230 m:
mosabbir.tech, YouTube and Instagram. Only three meshes exist; each frame moves
each board to its nearest spot. While the jeep passes one, a link to it shows at
the bottom right of the scene. The pictures are one PNG read by `png.ts` without
a canvas, so they load the same in the worker and in the headless run. `?at=300`
starts the jeep at the second board.

### Making one job heavy on purpose

`HEAVY_JOBS` in `plan.ts` lists the jobs the dashboard can make N times heavier,
and `Demo.setLoad(job, n)` does it. Nothing is faked with a timer: terrain builds
each new chunk again N-1 times and throws the copies away (`ChunkField.extraBuilds`),
grass measures its cells N times (`Grass.extraPasses`), dust moves in N
smaller steps, and sky, minimap and glow repeat their real pass N times. So the
job really costs N times more, its measured cost goes up, and the policy has to
deal with it: Priority keeps running it and frames get slow; SJF never picks it
first, it no longer fits, and the scene shows the starvation (for terrain: the
world stops growing ahead).

## 4. The dashboard

The default panel is a React app in `apps/demo/src/dash/` (React 19, Tailwind
v4, Radix, with shadcn/ui components copied into `apps/demo/src/components/ui`).
It takes the same `SchedulerView` and `MountOptions` and returns the same
`DashboardHandle` as the vanilla panel below, which stays available with
`?classic`. Tabs: Control, Monitor (a task-manager table of every job),
Timeline (the Gantt, one job's whole trace, the frame inspector), Graph (a
resource-allocation graph of the newest frame), Deadlock, Ask (the AI helper)
and About. `dash/model.ts` holds the pure data shaping, unit-tested in
`tests/unit/dash-model.test.ts`.

The deadlock demo (`apps/demo/src/deadlock.ts`) gives the minimap and glow jobs
two shared locks. The locks are enforced by the scheduler for real and the two
jobs really stop when stuck; that these two jobs need them is a setup for the
demo (the renderer does not make them share a texture).

The vanilla panel:

`packages/dashboard/src/`:

- `mount.ts`: builds the panel and its controls. Switching policy calls `sched.resetStats()`, so the metrics describe only the new policy. It takes a `SchedulerView` (the few `Scheduler` members it reads), which is how the worker version can feed it a mirror. The Gantt chart redraws at most about 15 times a second and the table 5 times, so the panel costs little main-thread time; `workMsPerSecond()` reports how much.
- `model.ts`: pure functions that shape data for display (`buildGanttModel`, `buildPcbRows`, `buildMetricTiles`), unit-tested.
- `explain.ts`: turns the scheduler's per-frame decisions into words: `explainDecision` (why one job ran, waited or was skipped), `inspectFrame` (one moment: every job, its outcome, the budget used) and `summarizeNow` (the "What is happening" sentences: starved jobs and what that looks like in the scene, frames over budget, the GPU behind).
- `gantt.ts`: draws the timeline on a canvas: one labelled lane per job, a seconds axis, a frame-time strip, hover and selection.

Every frame the scheduler writes a `Decision` for every job into its
`FrameRecord` (`packages/core/src/scheduler.ts`): `ran`, `too-big` (its cost
estimate was more than the budget left), `behind-miss` (FCFS stopped at an
earlier job that did not fit), `not-picked`, `no-work`, `waiting-deps`,
`in-flight` (its last batch is still on the GPU) or `deferred` (two batches were
still on the GPU, so nothing was sent). That is what the timeline colours and
the inspector read; nothing on the panel is guessed after the fact.

Pause stops the scheduler itself (on the main thread and in the worker), so the
scene and the timeline stand still together. "Step one frame" runs exactly one
scheduler tick and moves the world by 1/60 s. Click a column, or use the arrow
keys, to inspect that frame. "Calm view" redraws the timeline about 3 times a
second instead of every frame; the zoom buttons show 30 to 480 frames.
- `styles.ts`: the panel's CSS.

`mount()` also returns `control`, the same controls as functions (policy,
pause, step, budget, pressure, heavy job, select a frame), and `slot`, a place
for extra cards. The AI helper uses both.

### The AI helper ("Ask the helper")

An AI model that can read and drive the scheduler on the page, and explain it.

- `api/agent.ts` (Vercel serverless function at `/api/agent`) and `api/_agent/`:
  the system prompt (`prompt.ts`), the list of functions the model may call
  (`tools.ts`), adapters for Gemini and Grok with plain `fetch` (`providers.ts`),
  and the route itself (`handler.ts`). The API keys are read here from
  environment variables and never reach the browser. `GET /api/agent` only says
  which services have a key.
- `apps/demo/src/agent/`: the browser side. `session.ts` runs the loop (ask,
  run the functions the model asks for, send the results back, at most 8 rounds
  per question); `tools.ts` implements each function against the live
  dashboard and scheduler; `panel.ts` is the chat card.
- Functions: `get_state`, `list_jobs`, `inspect_frame`, `recent_frames`,
  `set_paused`, `step_frames`, `set_policy`, `set_budget`, `set_pressure`,
  `make_job_heavy`, `reset_heavy`, `set_time_of_day`, `compare_policies` (runs
  each policy live for a few seconds, measures it, then puts the old policy back).
- Limits: questions up to 2000 characters, answers capped at 1200 tokens, 30
  calls a minute and 300 a day per address, 3000 a day in all (per server
  instance, so a speed bump rather than a wall), requests only from the site itself.
- Settings (Vercel, Production): `GEMINI_API_KEY`, optional `GEMINI_MODEL`
  (default `gemini-3.5-flash-lite`, the cheap fast one: the helper only reads
  numbers and calls functions, so a big model buys little); `XAI_API_KEY` and optional `XAI_MODEL` (default
  `grok-4.7`) for Grok. A new key takes effect on the next deploy. With no key,
  the card says so and stays off.
- Busy models: when the service says the model is overloaded or over quota (or
  gives no answer within 25 seconds), the
  route tries it once more, then `GEMINI_FALLBACK_MODELS` in order (default
  `gemini-3.8-flash,gemini-3.6-flash`; `none` turns this off).
  `XAI_FALLBACK_MODELS` does the same for Grok (default none).
- Model picker: the card shows one button per model in that list (main model
  first, plus Grok's when `XAI_API_KEY` is set). The page sends its pick; the
  route only accepts a name from its own list and otherwise uses the main
  model, so the page cannot ask for anything else. Under each answer a line says
  which model wrote it and whether a backup stepped in. Each turn in the chat
  is tagged with its model: Gemini's thought signatures only go back to the
  model that made them, and calls from another model get Gemini's documented
  placeholder signature, so switching models mid-chat keeps the conversation.
- Accuracy: the functions spell out, per job, how many frames it ran, had
  nothing to do, or had work and did not run (`jobsOver` in `tools.ts`), and the
  prompt tells the model to quote those counts and not generalize from one frame.
- Adding another company: write a `call...` function in `providers.ts` that maps
  `AgentMessage[]` to its format and its answer back to an `AgentTurn`.

## 5. Run, test, benchmark

```bash
npm ci               # install
npm test             # Vitest: unit tests in tests/unit, scheduler behaviour in tests/integration
npm run typecheck    # tsc, strict
npm run bench        # writes bench/results/sweep.csv and summary.md
npm run bench -- --frames 1200 --seeds 10
npm run dev          # http://localhost:5173  (?sim, ?webgl, ?worker=1, ?quality=low, ?mode=baseline, ?bench, ?time=night)
npm run build        # apps/demo/dist
npm run preview      # serve the built site
```

Tests that matter for the report are in `tests/integration/scheduler.test.ts`. They
check that SJF starves the long job, that aging fixes priority starvation, that Round
Robin keeps every wait at 3 frames or less, that FCFS shows the convoy effect,
dependency order, determinism and deferral.

In the browser console, `frameslice.sched` is the live scheduler, for example
`frameslice.sched.metrics()` or `frameslice.sched.getJobs()` (with `?worker=1` it is
`frameslice.mirror`, the page's copy).

To compare the main thread and the worker on one machine, open `?bench` and
`?worker=1&bench` one after the other and compare the two tables. The "Scene thread"
column is the frame loop's own time per frame; the header shows main-thread time as
well.

## 6. Deploy

Vercel reads `vercel.json` at the repo root:

- Install: `npm ci`
- Build: `npm run build`
- Output: `apps/demo/dist`

The Vercel project `frameslice` is linked to this repo, so every push to `main`
deploys to https://frameslice.vercel.app. For a fresh setup, import the GitHub repo
in Vercel (no settings to change), or run `npx vercel` and then `npx vercel --prod`
from the repo root. The page itself is static; the only server code is the AI
helper's route in `api/`, which needs `GEMINI_API_KEY` (or `XAI_API_KEY`) set
in the project's environment variables to answer.

Browsers without WebGPU get the full scene on WebGL 2. Only a browser where neither
works sees a short note in place of the scene, and the dashboard keeps running on a
simulated GPU (`startSimulated()` in `main.ts`).

## 7. Adding things

- **A new policy:** implement `Policy` from `types.ts` (`pick`, `blocksOnMiss`, optional
  `onFrameEnd`), export it from `policies/index.ts`, add it to `defaultPolicies()` in
  `packages/dashboard/src/model.ts` and to `POLICIES` in `bench/run-node.ts`.
- **A new scene job:** add it to `plan.ts`, build its layer next to the others, and add
  it to the job list in `scene/index.ts`.
- Planned extras after the baseline: MLFQ, a render-target memory pool, deadlock detection.
