/**
 * The world's job table with no Three.js import, so the benchmark (Node) and
 * the simulated mode (no GPU) schedule exactly the same jobs as the scene.
 *
 * Four jobs do CPU work that ends in a buffer upload (terrain chunks, props,
 * grass tiles, dust), three are GPU passes (sky panorama, minimap, bloom),
 * and "draw" renders the frame and is mandatory.
 */
export const JOB_NAMES = ['terrain', 'props', 'grass', 'dust', 'sky', 'minimap', 'bloom'] as const;
export type JobName = (typeof JOB_NAMES)[number];

/** Display colours shared by the dashboard Gantt and the docs. */
export const JOB_COLORS: Readonly<Record<JobName | 'draw', string>> = {
  terrain: '#c08a52',
  props: '#5f9a45',
  grass: '#a9c95a',
  dust: '#d8b98a',
  sky: '#6fa8dc',
  minimap: '#b07fc9',
  bloom: '#e5a63a',
  draw: '#8a8378',
};

/** First cost guesses (ms) at pressure 1, before any measurement. */
export const JOB_COST_HINTS: Readonly<Record<JobName | 'draw', number>> = {
  terrain: 3,
  props: 1.5,
  grass: 1,
  dust: 0.3,
  sky: 1.5,
  minimap: 2,
  bloom: 1.5,
  draw: 6,
};

/**
 * Base priorities (higher runs first under the priority policies). Ground
 * under the wheels matters most; a frozen minimap or bloom matters least.
 */
export const JOB_PRIORITIES: Readonly<Record<JobName, number>> = {
  terrain: 7,
  props: 5,
  grass: 4,
  dust: 3,
  sky: 2,
  minimap: 1,
  bloom: 1,
};

/**
 * Jobs that only have work some of the time (a chunk or tile waiting, dust in
 * the air). In the simulated mode they get work in bursts, like driving.
 */
export const BURSTY: ReadonlySet<JobName> = new Set(['terrain', 'props', 'grass', 'dust']);
