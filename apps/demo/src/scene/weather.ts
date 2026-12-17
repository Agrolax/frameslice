/**
 * The weather, on its own clock, apart from the time of day.
 *
 * Ported from Bruno Simon's folio-2025 (MIT), sources/Game/Weather.js: the
 * same properties (temperature, humidity, electric field, clouds, wind), his
 * formulas for rain and snow from them, his lightning odds
 * (Lightnings.js hitChances), and his override that eases every property
 * towards fixed values when a weather is picked by hand.
 *
 * Ours: his properties follow a noise of the day's progress, so the weather
 * goes with the time of day and can take a long while to show a storm. Here
 * they follow a script of keyframes over WEATHER_LENGTH seconds instead, on a
 * clock of their own, so the whole round (clear, a hot dry sandstorm, clear,
 * clouds, rain, a thunderstorm, clearing, a cold snap with snow, clear again)
 * shows in about six minutes, and a viewer sees every weather and a whole day
 * (four minutes) inside ten.
 *
 * Ours too: a sixth property, dust, for the sandstorm (hot, dry, windy, the
 * air full of sand). Bruno's weather has no sandstorm.
 *
 * No Three.js here: plain numbers, tested in Node.
 */

export interface WeatherValues {
  /** Degrees Celsius. */
  temperature: number;
  /** 0..1 */
  humidity: number;
  /** -1..1 */
  electricField: number;
  /** -1..1, below 0 is a clear sky. */
  clouds: number;
  /** 0..1 */
  wind: number;
  /** 0..1, sand in the air (ours). */
  dust: number;
}

export interface WeatherState extends WeatherValues {
  /** 0..1, his formula from humidity and clouds. */
  rain: number;
  /** -1..1, his formula: rain that freezes; below 0 is melting. */
  snow: number;
  /** Chance of a strike in each second, his formula. */
  lightning: number;
}

export const WEATHER_NAMES = [
  "auto",
  "clear",
  "rain",
  "storm",
  "snow",
  "sandstorm",
] as const;
export type WeatherName = (typeof WEATHER_NAMES)[number];

/** One round of the scripted weather, in seconds. */
export const WEATHER_LENGTH = 370;

const CLEAR: WeatherValues = {
  temperature: 20,
  humidity: 0.4,
  electricField: 0,
  clouds: -0.6,
  wind: 0.3,
  dust: 0,
};
const CLOUDY: WeatherValues = {
  temperature: 16,
  humidity: 0.62,
  electricField: 0.1,
  clouds: 0.55,
  wind: 0.55,
  dust: 0,
};
const RAIN: WeatherValues = {
  temperature: 13,
  humidity: 0.92,
  electricField: 0.15,
  clouds: 0.9,
  wind: 0.6,
  dust: 0,
};
const STORM: WeatherValues = {
  temperature: 12,
  humidity: 1,
  electricField: 0.9,
  clouds: 1,
  wind: 0.95,
  dust: 0,
};
const SNOW: WeatherValues = {
  temperature: -6,
  humidity: 0.95,
  electricField: 0,
  clouds: 0.95,
  wind: 0.35,
  dust: 0,
};
const SANDSTORM: WeatherValues = {
  temperature: 34,
  humidity: 0.1,
  electricField: 0.05,
  clouds: 0.1,
  wind: 1,
  dust: 1,
};
const HOT: WeatherValues = {
  temperature: 30,
  humidity: 0.2,
  electricField: 0,
  clouds: -0.3,
  wind: 0.7,
  dust: 0.25,
};

/** The values the Weather control eases towards (his override.start). */
export const PRESETS: Readonly<
  Record<Exclude<WeatherName, "auto">, WeatherValues>
> = {
  clear: CLEAR,
  rain: RAIN,
  storm: STORM,
  snow: SNOW,
  sandstorm: SANDSTORM,
};

/** Keyframes over one round: [seconds, values]. Values hold, then blend to the next. */
const SCRIPT: [number, WeatherValues][] = [
  [0, CLEAR],
  [40, CLEAR],
  [50, HOT],
  [60, SANDSTORM],
  [95, SANDSTORM],
  [110, CLEAR],
  [125, CLEAR],
  [145, CLOUDY],
  [160, RAIN],
  [195, RAIN],
  [210, STORM],
  [255, STORM],
  [275, CLOUDY],
  [285, { ...CLOUDY, temperature: -2 }],
  [298, SNOW],
  [332, SNOW],
  [350, { ...CLEAR, temperature: 6 }],
  [WEATHER_LENGTH, CLEAR],
];

const KEYS = [
  "temperature",
  "humidity",
  "electricField",
  "clouds",
  "wind",
  "dust",
] as const;

export function remapClamp(
  x: number,
  a: number,
  b: number,
  c: number,
  d: number,
): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return c + (d - c) * t;
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

/** The scripted values at a time in the round (seconds, any number). */
export function scripted(
  time: number,
  out: WeatherValues = { ...CLEAR },
): WeatherValues {
  const t = ((time % WEATHER_LENGTH) + WEATHER_LENGTH) % WEATHER_LENGTH;
  let i = 0;
  while (i < SCRIPT.length - 2 && t >= SCRIPT[i + 1]![0]) i++;
  const [t0, a] = SCRIPT[i]!;
  const [t1, b] = SCRIPT[i + 1]!;
  const k = smooth(
    t1 > t0 ? Math.min(1, Math.max(0, (t - t0) / (t1 - t0))) : 0,
  );
  for (const key of KEYS) out[key] = a[key] + (b[key] - a[key]) * k;
  return out;
}

/** His derived properties: rain, snow and the lightning odds (Weather.js, Lightnings.js). */
export function derive(v: WeatherValues, out: WeatherState): WeatherState {
  for (const key of KEYS) out[key] = v[key];
  out.rain =
    remapClamp(v.humidity, 0.65, 1, 0, 1) * remapClamp(v.clouds, 0, 1, 0, 1);
  const rainRatio = remapClamp(out.rain, 0.05, 0.3, 0, 1);
  const freezeRatio = remapClamp(v.temperature, 0, -5, 0, 1);
  const meltRatio = remapClamp(v.temperature, 0, 10, 0, -1);
  out.snow = rainRatio * freezeRatio + meltRatio;
  out.lightning =
    Math.max(0, v.clouds) * Math.max(0, v.electricField) * v.humidity;
  return out;
}

/** A short plain name for what the sky is doing. */
export function weatherLabel(
  s: WeatherState,
): "clear" | "cloudy" | "rain" | "storm" | "snow" | "sandstorm" {
  if (s.dust > 0.45) return "sandstorm";
  if (s.snow > 0.3 && s.rain > 0.1) return "snow";
  if (s.lightning > 0.3) return "storm";
  if (s.rain > 0.15) return "rain";
  if (s.clouds > 0.3) return "cloudy";
  return "clear";
}

export class WeatherClock {
  /** Seconds into the round. The script keeps its place while a weather is picked by hand. */
  time = 0;
  /** What the Weather control picked; 'auto' follows the script. */
  mode: WeatherName = "auto";
  readonly state: WeatherState = derive(CLEAR, {
    ...CLEAR,
    rain: 0,
    snow: 0,
    lightning: 0,
  });
  /** Where a change of mode starts from, and how far the blend has gone (his override strength). */
  private readonly from: WeatherValues = { ...CLEAR };
  private blend = 1;
  private readonly goal: WeatherValues = { ...CLEAR };
  private readonly mixed: WeatherValues = { ...CLEAR };

  /** Seconds a change of weather takes to settle (his override default is five). */
  static readonly EASE = 5;

  constructor(start = 0) {
    this.time = start;
    this.advance(0);
  }

  /** Picks a weather, or 'auto' to go back to the script. Eases over EASE seconds unless instant. */
  set(mode: WeatherName, instant = false): void {
    Object.assign(this.from, this.mixed);
    this.mode = mode;
    this.blend = instant ? 1 : 0;
    this.advance(0);
  }

  advance(dt: number): WeatherState {
    const step = Math.max(0, dt);
    if (this.mode === "auto") this.time = (this.time + step) % WEATHER_LENGTH;
    if (this.mode === "auto") scripted(this.time, this.goal);
    else Object.assign(this.goal, PRESETS[this.mode]);
    this.blend = Math.min(1, this.blend + step / WeatherClock.EASE);
    const k = smooth(this.blend);
    for (const key of KEYS)
      this.mixed[key] = this.from[key] + (this.goal[key] - this.from[key]) * k;
    return derive(this.mixed, this.state);
  }

  get label(): ReturnType<typeof weatherLabel> {
    return weatherLabel(this.state);
  }
}
