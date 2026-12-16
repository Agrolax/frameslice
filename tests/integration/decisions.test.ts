import { describe, expect, it } from 'vitest';
import { FCFS, PriorityAging, SJF, type FrameRecord } from '@frameslice/core';
import { cellForOutcome, explainDecision, inspectFrame, summarizeNow } from '@frameslice/dashboard';
import { buildScene, runFrames, SCENE_COST_MS } from '../../bench/scene';

const last = (trace: readonly FrameRecord[]) => trace[trace.length - 1]!;

describe('the scheduler writes down every decision', () => {
  it('gives every job one decision per frame, and "ran" matches the batch', async () => {
    const { sched } = buildScene(new PriorityAging(), 8);
    await runFrames(sched, 60);
    for (const rec of sched.getTrace()) {
      expect(rec.decisions).toBeDefined();
      expect(new Set(rec.decisions!.map(d => d.id)).size).toBe(sched.getJobs().length);
      const ran = rec.decisions!.filter(d => d.outcome === 'ran').map(d => d.id).sort();
      expect(ran).toEqual([...rec.batch].sort());
      expect(rec.timeMs).toBeDefined();
    }
  });

  it('marks jobs that did not fit as too big, with the budget that was left', async () => {
    const { sched } = buildScene(new SJF(), 8);
    await runFrames(sched, 60);
    const sea = sched.getJob('sea')!;
    const d = last(sched.getTrace()).decisions!.find(x => x.id === sea.id)!;
    expect(d.outcome).toBe('too-big');
    expect(d.costEstMs).toBeGreaterThan(d.budgetLeftMs);
  });

  it('marks jobs behind the first miss under FCFS', async () => {
    const { sched } = buildScene(new FCFS(), 10);
    await runFrames(sched, 120);
    const outcomes = sched.getTrace().flatMap(r => r.decisions!.map(d => d.outcome));
    expect(outcomes).toContain('behind-miss');
  });

  it('with enough budget, everything runs and nothing is skipped', async () => {
    const { sched } = buildScene(new PriorityAging(), SCENE_COST_MS * 1.5);
    await runFrames(sched, 30);
    const outcomes = sched.getTrace().slice(5).flatMap(r => r.decisions!.map(d => d.outcome));
    expect(outcomes.every(o => o === 'ran')).toBe(true);
  });
});

describe('the dashboard explains a frame', () => {
  it('maps outcomes to timeline cells', () => {
    expect(cellForOutcome('ran')).toBe('ran');
    expect(cellForOutcome('too-big')).toBe('skipped');
    expect(cellForOutcome('behind-miss')).toBe('waiting');
    expect(cellForOutcome('no-work')).toBe('idle');
  });

  it('says in words why a job was skipped', () => {
    const e = explainDecision(
      { id: 1, name: 'sea', outcome: 'too-big', costEstMs: 6, budgetLeftMs: 2.5 },
      'SJF',
      8,
    );
    expect(e.verdict).toBe('skipped');
    expect(e.reason).toMatch(/6/);
    expect(e.reason).toMatch(/2\.5/);
  });

  it('inspects one frame: headline, rows for every job, and what filled the budget', async () => {
    const { sched } = buildScene(new SJF(), 8);
    await runFrames(sched, 60);
    const rec = last(sched.getTrace());
    const ins = inspectFrame(rec, sched.getJobs(), 'SJF', { sea: 'The sea' });
    expect(ins.rows).toHaveLength(sched.getJobs().length);
    expect(ins.headline).toMatch(/did not fit/);
    expect(ins.rows.find(r => r.name === 'sea')!.label).toBe('The sea');
    expect(ins.segments.length).toBe(rec.batch.length);
  });

  it('names a starved job and what that looks like in the scene', async () => {
    const { sched } = buildScene(new SJF(), 8);
    await runFrames(sched, 150);
    const lines = summarizeNow(sched.getTrace(), sched.getJobs(), {
      labels: { sea: 'The sea' },
      effects: { sea: 'the water stops moving' },
    });
    expect(lines.join(' ')).toMatch(/The sea is starved.*the water stops moving/);
  });

  it('says everything keeps up when it does', async () => {
    const { sched } = buildScene(new PriorityAging(), SCENE_COST_MS * 1.5);
    await runFrames(sched, 60);
    expect(summarizeNow(sched.getTrace(), sched.getJobs())[0]).toMatch(/keeping up/);
  });
});
