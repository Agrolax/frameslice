# Report

Frameslice: an OS-style frame-budget scheduler for a WebGPU scene. CSE 323 Operating Systems, North South University. Technical report by Md Mosabbir Hossain Khan, December 2026. The [PDF version](https://github.com/Md-Mosabbir/frameslice/raw/main/docs/Frameslice_report.pdf) has the same text.

<div class="video"><iframe src="https://www.youtube.com/embed/SJGP5m--F7Q" title="Frameslice demo video" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen loading="lazy"></iframe></div>

## Links

- **Demo video:** [https://youtu.be/SJGP5m--F7Q](https://youtu.be/SJGP5m--F7Q)
- **GitHub:** [https://github.com/Md-Mosabbir/frameslice](https://github.com/Md-Mosabbir/frameslice)
- **Live site:** [https://frameslice.vercel.app](https://frameslice.vercel.app)
- **npm package:** [https://www.npmjs.com/package/@frameslice/kit](https://www.npmjs.com/package/@frameslice/kit)
- **Full technical notes:** [https://frameslice.vercel.app/docs/technical-notes](https://frameslice.vercel.app/docs/technical-notes)

This report is also in the [GitHub README](https://github.com/Md-Mosabbir/frameslice), with this PDF at [docs/Frameslice_report.pdf](https://github.com/Md-Mosabbir/frameslice/blob/main/docs/Frameslice_report.pdf).

## Introduction

A game has about 16.7 ms to draw each frame at 60 Hz, and when the GPU gets more work than fits, the picture stutters. Frameslice treats each piece of render work as a process with a PCB, and every frame it schedules which jobs run inside the time budget, using FCFS, SJF, Round Robin or Priority with aging. A job that waits keeps its last result, so part of the world updates a little later instead of the whole frame arriving late. The test scene is a jeep driving through endless hills, drawn with Three.js on WebGPU with a WebGL2 fallback, beside a live dashboard of the scheduler.

## Highlights and skills

- Published on npm as `@frameslice/kit`, and a second game, Beacon Island, runs on the package alone.
- A governor that picks the scheduling policy by load, and drops SJF when it makes frames worse.
- Deadlock detection with recovery, and Banker's algorithm avoidance, on real resource locks.
- A built-in benchmark, run on an iPhone, a Linux PC and a Windows PC.
- An Ask tab where Gemini explains the running scheduler and can change it through 13 tools.
- A dashboard with a jobs table, Gantt timeline, dependency graph and Banker's tables.
- Over 200 Vitest tests, and headless soak tests that check for memory leaks.
- **Skills:** OS scheduling and deadlock handling, WebGPU and Three.js graphics, TypeScript and React, performance measurement, npm packaging and Vercel deploys.

## Challenges (STAR)

### 1. Frames stutter when all work runs every frame

**Situation:** Under heavy GPU load, running every job every frame dropped the iPhone to 27.7 fps.

**Task:** The scene used a plain render loop that drew all of its work in every frame.

**Action:** I split the frame into 14 jobs, each with a PCB, and wrote a scheduler that fills a 16 ms budget each frame. Jobs that don't fit wait and keep their last result.

**Result:** At the same load the iPhone ran at 56.7 fps, and missed frames fell from 1,944 to 198 a minute.

### 2. Low-priority jobs starved

**Situation:** With fixed priorities, the minimap and bloom (priority 1) could wait forever behind terrain (priority 7).

**Task:** The priority policy ordered jobs by their base priority only.

**Action:** I added aging: effective priority = base + 0.2 × frames waited, so the minimap overtakes terrain after 30 frames. The governor also switches to aging once any job has waited 45 frames.

**Result:** No job waits forever. The longest minimap wait was 551 ms, at the heaviest load.

### 3. Shortest Job First made heavy load worse

**Situation:** The governor first chose SJF at heavy load, and p95 frame time on the iPhone rose from 38 ms to 100 ms.

**Task:** I had followed the textbook rule that SJF gives the shortest average wait.

**Action:** Non-preemptive SJF without aging starved the large jobs until they all ran in the same frames. I kept Priority with aging at heavy load and made SJF a trial that the governor drops for 30 s if p95 gets more than 15% and 2 ms worse.

**Result:** In the next run the governor stayed on Priority with aging at heavy load and matched the hand-picked policy (40.4 against 40.6 fps).

### 4. WebGPU ran at 1 fps on my Linux PC

**Situation:** On my PC (Intel UHD 630, Brave on Linux), WebGPU ran at about 1 fps while WebGL2 ran at 60 fps.

**Task:** The page always used WebGPU when the browser offered it.

**Action:** I added a probe that restarts the page on WebGL2, with the same TSL shaders, when WebGPU is truly slow. It waits 3 s first so it doesn't trip while shaders compile.

**Result:** The PC runs the scene on WebGL2 at 73 to 75 fps at low quality. Under extra load the scheduler held 67.5 fps, against 40 fps without it.

### 5. Showing deadlock with real resources

**Situation:** Render jobs never block each other on their own, so a deadlock would never appear.

**Task:** Jobs were ordered only by dependencies, which never hold a resource.

**Action:** I added real locks (two staging buffers, a render target and a depth copy). A wait-for graph detects cycles and preempts the cheapest job, and a Banker's algorithm mode grants a request only if the system stays safe. The lock assignment is set up for the demo.

**Result:** Integration tests reproduce the deadlock and confirm recovery, and the Banker's test finds the textbook safe sequence P1, P3, P4, P0, P2.

### 6. Long runs leaked memory or froze

**Situation:** GPU memory grew while driving, and one lost GPU callback could freeze the whole loop.

**Task:** Dropped terrain chunks were only removed from the scene, and a batch waited for the GPU with no time limit.

**Action:** Dropped chunks now release their GPU resources, a 3 s watchdog returns a stuck batch's jobs to READY, and trees, rocks and leaves come from fixed-size memory pools.

**Result:** In an 11-minute soak test the JavaScript heap stayed between 29 and 31 MB, with no errors.

## Key results

Heavy load, plain render loop → Frameslice.

| Device | Setting | fps | Missed frames per min |
| --- | --- | --- | --- |
| iPhone, WebGPU | Low quality, x12 load | 27.7 → 56.7 | 1,944 → 198 |
| Linux PC, WebGL2 (Intel UHD 630) | Low quality, x5 load, 1440p | 40.0 → 67.5 | 1,225 → 0 |
| Windows PC, WebGPU | Medium quality, x5 load | 38.0 → 50.5 | 1,267 → 579 |

At light load Frameslice matches the plain loop. The gains come from deferring optional jobs such as the minimap, which can then update up to about half a second late.

## References and credits

- A. Silberschatz, P. B. Galvin and G. Gagne, *Operating System Concepts*, 10th ed., Wiley, 2018.
- Trees, grass, weather and other world effects are adapted from [folio-2025 by Bruno Simon](https://github.com/brunosimon/folio-2025) (MIT). Full credits are in [THIRD_PARTY_NOTICES.md](https://github.com/Md-Mosabbir/frameslice/blob/main/THIRD_PARTY_NOTICES.md).
