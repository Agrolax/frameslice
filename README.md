# Frameslice

[![npm](https://img.shields.io/npm/v/@frameslice/kit?label=%40frameslice%2Fkit&color=cb3837&logo=npm)](https://www.npmjs.com/package/@frameslice/kit)

An operating-system scheduler for the GPU work of a browser game. Every frame, Frameslice decides which render jobs run now and which wait, the way a CPU scheduler picks processes. CSE 323 Operating Systems, North South University.

**[Demo video](#demo-video)** · **[Report](#report)** · **[Challenges](#challenges-star)** · **[Results](#results)** · **[Skills](#highlights-and-skills)** · **[Use it](#use-it-in-your-own-game)** · **[Run it](#run-it-locally)** · **[Live demo](https://frameslice.vercel.app)** · **[Docs](https://frameslice.vercel.app/docs)** · **[npm](https://www.npmjs.com/package/@frameslice/kit)** · **[PDF report](docs/Frameslice_report.pdf)**

## Demo video

[![Watch the Frameslice demo video](docs/demo-video-thumb.jpg)](https://youtu.be/SJGP5m--F7Q)

[Watch the demo video on YouTube](https://youtu.be/SJGP5m--F7Q): the npm package, a tour of the dashboard and Beacon Island, why WebGPU needs a scheduler, the bench on a Windows PC, and the results. It also plays on the [site's Report page](https://frameslice.vercel.app/docs/report), and a copy is on [Google Drive](https://drive.google.com/file/d/18h2s2J7ImfRm_yFmV5vaFfBDTkBusmjV/view).

## Report

The full course report, with the challenges in STAR form. It is also on the site at [frameslice.vercel.app/docs/report](https://frameslice.vercel.app/docs/report) and as a [PDF](docs/Frameslice_report.pdf).

### Introduction

A game has about 16.7 ms to draw each frame at 60 Hz. When the GPU has more work than fits, the frame arrives late and the picture stutters. Frameslice handles this the way an operating system handles a busy CPU. Each piece of render work is a job with a process control block (PCB), and every frame a scheduler picks which jobs run inside a time budget, using FCFS, SJF, Round Robin or Priority with aging. A job that waits keeps its last result, so part of the world updates a little later instead of the whole frame arriving late.

The test scene is a jeep driving through endless hills, drawn with Three.js on WebGPU, with WebGL2 as a fallback. A dashboard beside the scene shows the scheduler live: each job’s state, a Gantt timeline, the dependency graph and the deadlock tables. A built-in benchmark compares the scheduler with a plain render loop on the same device.

The dashboard also has an Ask tab, next to Learn, where you can chat with Gemini about the running scheduler and choose the model. The jeep has stunts (rolls, air control and an airtime score) and sound made in code, which runs as one more scheduler job and is now turned off during bench runs.

Game engines already spread frame work over time: Unreal with its task graph and Render Dependency Graph, Unity with its job system and time-sliced uploads, Naughty Dog with fibers. Frameslice is smaller and single-threaded, and its aim is to make the choice of which work waits visible, using the scheduling ideas from the course. It does not schedule the GPU itself: in WebGPU a page gets one queue, with no priorities and no preemption, so all scheduling happens before work is submitted.

### Highlights and skills

Each of these is in the repository or on the live site, where you can open and check it.

- **A package other games can use.** The scheduler is published on npm as `@frameslice/kit`, and a second game, Beacon Island, runs on that package alone.
- **A governor that picks the policy.** It watches load and starvation and switches between FCFS, Round Robin, SJF and aging by itself, and it backs off SJF when SJF makes frames worse.
- **Deadlock with real resources.** The jobs take real locks, and the dashboard shows detection with recovery, and Banker's algorithm avoidance, while the scene runs.
- **Benchmarks on real devices.** A built-in bench compares the scheduler with a plain render loop on an iPhone, a desktop PC and a Windows PC, and the Results section keeps the runs where it lost.
- **One shader source for two GPU APIs.** The scene runs on WebGPU and falls back to WebGL2 when WebGPU is missing or too slow.
- **An AI helper that acts.** The Ask tab chats with Gemini about the running scheduler and can change it through 13 tools, such as `set_policy` and `compare_policies`.
- **A dashboard built to teach.** A jobs table, Gantt timeline, dependency graph, Banker's tables and a frame strip with pause and single-step, in React 19 and shadcn/ui.
- **Tests.** Over 200 Vitest tests, from the textbook Banker's example to deadlock recovery, plus headless soak tests that check for memory leaks.

#### The npm package and Beacon Island

The scheduler is published on npm as a small package, `@frameslice/kit`, which a second game, Beacon Island at `/demo-game`, uses. The package includes the governor as an optional “Auto policy” toggle, so the island can reuse the automatic policy choice as well as the scheduler. On the iPhone the island held 60 fps with and without the scheduler at x1, x4 and x8 load, with about 2 ms of scheduled work a frame, so the package added no visible cost. That load was too light for the phone to show a gain, so this run shows the package is cheap, not that it helps. After that run I fixed the island’s bench: extra load now adds real off-screen draws, fps comes from the average frame time, each row settles before it is measured, the export records the device, and weak GPUs fall back to WebGL2 or low quality. On the fixed bench, on a Windows PC with WebGPU, the island gained at every load (x8: 30.0 to 43.1 fps, 1,581 to 841 missed frames a minute), though its slowest frames got worse.

#### Skills this project shows

- **Operating systems:** process control blocks, process states, four scheduling policies, aging, burst prediction by exponential averaging, deadlock detection and the Banker's algorithm, applied to a live frame loop.
- **Graphics:** Three.js on WebGPU with TSL shaders, streamed terrain, instanced grass and GPU timing.
- **TypeScript and React:** a monorepo with core, adapters, dashboard, kit and demo packages, and a React 19 dashboard.
- **Performance measurement:** frame-time percentiles, missed-frame counts, and finding my own measuring mistakes (challenges 6 to 8).
- **Packaging and shipping:** an npm release, Vercel deploys on every push, and a serverless function for the AI helper.

### Design in brief

| OS idea | In Frameslice |
| --- | --- |
| Process and PCB | Each render job has a PCB with its state, priority, cost estimate and wait time |
| Process states | NEW, READY, BLOCKED (on a dependency, on a lock, or with no work), SUBMITTED, COMPLETED, TERMINATED |
| CPU time slice | The GPU time budget of one frame (16 ms at 60 Hz) |
| CPU scheduling | FCFS, SJF, Round Robin and Priority with aging, chosen by hand or by a governor |
| Burst prediction | Exponential average of each job’s measured GPU time |
| Starvation and aging | Effective priority rises with every frame a job waits |
| Deadlock | Real resource locks, with detection and recovery, or Banker’s algorithm avoidance |
| Memory management | Fixed-size pools with free lists, at most 2 frames in flight, leak checks in soak tests |
| Cooperative multitasking | Jobs are never interrupted; the scheduler decides between frames |

Each display frame runs these steps:

1. The scene gives jobs new work, for example when new ground comes into range.
2. The scheduler updates every job’s state and charges the draw job to the budget first, because draw must always run.
3. The current policy orders the READY jobs, and a topological sort keeps dependencies in order.
4. Jobs are added until the budget is full. A job larger than the whole budget runs alone after waiting 30 frames.
5. The batch is submitted to the GPU, with at most 2 batches in flight.
6. Measured GPU time updates each job’s cost estimate.

The scene has 14 jobs. Eight are CPU work that ends in a GPU upload: terrain chunks, props, grass, dust, weather, landmarks, skid marks and snow. Five are GPU passes: wheel tracks, sky panorama, minimap, bloom and photo. The draw job renders the frame. All 14 do real work in the scene. Two controls add synthetic load for testing: the pressure slider draws each layer several times, and the load slider adds up to 64 full-screen passes inside draw. A `?sim` mode runs on a simulated GPU.

A policy governor can choose the policy from the measured load: FCFS at light load, Round Robin at medium load or when turns become uneven, and Priority with aging at heavy load or when a job starves.

### Challenges (STAR)

Each challenge follows the STAR format: the Situation (the problem), the Task (what I was doing before), the Action I took and the Result. Numbers come from my iPhone benchmark on 18 December 2026 (Safari on iOS, WebGPU, 16 ms budget) unless another date is given.

#### 1. Frames stutter when all work runs every frame

**Situation:** With extra GPU load, a loop that runs every job every frame cannot hold 60 fps. On the iPhone at low quality and pressure x12, it ran at 27.7 fps and missed 1,944 frames a minute.

**Task:** The scene first used that plain loop, which is now the baseline in the benchmark: every job rendered in every frame.

**Action:** I split the frame into 14 jobs, each with a PCB, and wrote a scheduler that fills a 16 ms budget each frame. Draw is charged first. The other jobs are ordered by the current policy and added until the budget is full; the rest stay READY and keep their last result.

**Result:** On the same phone at the same load, the scheduler ran at 56.7 fps with 198 missed frames a minute, and p95 frame time fell from 42 ms to 27 ms. At x8 the gain held at every quality, for example 35.7 to 58.0 fps at high. Across the heavy-load rows, missed frames fell by 74 to 92%.

#### 2. Job costs are not known in advance

**Situation:** To fit work into a budget, the scheduler has to know how long each job takes, and that depends on the device, the quality setting and what is on screen.

**Task:** I started with a fixed cost hint for each job, such as 3 ms for terrain and 2 ms for the minimap.

**Action:** Each job now learns its cost from measurement, the same way SJF predicts the next CPU burst: τ(n+1) = 0.3·t(n) + 0.7·τ(n), where t is the measured GPU time. When the browser gives GPU timestamps for each pass, each job is timed directly. Otherwise the batch time is split in proportion to the estimates.

**Result:** The hints only matter at the start: after 10 runs a hint counts for less than 3% of the estimate. The benchmark export lists each job’s measured GPU time, so the cost table comes from the device and not from guesses.

#### 3. Low-priority jobs starved

**Situation:** Under heavy load with fixed priorities, the minimap and bloom (priority 1) could wait forever, because terrain (7) and props (5) always came first.

**Task:** The priority policy ordered jobs by their base priority only.

**Action:** I added aging: effective priority = base + 0.2 × frames waited, with no cap, so the minimap overtakes terrain after 30 frames of waiting. Round Robin starts each frame at the job that missed out in the last one. A job too large for the budget runs alone after 30 frames. The governor switches to Priority with aging as soon as any job has waited 45 frames.

**Result:** The longest minimap wait in the run was 551 ms, at low quality and x12, and at light load it waited 20 to 38 ms.

#### 4. The scheduler slowed down light load

**Situation:** In my first full iPhone benchmark on 17 December, the scheduler made moderate load worse. At pressure x3 to x5, p95 frame time was 33 ms with the scheduler and 17 ms without it.

**Task:** The budget was a fixed 16 ms, filled using the cost estimates.

**Action:** I found that Apple’s tile-based GPU reports time spent waiting as GPU time, so the estimates read high. The budget looked full while the GPU still had room, and jobs sat out frames for no reason. I added a headroom gate that works like a TCP congestion window: after 12 frames on time with jobs left out, the budget grows by 1.25x, up to 6x, and when a frame gap is longer than 1.5x the target, it shrinks to 0.7x.

**Result:** In the 18 December run, x3 matched the baseline at every quality (59.9 fps, no missed frames) and x1 was within 0.5 fps. x5 is still a weak spot: at high quality its p95 rose from 22 ms to 33 ms.

#### 5. Shortest Job First made heavy load worse

**Situation:** The governor first chose SJF at heavy load. On the iPhone this raised p95 frame time from 38 ms to 100 ms.

**Task:** The rule followed the textbook: SJF gives the shortest average wait, so it looked like the best choice when the GPU was overloaded.

**Action:** SJF here is non-preemptive and has no aging, so the large jobs kept being pushed back until they starved, and then they ran together in the same frames. I changed the governor so Priority with aging stays in charge at heavy load. SJF is now only tried, and if p95 becomes more than 15% and 2 ms worse, the governor switches back and leaves SJF alone for 30 s.

**Result:** In the next run the governor did not switch to SJF and heavy load stayed on Priority with aging. Automatic mode matched the hand-picked policy on frame rate (40.4 against 40.6 fps at x8). One automatic reading showed a p95 of 100 ms that I could not explain, and it is reported as measured.

#### 6. The first benchmark overstated the gains

**Situation:** An early benchmark reported gains for the scheduler that turned out to be wrong.

**Task:** The frame meter counted every screen refresh as a frame, including refreshes that showed the same picture again.

**Action:** The meter now counts only new pictures, and I threw away every number measured before the fix. I also made the benchmark stricter. Each mode settles for 1.2 s and is measured for 3 s, weather, time of day and season are held still, the page reopens for each quality, and the export records each job’s GPU time and any switch to WebGL2.

**Result:** Every number in this report comes from the fixed meter, and anyone can repeat the test from the Bench tab on the live site.

#### 7. Safari held back every other frame

**Situation:** On the iPhone, every other frame was deferred, even though the page reported 60 fps.

**Task:** Each batch kept one of the two in-flight slots until the browser reported that its GPU work was done.

**Action:** Safari sends that report only after the next screen refresh, even for 1 ms of work, so both slots were always full. When GPU timestamps are available, a batch now frees its slot as soon as it is submitted, and the scheduler holds work back while the GPU is still busy.

**Result:** In the 18 December run, the light-load rows on the same phone ran at 59.9 fps with no missed frames.

#### 8. GPU time on Apple chips read too high

**Situation:** The measured GPU time per frame on the iPhone was far higher than it could be.

**Task:** Frame GPU time was the sum of the times of the render passes.

**Action:** Apple GPUs run render passes at overlapping times, so the sum counted the same time more than once. Frame GPU time is now the union of the passes’ time spans, and each job’s share is scaled to that union.

**Result:** Overlapping passes are counted once, and the job estimates match the real frame. Unit tests cover overlapping passes, timers that are too coarse, and work left over from the previous frame.

#### 9. WebGPU ran at 1 fps on my Linux PC

**Situation:** On my PC (Intel UHD 630, Brave on Linux with Wayland), WebGPU ran at about 1 fps while WebGL2 ran at 60 fps.

**Task:** The page always used WebGPU when the browser offered it.

**Action:** Brave drew WebGPU with Vulkan but put the page on screen with OpenGL, copying each frame between them with a full wait. I cannot change the browser, so I added a probe: if WebGPU is very slow, the page restarts on WebGL2 and runs the same TSL shaders. The first version also switched a healthy iPhone while its shaders were still compiling, so the probe now waits 3 s and switches only if the median of 12 frame gaps is over 300 ms. `?renderer=webgl` and `?renderer=webgpu` force a backend.

**Result:** The PC runs the scene on WebGL2 at 73 to 75 fps at low quality with no extra load. At x5 GPU load the scheduler held 67.5 fps at 2560×1440 and 58.4 fps at 1920×1080 with no missed frames, against about 40 fps without it. The iPhone runs on 18 December stayed on WebGPU, and on 19 December a friend’s Windows PC ran it on WebGPU with GPU timer queries.

#### 10. Showing deadlock with real resources

**Situation:** The course covers deadlock, but render jobs do not block each other on their own, so a deadlock would never appear by itself.

**Task:** The scheduler ordered jobs through dependencies, which decide order but never make a job wait for a resource another job holds.

**Action:** I added real resource locks to the scheduler: two staging buffers, one render target and one depth copy. The minimap, bloom and wheel-track jobs request them, and bloom can request its pair in the opposite order. Which job takes which lock is set up for the demo; it does not come from the rendering code. Each frame the scheduler builds a wait-for graph and looks for a cycle. To recover, it preempts the cheapest job in the cycle, which gives up all its locks and sits out one frame. A second mode avoids deadlock with the Banker’s algorithm: Max is each job’s declared locks, Allocation is what it holds, and a request is granted only if the system stays in a safe state. The Deadlock tab shows the tables, the safe order and the requests held back.

**Result:** Integration tests reproduce the deadlock, check that recovery breaks it, and check that with Banker’s on, unsafe requests wait and every job keeps running. A unit test runs the textbook example and finds the safe sequence P1, P3, P4, P0, P2.

#### 11. Long runs leaked memory or froze

**Situation:** Two problems showed up only in long runs: GPU memory grew while driving, and one lost GPU callback could freeze the whole loop.

**Task:** Dropped terrain chunks were removed from the scene and nothing more, and a batch held its in-flight slot until the GPU answered.

**Action:** A headless soak test drove the jeep for minutes at a time. It showed that dropped chunks kept per-object state in the renderer, so chunks now send a dispose event when dropped. A 3 s watchdog now abandons a batch that never finishes and returns its jobs to READY. Trees, rocks and leaves come from fixed-size pools with a free list, where an item that does not fit is counted and skipped; the pools were made larger after they overflowed in dense areas.

**Result:** In an 11-minute soak test the JavaScript heap stayed between 29 and 31 MB and GPU buffers between 500 and 541, with no errors. A 120 s check showed no pool overflow.

### Results

#### iPhone, WebGPU

Safari on iOS, 390×844 at 3x, 16 ms budget, 60 Hz target, run on 18 December 2026. Each mode settles for 1.2 s and is measured for 3 s. Baseline runs every job every frame; Scheduled is Frameslice. Pressure xN draws each layer of the scene about N times. Each cell shows baseline / scheduled.

| Quality | Pressure | fps | Missed frames per min | p95 frame time (ms) |
| --- | --- | --- | --- | --- |
| Low | x1 | 59.9 / 59.4 | 0 / 29.7 | 17 / 18 |
| Low | x3 | 59.9 / 59.9 | 0 / 0 | 17 / 17 |
| Low | x5 | 59.9 / 59.9 | 0 / 0 | 17 / 17 |
| Low | x8 | 46.9 / 56.5 | 774 / 198 | 27 / 26 |
| Low | x12 | 27.7 / 56.7 | 1,944 / 198 | 42 / 27 |
| Medium | x1 | 59.4 / 59.4 | 29.7 / 29.8 | 18 / 17 |
| Medium | x3 | 59.9 / 59.9 | 0 / 0 | 17 / 18 |
| Medium | x5 | 56.2 / 54.4 | 225 / 327 | 21 / 24 |
| Medium | x8 | 35.3 / 57.3 | 1,491 / 171 | 33 / 31 |
| High | x1 | 59.9 / 59.9 | 0 / 0 | 19 / 17 |
| High | x3 | 59.9 / 59.9 | 0 / 0 | 18 / 17 |
| High | x5 | 54.3 / 56.9 | 353 / 225 | 22 / 33 |
| High | x8 | 35.7 / 58.0 | 1,462 / 116 | 33 / 26 |

- **Light load (x1, x3):** the scheduler matches the baseline within 0.5 fps.
- **Heavy load (x8, x12):** 28 to 47 fps becomes 56.5 to 58 fps, and missed frames fall by 74 to 92%.
- **x5:** results are mixed. High quality gained fps but its p95 rose from 22 ms to 33 ms.
- **The cost:** under heavy load some jobs update later. The minimap waited up to 551 ms at low quality and x12.

In this run, medium and high rendered the same number of pixels (131,040 against 73,584 at low), so those two rows differ less than their names suggest.

#### Governor run, high quality

Each cell shows fps / p95 frame time in ms / missed frames per minute.

| Load | Policy picked by hand | Governor | Governor with resolution scaling |
| --- | --- | --- | --- |
| Light | 48.4 / 34 / 680 | 49.4 / 34 / 660 | 53.4 / 34 / 376 |
| Heavy (x8) | 40.6 / 36 / 1,165 | 40.4 / 100 / 1,198 | 41.9 / 34 / 1,057 |

The governor never switched to SJF. At light load, lowering the resolution to 0.67 nearly halved the missed frames. Round Robin was not picked in this run, so a medium-load step (x4) has since been added to the governor run.

#### Desktop PC, WebGL2

I ran the Full bench twice on my PC on 18 December, once at 2560×1440 and once at 1920×1080. The PC has Intel UHD 630 integrated graphics and an i5-8400, and runs Brave on Linux using WebGL2 (`?renderer=webgl`) on a screen at about 75 Hz. The page loop runs at the screen’s 75 fps, so the fps column counts frames actually drawn. These rows are at low quality.

| Screen, GPU load | fps, baseline → scheduled | Misses per min | GPU ms per frame |
| --- | --- | --- | --- |
| 1440p, x1 | 73.1 → 73.7 | 0 → 0 | 10.4 → 10.8 |
| 1440p, x3 | 55.6 → 66.2 | 251 → 0 | 17.0 → 14.2 |
| 1440p, x5 | 40.0 → 67.5 | 1,225 → 0 | 24.5 → 10.8 |
| 1080p, x1 | 75.0 → 73.7 | 0 → 0 | 10.1 → 10.5 |
| 1080p, x3 | 53.7 → 65.1 | 399 → 0 | 17.2 → 11.4 |
| 1080p, x5 | 39.3 → 58.4 | 1,245 → 0 | 24.7 → 12.8 |

- With no extra load, the scheduler drew within 1.5 fps of the baseline on both screens.
- At x3 and x5 the scheduler removed every missed frame on both screens by holding back optional jobs. It left out 26% and 48% of optional job runs at 1440p, and 34% and 52% at 1080p.
- Holding work back has a cost. The minimap waited about 0.43 s at 1440p x3 and x5, and 0.14 s and 0.45 s at 1080p x3 and x5, against 0.04 s at 1440p x1. At 1080p x3 the slowest 1% of frames got slower (p99 26.8 → 40 ms) while p95 stayed at 26.7 ms. At x5, p95 improved from 39.9 to 26.8 ms.
- At 1080p x5 the draw job alone took 13.2 ms of the 16 ms budget. That leaves little room for the optional jobs, such as grass (11.1 ms), sky (9.0 ms) and the minimap (8.7 ms).
- Medium and high quality were too heavy for this GPU at both screen sizes, even at x1. At 1080p, medium drew 32.0 fps without the scheduler and 30.4 fps with it, and missed slightly more frames with it (1,566 → 1,719 per minute), so the scheduler made medium a little worse. High drew about 21 fps either way. The main draw alone is over budget there. The scheduler can only defer optional jobs, so it cannot fix that. GPU time was not recorded at medium and high, and the bench skipped the heavier steps once the baseline fell under 40 fps.
- A governor run at high quality and 1440p stayed GPU-bound at 11 to 24 fps and used only Priority + aging. Automatic resolution scaling (about 0.7) gave a small gain, from 20.4 to 23.8 fps at light load, which I don’t count as a real improvement.

A second governor run used low quality at 1920×1080. Each load level runs three setups: manual (Priority + aging, fixed), auto (the governor may switch policy) and auto-res (the governor may also lower the resolution). A governor run has no unscheduled baseline rows, so the Full run above gives the baseline.

| Load, setup | fps drawn | Misses per min | p99 ms | Policies used |
| --- | --- | --- | --- | --- |
| Light x1, manual | 73.7 | 0 | 26.7 | Priority + aging |
| Light x1, auto | 74.4 | 0 | 13.4 | Priority + aging, then Round Robin |
| Light x1, auto-res (scale 0.875) | 75.0 | 0 | 13.4 | Priority + aging, then Round Robin |
| Medium x4, manual | 58.4 | 59 | 40.0 | Priority + aging |
| Medium x4, auto | 67.5 | 0 | 26.7 | Priority + aging |
| Medium x4, auto-res (scale 0.665) | 67.5 | 0 | 26.7 | Priority + aging |
| Heavy x8, manual | 67.5 | 0 | 26.8 | Priority + aging |
| Heavy x8, auto | 66.9 | 0 | 26.8 | Priority + aging |
| Heavy x8, auto-res (scale 0.795) | 69.3 | 0 | 26.7 | Priority + aging |

- On this PC the governor mostly confirmed that Priority + aging was already fine and kept it, which matches its rule of holding the policy while frames are on time. It switched once, to Round Robin at light load, where frames were on time either way.
- At medium load the auto setup beat manual (67.5 against 58.4 fps, and 0 against 59 missed frames per minute). It did not switch policy in that row, so both ran the same policy, and the gap is most likely run-to-run variance rather than the governor’s doing.
- The part that added something is automatic resolution scaling. At heavy load it lowered the scale to about 0.8 and drew 69.3 fps, the best of the three, though the gain over manual is small.
- All nine rows at low quality had no missed frames except manual at medium. The minimap waited about 0.41 to 0.44 s at medium and heavy load in every setup, the same cost seen in the Full run.
- The new sound job shows up in this run at 0.05 ms per frame.

#### Windows PC, WebGPU

A friend ran the Full bench and a governor run on their Windows PC on 19 December: Brave on Windows, WebGPU, a 1680×1050 screen at 1.25x, a 60 Hz target and a 16 ms budget. The export does not name the GPU. Jobs were timed with GPU timer queries, so every row has measured GPU time. Each cell shows baseline / scheduled, and fps counts frames actually drawn.

| Quality, load | fps | Missed frames per min | p95 frame time (ms) | GPU time per frame (ms) |
| --- | --- | --- | --- | --- |
| Low, x1 | 59.0 / 60.0 | 59 / 0 | 16.8 / 16.8 | 3.4 / 2.8 |
| Low, x5 | 59.5 / 58.5 | 30 / 88 | 16.8 / 17.0 | 6.4 / 7.0 |
| Low, x8 | 50.5 / 53.0 | 579 / 447 | 33.4 / 33.4 | 10.1 / 9.7 |
| Low, x12 | 38.5 / 40.5 | 1,376 / 1,088 | 50.0 / 33.6 | 13.2 / 12.2 |
| Medium, x1 | 59.5 / 58.5 | 30 / 88 | 16.8 / 17.1 | 8.9 / 10.9 |
| Medium, x3 | 48.0 / 50.5 | 681 / 600 | 33.4 / 33.4 | 15.3 / 14.4 |
| Medium, x5 | 38.0 / 50.5 | 1,267 / 579 | 33.4 / 33.4 | 17.8 / 14.2 |
| High, x1 | 39.5 / 43.5 | 1,207 / 998 | 33.5 / 33.5 | 18.8 / 15.9 |

- The gains here are smaller than on the iPhone and the integrated-graphics PC. The biggest is medium at x5: 38.0 to 50.5 fps, missed frames down from 1,267 to 579 a minute, and measured GPU time per frame down from 17.8 to 14.2 ms.
- In two light rows the scheduler was slightly worse: low x5 and medium x1 went from 30 to 88 missed frames a minute.
- In most loaded rows p95 stayed at 33.4 ms on both sides, so a late frame still waits one extra refresh. The scheduler made late frames less frequent, not shorter.
- High at x1 gained 4 fps, but 74% of optional job runs were left out and the minimap waited 534 ms.
- The bench stopped early: medium after x5 and high after x1, because the baseline fell under 40 fps. Medium and high drew the same number of pixels in this run (449,670), as on the iPhone.

The governor run on the same PC used medium quality. At light load it ran Round Robin. At medium load (x4) the auto setup tried SJF and then moved to Priority with aging, and at heavy load (x8) it chose Priority with aging. The manual setup ran Round Robin in this run. Auto beat manual only a little: at x8, 55.0 against 53.5 fps and 327 against 376 missed frames a minute. Lowering the resolution added nothing clear. The minimap waited about half a second at x8 (483 to 567 ms).

Beacon Island was also benched on a Windows PC, in Chrome with WebGPU at high quality (1920×918 drawn pixels), with a 10 ms budget and Priority with aging, on the fixed island bench. Here fps is 1000 divided by the average frame time, and GPU time was not measured. At x1 the island went from 51.9 to 57.2 fps and from 499 to 140 missed frames a minute, at x4 from 39.6 to 53.3 fps and 1,218 to 380, and at x8 from 30.0 to 43.1 fps and 1,581 to 841. The cost is the slowest frame. At x8 the slowest scheduled frame took 136 ms, nearly all of it one run of the synthetic load job (124 ms), and at x1 one grass run took 36 ms. Earlier in the same session the governor log shows it trying SJF at heavy load and going back to Priority with aging because the slowest frames got worse (51 ms against 44 ms).

### Limitations and next steps

- Scheduling is cooperative: once a batch is submitted, it runs to the end.
- The results come from three devices: one iPhone, one PC with integrated graphics on WebGL2, and a friend’s Windows PC on WebGPU whose GPU the export does not name. On the integrated-graphics PC, at both 2560×1440 and 1920×1080, medium and high quality miss the budget even with no extra load, because the main draw is over budget and the scheduler cannot shrink it. At medium the scheduler was slightly worse than the baseline.
- Pressure x5 is still a weak spot.
- The lock assignment in the deadlock demo is set up for the demo.

### References and credits

#### References

1. A. Silberschatz, P. B. Galvin and G. Gagne, *Operating System Concepts*, 10th ed. Wiley, 2018. CPU scheduling, exponential averaging, aging, deadlock and the Banker’s algorithm.
2. C. Gyrling, “Parallelizing the Naughty Dog Engine Using Fibers”, Game Developers Conference, 2015.
3. Epic Games, Unreal Engine documentation: Tasks System, Render Dependency Graph and level streaming.
4. Unity Technologies, Unity Manual: C# Job System and the Asynchronous Upload Pipeline.
5. W3C, *WebGPU* specification (GPUQueue and timestamp queries), [https://www.w3.org/TR/webgpu/](https://www.w3.org/TR/webgpu/).

#### Credits

- **folio-2025 by Bruno Simon** (MIT license), [github.com/brunosimon/folio-2025](https://github.com/brunosimon/folio-2025). Ported or adapted: the trees, bushes and flowers, the grass field, wheel tracks, boost trails, the day cycle, fireflies, the water look and the weather formulas. Details are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- **infinite-terrain by Misha Kiiatkin** (MIT license). A tree model from this project was used for a time and has since been removed.
- **Three.js** (MIT) for rendering; **React**, **Tailwind CSS**, **shadcn/ui** and **Radix UI** (MIT) for the dashboard; **lucide-react** (ISC) for icons.
- **Google Gemini** for the AI helper.
- **Jeep model:** from my earlier “Infinite Jeep World” project. Its original source is not recorded.

[Back to the top](#frameslice)


## Use it in your own game

The scheduler is on npm as [`@frameslice/kit`](https://www.npmjs.com/package/@frameslice/kit).
It works with any browser game loop (Three.js, Babylon, PixiJS, a plain canvas):
wrap each piece of per-frame work as a job and call `tick()` once per frame.

```bash
npm install @frameslice/kit
```

Usage, the API and the optional panel are in [packages/kit/README.md](packages/kit/README.md).

## Run it locally

Needs Node 20 or later.

```bash
npm ci
npm test          # unit and integration tests, no GPU needed
npm run dev       # demo at http://localhost:5173
npm run build     # static site in apps/demo/dist
npm run bench     # policy and budget sweep in Node
```

Add `?renderer=webgl` or `?renderer=webgpu` to the address to force a backend, and `?quality=low`, `medium` or `high` to fix the quality.

## Repository layout

| Folder | What is in it |
| --- | --- |
| `packages/core` | The scheduler: PCBs, policies, cost estimator, governor, locks and Banker's algorithm |
| `packages/adapter-three` | Connects the scheduler to Three.js and measures GPU time |
| `packages/adapter-fake` | A simulated GPU for tests and `?sim` mode |
| `packages/kit` | The scheduler as a package for any game, published on npm as [`@frameslice/kit`](https://www.npmjs.com/package/@frameslice/kit), with an optional panel |
| `packages/dashboard` | Dashboard models and views |
| `apps/demo` | The jeep scene, the dashboard app and the benchmark |
| `api` | The serverless AI helper |
| `tests` | Unit, integration, UI and world tests |
| `docs` | Guide and notes on WebGPU and WebGL2 |

## License

MIT for the Frameslice code. Third-party parts keep their own licenses, listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Built by [Md Mosabbir Hossain Khan](https://mosabbir.tech).
