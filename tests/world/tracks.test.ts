import { describe, expect, it } from 'vitest';
import { Track } from '../../apps/demo/src/scene/tracks';

describe("Bruno Simon's wheel tracks port", () => {
  it('always writes the current position into slot 0', () => {
    const t = new Track(0.5);
    t.update(0, 3, 4, true);
    expect([t.data[0], t.data[2], t.data[3]]).toEqual([3, 4, 1]);
    t.update(0.001, 3.25, 4, false); // 0.25 m but too soon
    expect([t.data[0], t.data[3]]).toEqual([3.25, 0]);
  });

  it('keeps a new sample only after 0.2 m and 1/30 s, like his', () => {
    const t = new Track(0.5);
    t.update(0, 0, 0, true); // first call shifts (last position was infinity away)
    t.update(0.01, 1, 0, true); // too soon: slot 0 moves, history does not
    expect(t.data[4]).toBe(0);
    t.update(0.1, 0.125, 0, true); // late enough but only 0.125 m from the last kept sample
    expect(t.data[4]).toBe(0);
    t.update(0.2, 2, 0, true); // far and late: the old slot 0 shifts into slot 1
    expect(t.data[4]).toBe(0.125);
    expect(t.data[0]).toBe(2);
  });

  it('forgets its path on reset so no ribbon is drawn across a jump', () => {
    const t = new Track(0.5);
    t.update(0, 5, 5, true);
    t.reset(100, -7);
    for (let i = 0; i < 128; i++) {
      expect(t.data[i * 4]).toBe(100);
      expect(t.data[i * 4 + 2]).toBe(-7);
      expect(t.data[i * 4 + 3]).toBe(0);
    }
  });
});
