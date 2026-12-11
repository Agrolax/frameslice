import { createPCB, type PCB } from '@frameslice/core';

/** Builds a READY PCB with overrides, for policy and eligibility unit tests. */
export function job(id: number, over: Partial<PCB> = {}): PCB {
  const p = createPCB(id, { name: over.name ?? `job${id}`, handle: null }, 0, 1);
  p.state = 'READY';
  return Object.assign(p, over);
}

export const ctx = (batch: PCB[] = [], budgetLeftMs = 10, frame = 0) => ({ frame, budgetLeftMs, batch });
