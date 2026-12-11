/**
 * The island's job table with no Three.js import, so the benchmark (Node) and
 * the simulated mode (no WebGPU) schedule exactly the same jobs as the scene.
 */

/** The schedulable jobs, in registration order. */
export const JOB_NAMES = ['grass', 'lagoon', 'trees', 'clouds', 'particles', 'post'] as const;
export type JobName = (typeof JOB_NAMES)[number];

/** Display colors shared by the dashboard Gantt and the scene's staleness tint. */
export const JOB_COLORS: Readonly<Record<JobName | 'composite', string>> = {
  grass: '#79b35a',
  lagoon: '#26b3b5',
  trees: '#d9734e',
  clouds: '#8f9fd8',
  particles: '#e5a63a',
  post: '#b37fc9',
  composite: '#8a8378',
};

/** First cost guesses (ms) at pressure 1; they add up to 12 ms plus 0.5 for the composite. */
export const JOB_COST_HINTS: Readonly<Record<JobName | 'composite', number>> = {
  grass: 3,
  lagoon: 2,
  trees: 2,
  clouds: 2,
  particles: 1.5,
  post: 1.5,
  composite: 0.5,
};

/** Base priorities (higher runs first under the priority policies). */
export const JOB_PRIORITIES: Readonly<Record<JobName, number>> = {
  grass: 6,
  lagoon: 5,
  trees: 4,
  clouds: 3,
  particles: 2,
  post: 1,
};
