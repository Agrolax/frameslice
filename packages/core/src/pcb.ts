import type { JobId, JobSpec, PCB, State } from './types';

/** Legal state transitions. Anything else is a bug and throws. */
export const TRANSITIONS: Readonly<Record<State, readonly State[]>> = {
  NEW: ['READY', 'TERMINATED'],
  READY: ['SUBMITTED', 'BLOCKED', 'TERMINATED'],
  BLOCKED: ['READY', 'TERMINATED'],
  SUBMITTED: ['COMPLETED', 'TERMINATED'],
  COMPLETED: ['READY', 'TERMINATED'],
  TERMINATED: [],
};

export class IllegalTransitionError extends Error {
  constructor(name: string, from: State, to: State) {
    super(`Illegal transition for job "${name}": ${from} -> ${to}`);
    this.name = 'IllegalTransitionError';
  }
}

export function canTransition(from: State, to: State): boolean {
  return TRANSITIONS[from].includes(to);
}

/** Moves a PCB to a new state, or throws if the move is not legal. */
export function transition(pcb: PCB, to: State): State {
  const from = pcb.state;
  if (!canTransition(from, to)) throw new IllegalTransitionError(pcb.name, from, to);
  pcb.state = to;
  return from;
}

export function createPCB<H>(
  id: JobId,
  spec: JobSpec<H>,
  frame: number,
  defaultCostMs: number,
): PCB<H> {
  const priority = spec.priority ?? 0;
  return {
    id,
    name: spec.name,
    state: 'NEW',
    basePriority: priority,
    effectivePriority: priority,
    mandatory: spec.mandatory ?? false,
    deps: [],
    costEstMs: spec.costHintMs ?? defaultCostMs,
    arrivalFrame: frame,
    readySince: frame,
    waitFrames: 0,
    maxWaitFrames: 0,
    lastServedFrame: -1,
    served: 0,
    totalMs: 0,
    ...(spec.color !== undefined ? { color: spec.color } : {}),
    waitingFor: null,
    locks: [...(spec.locks ?? [])],
    held: [],
    wantsLock: null,
    ...(spec.hasWork !== undefined && !spec.mandatory ? { hasWork: spec.hasWork } : {}),
    handle: spec.handle,
  };
}
