import { describe, expect, it } from "vitest";
import {
  WEATHER_LENGTH,
  WeatherClock,
  derive,
  scripted,
  weatherLabel,
} from "../../apps/demo/src/scene/weather";
import { DAY_LENGTH } from "../../apps/demo/src/scene/daycycle";

const at = (t: number) => {
  const s = derive(scripted(t), {
    temperature: 0,
    humidity: 0,
    electricField: 0,
    clouds: 0,
    wind: 0,
    dust: 0,
    rain: 0,
    snow: 0,
    lightning: 0,
  });
  return s;
};

describe("weather", () => {
  it("shows every weather within one round", () => {
    const seen = new Set<string>();
    for (let t = 0; t < WEATHER_LENGTH; t += 1) seen.add(weatherLabel(at(t)));
    expect([...seen].sort()).toEqual([
      "clear",
      "cloudy",
      "rain",
      "sandstorm",
      "snow",
      "storm",
    ]);
  });

  it("fits a whole round and a whole day in ten minutes", () => {
    expect(WEATHER_LENGTH).toBeLessThanOrEqual(600);
    expect(DAY_LENGTH).toBeLessThanOrEqual(600);
  });

  it("uses his rain and lightning formulas", () => {
    const clear = at(20);
    expect(clear.rain).toBe(0);
    expect(clear.lightning).toBe(0);
    const storm = at(230);
    expect(storm.rain).toBeCloseTo(1, 5);
    expect(storm.lightning).toBeCloseTo(0.9, 5);
    const snow = at(315);
    expect(snow.snow).toBeGreaterThan(0.9);
    const sand = at(80);
    expect(sand.dust).toBe(1);
    expect(sand.rain).toBe(0);
    expect(weatherLabel(sand)).toBe("sandstorm");
  });

  it("runs on its own clock and eases to a picked weather", () => {
    const w = new WeatherClock(0);
    w.advance(30);
    expect(w.time).toBe(30);
    w.set("storm");
    w.advance(1);
    expect(w.label).not.toBe("storm");
    w.advance(10);
    expect(w.label).toBe("storm");
    const held = w.time;
    w.advance(50);
    expect(w.time).toBe(held);
    w.set("snow", true);
    expect(w.label).toBe("snow");
    w.set("auto");
    w.advance(10);
    expect(w.time).toBe(held + 10);
  });
});
