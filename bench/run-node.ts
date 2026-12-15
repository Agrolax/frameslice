/**
 * Benchmark harness (Node, no GPU). Runs every policy against the Hill road job
 * set on the seeded fake adapter, across a range of frame budgets, and writes
 *   bench/results/sweep.csv   one row per (policy, budget, seed)
 *   bench/results/summary.md  mean of the seeds, as a table for the report
 * Usage: npm run bench [-- --frames 600 --seeds 5]
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FCFS, PriorityAging, RoundRobin, SJF, type Policy } from '@frameslice/core';
import { buildWorld, WORLD_COST_MS } from './world';
import { runFrames } from './scene';

const arg = (name: string, dflt: number) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? Number(process.argv[i + 1]) : dflt;
};
const FRAMES = arg('frames', 600);
const SEEDS = arg('seeds', 5);
const BUDGETS = [16, 12, 10, 8, 6];

const POLICIES: Record<string, () => Policy> = {
  FCFS: () => new FCFS(),
  SJF: () => new SJF(),
  'Round Robin': () => new RoundRobin(),
  Priority: () => new PriorityAging({ k: 0 }),
  'Priority + aging': () => new PriorityAging(),
};

interface Row {
  policy: string; budgetMs: number; seed: number;
  missPct: number; fairness: number; maxWait: number; utilisation: number;
  starved: string; minServedPct: number;
}

async function main() {
  const rows: Row[] = [];
  for (const [policy, make] of Object.entries(POLICIES)) {
    for (const budgetMs of BUDGETS) {
      for (let seed = 1; seed <= SEEDS; seed++) {
        const { sched } = buildWorld(make(), budgetMs, seed);
        await runFrames(sched, FRAMES);
        const m = sched.metrics();
        const trace = sched.getTrace();
        const used = trace.reduce((a, f) => a + Math.min(f.actualMs ?? 0, f.budgetMs), 0);
        const jobs = m.jobs.filter(j => j.name !== 'composite');
        const minServed = Math.min(...jobs.map(j => j.served));
        rows.push({
          policy, budgetMs, seed,
          missPct: m.missPct,
          fairness: m.fairness,
          maxWait: m.maxWaitFrames,
          utilisation: used / (budgetMs * trace.length),
          starved: jobs.filter(j => j.served === 0).map(j => j.name).join(' ') || '-',
          minServedPct: (100 * minServed) / FRAMES,
        });
      }
    }
  }

  const out = join(dirname(fileURLToPath(import.meta.url)), 'results');
  mkdirSync(out, { recursive: true });
  const head = 'policy,budget_ms,seed,miss_pct,fairness,max_wait_frames,utilisation,min_served_pct,starved';
  const csv = rows.map(r =>
    [r.policy, r.budgetMs, r.seed, r.missPct.toFixed(2), r.fairness.toFixed(3), r.maxWait,
      r.utilisation.toFixed(3), r.minServedPct.toFixed(1), r.starved].join(','));
  writeFileSync(join(out, 'sweep.csv'), [head, ...csv].join('\n') + '\n');

  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const lines = [
    `# Benchmark: Hill road jobs on the fake adapter`,
    ``,
    `${FRAMES} frames, ${SEEDS} seeds, all jobs need ${WORLD_COST_MS} ms per frame. Means over seeds.`,
    `"Least served" is the share of frames in which the most neglected job ran.`,
    ``,
    `| Policy | Budget (ms) | Miss % | Fairness | Max wait (frames) | Utilisation | Least served % | Never ran |`,
    `| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |`,
  ];
  for (const policy of Object.keys(POLICIES)) {
    for (const budgetMs of BUDGETS) {
      const g = rows.filter(r => r.policy === policy && r.budgetMs === budgetMs);
      const starved = [...new Set(g.flatMap(r => (r.starved === '-' ? [] : r.starved.split(' '))))].join(', ') || '-';
      lines.push(`| ${policy} | ${budgetMs} | ${mean(g.map(r => r.missPct)).toFixed(1)} | ${mean(g.map(r => r.fairness)).toFixed(2)} | ${Math.max(...g.map(r => r.maxWait))} | ${mean(g.map(r => r.utilisation)).toFixed(2)} | ${mean(g.map(r => r.minServedPct)).toFixed(0)} | ${starved} |`);
    }
  }
  writeFileSync(join(out, 'summary.md'), lines.join('\n') + '\n');
  console.log(lines.join('\n'));
}

main().catch(err => { console.error(err); process.exit(1); });
