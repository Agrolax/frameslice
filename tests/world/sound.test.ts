import { describe, expect, it } from "vitest";
import { NoiseMaker, Synth, clamp01 } from "../../apps/demo/src/audio/synth";
import { JeepSound } from "../../apps/demo/src/audio/jeep-sound";
import {
  BURSTY,
  JOB_KIND,
  JOB_NAMES,
  SIM_JOB_NAMES,
} from "../../apps/demo/src/scene/plan";

const RATE = 8000;

describe("noise made in code", () => {
  it("is the same on every run, whole or in slices", () => {
    const a = new NoiseMaker(RATE);
    a.step(a.length);
    const b = new NoiseMaker(RATE);
    while (!b.done) b.step(777);
    for (const c of ["white", "pink", "brown"] as const)
      expect(Array.from(b.data[c])).toEqual(Array.from(a.data[c]));
  });

  it("stays inside -1..1 and loops without a jump", () => {
    const n = new NoiseMaker(RATE);
    n.step(n.length);
    for (const c of ["white", "pink", "brown"] as const) {
      const d = n.data[c];
      let peak = 0;
      for (const x of d) peak = Math.max(peak, Math.abs(x));
      expect(peak).toBeLessThan(1);
      expect(peak).toBeGreaterThan(0.05);
      // The seam: the step from the last sample to the first is an ordinary step.
      let step = 0;
      for (let i = 1; i < d.length; i++) step = Math.max(step, Math.abs(d[i]! - d[i - 1]!));
      expect(Math.abs(d[d.length - 1]! - d[0]!)).toBeLessThanOrEqual(step);
    }
  });
});

describe("sound job", () => {
  it("is a CPU job, bursty, and left out of the simulated GPU", () => {
    expect(JOB_NAMES).toContain("audio");
    expect(JOB_KIND.audio).toBe("CPU");
    expect(BURSTY.has("audio")).toBe(true);
    expect(SIM_JOB_NAMES).not.toContain("audio");
  });
});

describe("synth without Web Audio", () => {
  it("does nothing until a tap starts it", () => {
    const s = new Synth();
    expect(s.ready).toBe(false);
    expect(s.build()).toBe(false);
    s.click();
    s.setHeld(true);
    s.setHeld(false);
    expect(s.bed("pink", "lowpass", 400)).toBeNull();
    const jeep = new JeepSound(s);
    jeep.update(
      {
        speed: 20,
        boosting: true,
        braking: false,
        airborne: false,
        lateral: 0,
        contacts: 4,
        vy: 0,
        flips: 0,
        rolls: 0,
        muddy: false,
        rain: 0,
        strikes: 0,
        weather: "clear",
        snow: 0,
      },
      1 / 60,
    );
    jeep.stop();
  });

  it("keeps volume between 0 and 1", () => {
    expect(clamp01(-1)).toBe(0);
    expect(clamp01(2)).toBe(1);
    const s = new Synth();
    s.setVolume(3);
    expect(s.settings.volume).toBe(1);
  });
});
