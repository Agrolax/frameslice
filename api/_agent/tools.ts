/**
 * The functions the helper may call. The browser runs them (they act on the
 * page the person is looking at); the server only tells the model they exist.
 * Keeping the list here, on the server, means the route cannot be used to
 * drive a model with someone else's tools.
 */
import type { ToolSpec } from './types.js';

export const POLICY_KEYS = ['FCFS', 'SJF', 'Round Robin', 'Priority', 'Priority + aging'] as const;
export const JOB_NAMES = ['terrain', 'props', 'grass', 'tracks', 'dust', 'sky', 'minimap', 'bloom', 'weather', 'draw'] as const;
export const HEAVY_JOB_NAMES = ['terrain', 'grass', 'dust', 'sky', 'minimap', 'bloom', 'weather'] as const;
export const TIMES_OF_DAY = ['day', 'dusk', 'night', 'dawn'] as const;

const none = { type: 'object', properties: {} } as const;

export const TOOLS = [
  {
    name: 'get_state',
    description:
      'Live state of the page right now: policy, paused or live, frame budget, GPU pressure, heavy jobs, time of day, ' +
      'how many batches per second reach the GPU, the dashboard\'s "What is happening" sentences, and for each job how ' +
      'often it ran, was skipped or waited over the last 120 frames. Call this before saying anything about the present.',
    parameters: { ...none },
  },
  {
    name: 'list_jobs',
    description:
      'Every scheduler job: plain name, CPU or GPU, whether its work is real or made up, what the viewer sees when it ' +
      'gets no turns, whether it is mandatory, its measured cost estimate in ms, state, turns served and worst wait.',
    parameters: { ...none },
  },
  {
    name: 'inspect_frame',
    description:
      'One frame in detail: for every job, whether it ran, was skipped, waited or was idle, why in a sentence, its cost ' +
      'estimate and the budget left when the scheduler looked at it. Leave frame out for the newest frame.',
    parameters: {
      type: 'object',
      properties: { frame: { type: 'integer', description: 'Frame number, as shown by get_state or recent_frames.' } },
    },
  },
  {
    name: 'recent_frames',
    description:
      'A compact list of the most recent frames: frame number, whether it was skipped because the GPU was behind, ' +
      'which jobs ran, planned ms and measured ms.',
    parameters: {
      type: 'object',
      properties: { count: { type: 'integer', description: 'How many frames, 1 to 40. Default 20.' } },
    },
  },
  {
    name: 'set_paused',
    description: 'Pauses or resumes the scheduler. Paused, the scene freezes so one moment can be inspected.',
    parameters: { type: 'object', properties: { paused: { type: 'boolean' } }, required: ['paused'] },
  },
  {
    name: 'step_frames',
    description: 'While paused, runs this many frames one at a time (1 to 10) and returns the newest frame number.',
    parameters: { type: 'object', properties: { count: { type: 'integer' } }, required: ['count'] },
  },
  {
    name: 'set_policy',
    description: 'Switches the scheduling policy. This also resets the metrics, so they describe the new policy only.',
    parameters: {
      type: 'object',
      properties: { policy: { type: 'string', enum: [...POLICY_KEYS] } },
      required: ['policy'],
    },
  },
  {
    name: 'set_budget',
    description: 'Sets the frame budget in ms (4 to 20, in steps of 0.5). 16 ms is one frame at 60 fps.',
    parameters: { type: 'object', properties: { ms: { type: 'number' } }, required: ['ms'] },
  },
  {
    name: 'set_pressure',
    description:
      'Sets GPU pressure (0.5 to 3). Above 1 the sky, minimap and glow passes are drawn several times over and the ' +
      'copies thrown away, so the GPU really does more work. In simulated mode it only scales made-up costs.',
    parameters: { type: 'object', properties: { x: { type: 'number' } }, required: ['x'] },
  },
  {
    name: 'make_job_heavy',
    description:
      'Makes one job do its real work N times over (1 to 32; 1 is normal) and throws the extra copies away, so the job ' +
      'really costs N times more. Use it to cause a bottleneck on purpose.',
    parameters: {
      type: 'object',
      properties: { job: { type: 'string', enum: [...HEAVY_JOB_NAMES] }, times: { type: 'integer' } },
      required: ['job', 'times'],
    },
  },
  {
    name: 'reset_heavy',
    description: 'Puts every job back to its normal amount of work.',
    parameters: { ...none },
  },
  {
    name: 'set_time_of_day',
    description: 'Jumps the scene to day, dusk, night or dawn. Fireflies only come out at night.',
    parameters: {
      type: 'object',
      properties: { time: { type: 'string', enum: [...TIMES_OF_DAY] } },
      required: ['time'],
    },
  },
  {
    name: 'compare_policies',
    description:
      'Runs the live scene under each policy in turn for a few seconds and measures it: batches per second, frames over ' +
      'budget, frames skipped because the GPU was behind, average batch time, and which jobs starved. Puts the policy ' +
      'that was active back afterwards. Takes seconds × number of policies of real time.',
    parameters: {
      type: 'object',
      properties: {
        policies: {
          type: 'array',
          items: { type: 'string', enum: [...POLICY_KEYS] },
          description: 'Which policies to try. Default: all five.',
        },
        seconds: { type: 'number', description: 'Seconds per policy, 2 to 6. Default 3.' },
      },
    },
  },
] as const satisfies readonly ToolSpec[];

export type ToolName = (typeof TOOLS)[number]['name'];
export const TOOL_NAMES: readonly ToolName[] = TOOLS.map(t => t.name);
