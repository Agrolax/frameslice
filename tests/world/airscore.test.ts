import { describe, expect, it } from 'vitest';
import { AirScore, CLEAN_BONUS, jumpPoints, tierAt, type AirSample } from '../../apps/demo/src/scene/airscore';

const DT = 1 / 60;
const ground: AirSample = { airborne: false, airTime: 0, rolls: 0, perfects: 0, flips: 0, upright: 1, height: 0 };

function jump(a: AirScore, seconds: number, land: Partial<AirSample> = {}, rolls = 0, perfects = 0) {
  for (let t = 0; t < seconds; t += DT)
    a.update(DT, { ...ground, airborne: true, airTime: t + DT, rolls: t > seconds / 2 ? rolls : 0, perfects: t > seconds / 2 ? perfects : 0, height: 5 }, true);
  for (let i = 0; i < 60; i++) a.update(DT, { ...ground, rolls, perfects, ...land }, true);
}

describe('air-time score', () => {
  it('tiers climb with time in the air', () => {
    expect(tierAt(0.3)).toBe(-1);
    expect(tierAt(1)).toBe(0);
    expect(tierAt(2)).toBe(1);
    expect(tierAt(4)).toBe(2);
    expect(tierAt(6)).toBe(3);
    expect(jumpPoints(4, 0, 0)).toBeGreaterThan(2 * jumpPoints(2, 0, 0));
  });

  it('a short hop scores nothing', () => {
    const a = new AirScore();
    jump(a, 0.3);
    expect(a.view.scored).toBe(0);
  });

  it('scores a clean landing with the bonus, rolls included, and keeps the best', () => {
    const a = new AirScore();
    jump(a, 2, {}, 2, 1);
    const r = a.view.result!;
    expect(r.clean).toBe(true);
    expect(r.rolls).toBe(2);
    expect(r.points).toBeGreaterThanOrEqual(Math.floor(jumpPoints(2, 2, 1) * CLEAN_BONUS) - 10);
    expect(a.view.best).toBe(r.points);
    jump(a, 0.8);
    expect(a.view.best).toBe(r.points);
    expect(a.view.total).toBeGreaterThan(r.points);
  });

  it('a landing on the roof scores nothing', () => {
    const a = new AirScore();
    jump(a, 2, { upright: -0.9 });
    expect(a.view.result!.wiped).toBe(true);
    expect(a.view.result!.points).toBe(0);
  });

  it('keeps no score while off', () => {
    const a = new AirScore();
    for (let t = 0; t < 2; t += DT) a.update(DT, { ...ground, airborne: true, airTime: t }, false);
    for (let i = 0; i < 60; i++) a.update(DT, ground, false);
    expect(a.view.scored).toBe(0);
  });
});
