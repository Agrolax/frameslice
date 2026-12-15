# Soak test: hill road, 11 minutes on real WebGPU (headless)

Run on 2026-12-15 with `tools/headless/run.ts --seconds 660 --soak` (Dawn on Mesa
lavapipe, a software GPU, 960 x 600, medium quality, autopilot driving).
Raw samples every 30 s: `soak-world.csv`.

| | At 30 s | At 11 min |
| --- | ---: | ---: |
| Distance driven | 0.2 km | 5.1 km |
| Chunks built / dropped | 96 / 18 | 810 / 732 |
| JS heap | 29.4 MB | 31.3 MB |
| GPU buffers | 458 (5.15 MB) | 514 (5.44 MB) |
| GPU textures | 13 (27.6 MB) | 13 (27.6 MB) |
| GPU errors, console errors, warnings | 0 | 0 |

After the first minute, while the view fills up, the GPU buffer count moves
between 500 and 541 and the heap between 30.7 and 31.4 MB with no upward trend,
while 700 chunks come and go. Before the dispose fix in `chunks.ts` the same run
grew from 466 to 694 buffers in two and a half minutes.

Not covered: WebGL 2 and a real GPU in a browser.
