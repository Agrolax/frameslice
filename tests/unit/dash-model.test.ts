import { describe, expect, it } from 'vitest';
import type { Decision, DecisionOutcome, FrameRecord, TransitionEvent } from '@frameslice/core';
import {
  SPARK_CELLS,
  STARVE_FRAMES,
  beatOf,
  buildGraph,
  buildJobStory,
  buildMonitorRows,
  jobBeats,
  sortRows,
} from '../../apps/demo/src/dash/model';
import { job } from '../helpers/pcb';

function d(id: number, outcome: DecisionOutcome): Decision {
  return { id, name: `job${id}`, outcome, costEstMs: 1, budgetLeftMs: 10 };
}

function rec(frame: number, decisions: Decision[], over: Partial<FrameRecord> = {}): FrameRecord {
  return {
    frame,
    budgetMs: 16,
    deferred: false,
    batch: decisions.filter(x => x.outcome === 'ran').map(x => x.id),
    predictedMs: 4,
    actualMs: null,
    overheadMs: 0,
    decisions,
    ...over,
  };
}

/** Job 1 runs every frame, job 2 is held back every frame. */
function twoJobs(frames = 20) {
  const a = job(1, { name: 'a', lastServedFrame: frames - 1, served: frames, totalMs: frames * 2, costEstMs: 2 });
  const b = job(2, { name: 'b', waitFrames: frames, maxWaitFrames: frames, costEstMs: 8 });
  const trace = Array.from({ length: frames }, (_, f) => rec(f, [d(1, 'ran'), d(2, 'too-big')]));
  return { a, b, trace };
}

describe('dashboard monitor rows', () => {
  it('maps outcomes to beats', () => {
    expect(beatOf('ran')).toBe('ran');
    expect(beatOf('too-big')).toBe('held');
    expect(beatOf(undefined)).toBe('none');
  });

  it('counts runs, holds and share from the trace', () => {
    const { a, b, trace } = twoJobs();
    const [ra, rb] = buildMonitorRows([a, b], trace, { labels: { a: 'Alpha' }, kinds: { a: 'CPU' } });
    expect(ra!.label).toBe('Alpha');
    expect(ra!.kind).toBe('CPU');
    expect(ra!.runs).toBe(20);
    expect(ra!.sharePct).toBe(100);
    expect(ra!.avgMs).toBe(2);
    expect(rb!.held).toBe(20);
    expect(rb!.sharePct).toBe(0);
    expect(rb!.budgetPct).toBe(50);
    expect(ra!.spark).toHaveLength(SPARK_CELLS);
    expect(ra!.spark.at(-1)).toBe('ran');
    expect(rb!.health).toBe('slow');
  });

  it('flags a ready job that waited too long as starving', () => {
    const { a, trace } = twoJobs();
    const b = job(2, { name: 'b', waitFrames: STARVE_FRAMES, maxWaitFrames: STARVE_FRAMES });
    expect(buildMonitorRows([a, b], trace)[1]!.health).toBe('starving');
  });

  it('sorts by a column in either direction', () => {
    const { a, b, trace } = twoJobs();
    const rows = buildMonitorRows([a, b], trace);
    expect(sortRows(rows, 'est', true).map(r => r.name)).toEqual(['b', 'a']);
    expect(sortRows(rows, 'est', false).map(r => r.name)).toEqual(['a', 'b']);
  });
});

describe('dashboard job trace', () => {
  it('collapses repeated outcomes into one line, newest first', () => {
    const trace = [
      ...Array.from({ length: 5 }, (_, f) => rec(f, [d(1, 'too-big')])),
      ...Array.from({ length: 3 }, (_, f) => rec(5 + f, [d(1, 'ran')])),
    ];
    const events: TransitionEvent[] = [{ frame: 5, id: 1, name: 'job1', from: 'READY', to: 'SUBMITTED' }];
    const story = buildJobStory(1, trace, events);
    expect(story[0]).toMatchObject({ kind: 'outcome', outcome: 'ran', count: 3, until: 7 });
    expect(story.find(e => e.kind === 'state')).toMatchObject({ frame: 5, to: 'SUBMITTED' });
    expect(story.at(-1)).toMatchObject({ outcome: 'too-big', count: 5, frame: 0 });
  });

  it('gives one beat per frame for the lifeline', () => {
    const { trace } = twoJobs(10);
    const beats = jobBeats(2, trace, 4);
    expect(beats).toHaveLength(4);
    expect(beats.every(x => x.beat === 'held')).toBe(true);
    expect(beats[0]!.frame).toBe(6);
  });
});

describe('dashboard resource graph', () => {
  it('draws holds for jobs on the GPU and asks for jobs held back', () => {
    const { a, b, trace } = twoJobs();
    a.state = 'SUBMITTED';
    const g = buildGraph([a, b], trace, { slots: 2 });
    expect(g.nodes.map(n => n.id)).toEqual(expect.arrayContaining(['r:budget', 'r:gpu', 'r:work']));
    expect(g.edges.some(e => e.kind === 'holds' && e.from === 'r:gpu')).toBe(true);
    expect(g.edges.some(e => e.kind === 'wants' && e.to === 'r:budget')).toBe(true);
    for (const n of g.nodes) {
      expect(n.x).toBeGreaterThan(0);
      expect(n.x).toBeLessThan(g.width);
      expect(n.y).toBeLessThan(g.height);
    }
  });
});
