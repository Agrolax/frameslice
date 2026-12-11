# Benchmark: island jobs on the fake adapter

600 frames, 5 seeds, all jobs need 12.5 ms per frame. Means over seeds.
"Least served" is the share of frames in which the most neglected job ran.

| Policy | Budget (ms) | Miss % | Fairness | Max wait (frames) | Utilisation | Least served % | Never ran |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| FCFS | 16 | 0.0 | 1.00 | 0 | 0.80 | 100 | - |
| FCFS | 12 | 0.5 | 0.84 | 1 | 0.94 | 50 | - |
| FCFS | 10 | 8.1 | 0.80 | 1 | 0.92 | 50 | - |
| FCFS | 8 | 5.0 | 1.00 | 1 | 0.84 | 50 | - |
| FCFS | 6 | 1.0 | 1.00 | 2 | 0.77 | 33 | - |
| SJF | 16 | 0.0 | 1.00 | 0 | 0.80 | 100 | - |
| SJF | 12 | 0.0 | 0.80 | 600 | 0.82 | 0 | grass |
| SJF | 10 | 18.5 | 0.80 | 600 | 0.97 | 0 | grass |
| SJF | 8 | 11.0 | 0.66 | 600 | 0.97 | 0 | grass |
| SJF | 6 | 3.9 | 0.52 | 600 | 0.95 | 0 | grass |
| Round Robin | 16 | 0.0 | 1.00 | 0 | 0.80 | 100 | - |
| Round Robin | 12 | 0.0 | 1.00 | 1 | 0.90 | 83 | - |
| Round Robin | 10 | 12.3 | 0.93 | 1 | 0.94 | 67 | - |
| Round Robin | 8 | 12.2 | 0.86 | 2 | 0.96 | 50 | - |
| Round Robin | 6 | 2.9 | 0.86 | 2 | 0.89 | 33 | - |
| Priority | 16 | 0.0 | 1.00 | 0 | 0.80 | 100 | - |
| Priority | 12 | 0.4 | 0.80 | 600 | 0.94 | 0 | post |
| Priority | 10 | 16.7 | 0.60 | 600 | 0.97 | 0 | post |
| Priority | 8 | 10.1 | 0.40 | 600 | 0.96 | 0 | clouds, particles, post |
| Priority | 6 | 3.7 | 0.20 | 600 | 0.94 | 0 | trees, clouds, particles, post |
| Priority + aging | 16 | 0.0 | 1.00 | 0 | 0.80 | 100 | - |
| Priority + aging | 12 | 0.4 | 0.84 | 5 | 0.94 | 17 | - |
| Priority + aging | 10 | 13.0 | 0.68 | 11 | 0.96 | 8 | - |
| Priority + aging | 8 | 8.5 | 0.52 | 16 | 0.95 | 6 | - |
| Priority + aging | 6 | 3.3 | 0.41 | 22 | 0.93 | 5 | - |
