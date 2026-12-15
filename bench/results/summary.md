# Benchmark: Hill road jobs on the fake adapter

600 frames, 5 seeds, all jobs need 16.8 ms per frame. Means over seeds.
"Least served" is the share of frames in which the most neglected job ran.

| Policy | Budget (ms) | Miss % | Fairness | Max wait (frames) | Utilisation | Least served % | Never ran |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| FCFS | 16 | 10.7 | 0.86 | 1 | 0.96 | 50 | - |
| FCFS | 12 | 7.5 | 0.93 | 2 | 0.92 | 38 | - |
| FCFS | 10 | 5.2 | 1.00 | 4 | 0.88 | 25 | - |
| FCFS | 8 | 35.6 | 1.00 | 5 | 0.96 | 17 | - |
| FCFS | 6 | 97.8 | 1.00 | 6 | 1.00 | 14 | - |
| SJF | 16 | 0.0 | 0.83 | 600 | 0.88 | 0 | terrain |
| SJF | 12 | 11.2 | 0.66 | 600 | 0.90 | 0 | terrain, minimap |
| SJF | 10 | 0.0 | 0.48 | 600 | 0.90 | 0 | terrain, minimap |
| SJF | 8 | 4.9 | 0.17 | 600 | 0.93 | 0 | terrain, props, sky, minimap, bloom |
| SJF | 6 | 82.8 | 0.00 | 600 | 1.00 | 0 | terrain, props, grass, sky, minimap, bloom |
| Round Robin | 16 | 17.0 | 0.99 | 1 | 0.96 | 83 | - |
| Round Robin | 12 | 26.6 | 0.95 | 2 | 0.97 | 49 | - |
| Round Robin | 10 | 16.3 | 0.75 | 4 | 0.94 | 25 | - |
| Round Robin | 8 | 45.2 | 0.79 | 5 | 0.97 | 17 | - |
| Round Robin | 6 | 97.8 | 1.00 | 6 | 1.00 | 14 | - |
| Priority | 16 | 10.4 | 0.86 | 6 | 0.96 | 49 | - |
| Priority | 12 | 36.1 | 0.48 | 600 | 0.98 | 0 | sky, minimap, bloom |
| Priority | 10 | 18.4 | 0.28 | 600 | 0.95 | 0 | props, sky, minimap, bloom |
| Priority | 8 | 100.0 | 0.00 | 600 | 1.00 | 0 | props, grass, dust, sky, minimap, bloom |
| Priority | 6 | 100.0 | 0.00 | 600 | 1.00 | 0 | props, grass, dust, sky, minimap, bloom |
| Priority + aging | 16 | 10.4 | 0.86 | 5 | 0.96 | 49 | - |
| Priority + aging | 12 | 35.2 | 0.54 | 21 | 0.97 | 5 | - |
| Priority + aging | 10 | 19.5 | 0.40 | 31 | 0.95 | 3 | - |
| Priority + aging | 8 | 82.8 | 0.41 | 31 | 0.99 | 3 | - |
| Priority + aging | 6 | 99.2 | 0.34 | 33 | 1.00 | 3 | - |
