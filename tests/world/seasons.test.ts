import { describe, expect, it } from "vitest";
import { SEASON_LENGTH, SeasonClock } from "../../apps/demo/src/scene/seasons";
import { markKind } from "../../apps/demo/src/scene/decals";

describe("seasons", () => {
  it("runs through all four seasons in one year", () => {
    const c = new SeasonClock(0);
    const seen = new Set<string>();
    for (let t = 0; t < SEASON_LENGTH; t += 2) seen.add(c.advance(2, 0).name);
    expect([...seen].sort()).toEqual(["autumn", "spring", "summer", "winter"]);
    expect(SEASON_LENGTH).toBeLessThanOrEqual(600);
  });

  it("turns the leaves in autumn and snows in winter", () => {
    const c = new SeasonClock();
    c.set("autumn");
    for (let i = 0; i < 60; i++) c.advance(0.1, 0);
    expect(c.state.autumn).toBeGreaterThan(0.9);
    expect(c.state.snow).toBe(0);
    c.set("winter");
    for (let i = 0; i < 60; i++) c.advance(0.1, 0);
    expect(c.state.snow).toBeGreaterThan(0.9);
  });

  it("piles snow up while it snows and melts it after", () => {
    const c = new SeasonClock();
    c.set("summer");
    for (let i = 0; i < 400; i++) c.advance(0.1, 1);
    expect(c.state.snow).toBeGreaterThan(0.9);
    for (let i = 0; i < 300; i++) c.advance(0.1, 0, 1);
    expect(c.state.snow).toBeLessThan(0.1);
  });
});

describe("wheel marks", () => {
  const base = {
    lateral: 0,
    braking: false,
    sinceLanding: Infinity,
    speed: 15,
    muddy: false,
  };
  it("marks only when skidding, landing or in mud", () => {
    expect(markKind(base)).toBeNull();
    expect(markKind({ ...base, braking: true })).toBe("skid");
    expect(markKind({ ...base, lateral: 8 })).toBe("skid");
    expect(markKind({ ...base, sinceLanding: 0.1 })).toBe("skid");
    expect(markKind({ ...base, muddy: true })).toBe("mud");
    expect(markKind({ ...base, speed: 1, braking: true })).toBeNull();
  });
});
