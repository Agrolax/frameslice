/**
 * The world's job table with no Three.js import, so the benchmark (Node) and
 * the simulated mode (no GPU) schedule exactly the same jobs as the scene.
 *
 * Eight jobs do CPU work that ends in a buffer upload (terrain chunks, props,
 * grass tiles, dust, weather, landmarks, skid marks, snow), one feeds the
 * sound (engine pitch, wind, rain, thunder; it waits while sound is off), five are GPU
 * passes (wheel tracks, sky panorama, minimap, bloom, photo),
 * and "draw" renders the frame and is mandatory.
 */
export const JOB_NAMES = [
  "terrain",
  "props",
  "grass",
  "tracks",
  "dust",
  "sky",
  "minimap",
  "bloom",
  "weather",
  "landmarks",
  "decals",
  "seasons",
  "photo",
  "audio",
] as const;
export type JobName = (typeof JOB_NAMES)[number];

/** Display colours shared by the dashboard Gantt and the docs. */
export const JOB_COLORS: Readonly<Record<JobName | "draw", string>> = {
  terrain: "#c08a52",
  props: "#5f9a45",
  grass: "#a9c95a",
  tracks: "#9c6b3f",
  dust: "#d8b98a",
  sky: "#6fa8dc",
  minimap: "#b07fc9",
  bloom: "#e5a63a",
  weather: "#5b7fa6",
  landmarks: "#d0614a",
  decals: "#6b5a4a",
  seasons: "#e08b3c",
  photo: "#4fb3a9",
  audio: "#8fb8d8",
  draw: "#8a8378",
};

/** First cost guesses (ms) at pressure 1, before any measurement. */
export const JOB_COST_HINTS: Readonly<Record<JobName | "draw", number>> = {
  terrain: 3,
  props: 1.5,
  grass: 1,
  tracks: 0.4,
  dust: 0.3,
  sky: 1.5,
  minimap: 2,
  bloom: 1.5,
  weather: 0.8,
  landmarks: 0.4,
  decals: 0.3,
  seasons: 1.2,
  photo: 10,
  audio: 0.2,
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
  tracks: 3,
  dust: 3,
  sky: 2,
  minimap: 1,
  bloom: 1,
  weather: 2,
  landmarks: 4,
  decals: 2,
  seasons: 1,
  photo: 0,
  audio: 2,
};

/**
 * Jobs that only have work some of the time (a chunk or tile waiting, dust in
 * the air). In the simulated mode they get work in bursts, like driving.
 */
export const BURSTY: ReadonlySet<JobName> = new Set([
  "terrain",
  "props",
  "grass",
  "dust",
  "weather",
  "landmarks",
  "decals",
  "seasons",
  "photo",
  "audio",
]);

/** Plain names for the dashboard's lanes. */
export const JOB_LABELS: Readonly<Record<JobName | "draw", string>> = {
  terrain: "Ground chunks",
  props: "Trees and rocks",
  grass: "Grass",
  tracks: "Wheel tracks",
  dust: "Dust and fireflies",
  sky: "Sky",
  minimap: "Minimap",
  bloom: "Glow",
  weather: "Weather",
  landmarks: "Landmarks",
  decals: "Skid marks and mud",
  seasons: "Seasons and snow",
  photo: "Photo",
  audio: "Sound",
  draw: "Draw the frame",
};

/** Where each job's work happens. */
export const JOB_KIND: Readonly<Record<JobName | "draw", "CPU" | "GPU">> = {
  terrain: "CPU",
  props: "CPU",
  grass: "CPU",
  tracks: "GPU",
  dust: "CPU",
  sky: "GPU",
  minimap: "GPU",
  bloom: "GPU",
  weather: "CPU",
  landmarks: "CPU",
  decals: "CPU",
  seasons: "CPU",
  photo: "GPU",
  audio: "CPU",
  draw: "GPU",
};

/** What you see in the scene while a job is not getting turns. */
export const JOB_EFFECTS: Readonly<Record<JobName, string>> = {
  terrain:
    "new ground (and lakes) stops appearing ahead; the minimap shows gaps and the road can run off the edge of the world",
  props:
    "new ground stays bare: no trees, rocks, fences, lamps or flowers on it",
  grass:
    "the grass stops following the jeep, which drives out onto bare ground",
  tracks:
    "the jeep stops leaving tracks in the grass until the job runs again, then its whole recent path appears at once",
  dust: "dust puffs and fireflies freeze in the air",
  sky: "the clouds stop drifting and the sky stops changing with the time of day",
  minimap: "the minimap freezes and turns grey",
  bloom: "the glow around bright things freezes in place",
  weather: "rain and snow freeze in the air and no new lightning strikes begin",
  landmarks:
    "no new turbines, lighthouses, ramps or speed cameras appear, the lighthouse beam stops turning and the speed camera misses the jeep",
  decals:
    "the jeep stops leaving skid marks and mud, and its dirt stops changing",
  seasons:
    "snow stops spreading across the ground (or stops melting) and the leaves keep their colour",
  photo: "a photo you asked for waits until the frame has room for it",
  audio:
    "the engine note stops following the jeep's speed and the rain and wind hold their last level; landings and thunder play late",
};

/** Jobs the page can make heavy on purpose, and what N times heavier means for each. */
export const HEAVY_JOBS = {
  terrain:
    "builds every new ground chunk N times over (the real chunk-building code; the extra copies are thrown away)",
  grass:
    "measures the ground under every grass cell N times over (the real code; the extra results are thrown away)",
  dust: "moves the dust and fireflies in N smaller steps (the real simulation, just finer)",
  sky: "repaints the sky panorama N times over",
  minimap: "draws the top-down map N times over",
  bloom: "runs the glow passes N times over",
  weather:
    "looks up the ground under every raindrop N times over (the real code; the extra results are thrown away)",
} as const;
export type HeavyJob = keyof typeof HEAVY_JOBS;

/**
 * The jobs the simulated mode (no GPU) runs: all but the photo, which only
 * runs when asked, and the sound, which needs the real scene.
 */
export const SIM_JOB_NAMES: readonly JobName[] = JOB_NAMES.filter(
  (n) => n !== "photo" && n !== "audio",
);
