/**
 * What the weather looks like: rain and snow lines, and lightning strikes.
 *
 * Ported from Bruno Simon's folio-2025 (MIT):
 * - World/RainLines.js: thin quads that fall in a looping square around the
 *   view, his incline from the wind (ours leans along the wind the grass shows), his length and speed for rain
 *   and for snow, and his visible ratio (rain squared).
 * - World/Lightnings.js: rising "anticipation" sparks for a few seconds, then
 *   a camera-facing arc (Geometries/LineGeometry.js) that drifts out and thins,
 *   and a burst of sparks, his two colours and his odds of a strike each second.
 *
 * Ours:
 * - His drops land on a flat floor (y = 0). Our world is hills, so the CPU
 *   looks up the ground under every drop and the drop stops there. That lookup
 *   is the "weather" job's work: when the scheduler holds the job back, the
 *   rain freezes in the air, like the fireflies.
 * - He makes new meshes and materials for each strike; we keep a pool of three
 *   strikes made once, so a strike never compiles a shader mid-drive.
 * - Strikes are bigger (our camera is further away), land ahead of the jeep,
 *   and light up the sky for a moment (the flash is ours).
 * - No thunder sound: the demo has no audio.
 */
import {
  AdditiveBlending,
  BufferGeometry,
  DoubleSide,
  DynamicDrawUsage,
  Float32BufferAttribute,
  InstancedBufferAttribute,
  Mesh,
  MeshBasicNodeMaterial,
  PlaneGeometry,
  SpriteNodeMaterial,
  Uint16BufferAttribute,
  Vector3,
  type Group,
  type Node,
} from "three/webgpu";
import {
  Fn,
  attribute,
  cameraPosition,
  cameraProjectionMatrix,
  cameraViewMatrix,
  color,
  cross,
  float,
  floor,
  fract,
  instancedBufferAttribute,
  luminance,
  min,
  mix,
  modelWorldMatrix,
  mul,
  positionGeometry,
  positionWorld,
  renderGroup,
  step,
  uniform,
  vec2,
  vec3,
  vec4,
  vertexIndex,
} from "three/tsl";
import { alea } from "./foliage";
import type { World } from "./terrain";
import { remapClamp, type WeatherState } from "./weather";

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

// ---------------------------------------------------------------- rain

/** Side of the square the drops loop in, metres (his: the view's optimal area). */
const RAIN_SIZE = 52;
/** Drops (his 2^11 over a smaller area; ours twice that for the same density). */
const RAIN_COUNT = 4096;
/** Drops whose ground is looked up again each time the job runs, per unit of load. */
const RAIN_SLICE = RAIN_COUNT / 8;

export class RainLines {
  readonly mesh: Mesh;
  /** His 0.015 m; ours wider, as our camera sits further back. */
  readonly thickness = uniform(0.022);
  readonly elevation = uniform(20);
  readonly incline = uniform(0.2);
  readonly length = uniform(2);
  readonly localTime = uniform(0).setGroup(renderGroup);
  readonly visibleRatio = uniform(0);
  /** 1 for snow: lighter, rounder flakes. */
  readonly snowy = uniform(0);
  /** 1 in a sandstorm (ours): low, fast, nearly flat streaks of sand. */
  readonly sandy = uniform(0);
  speed = 0.25;
  private readonly drops: InstancedBufferAttribute;
  private readonly cellX = new Float64Array(RAIN_COUNT).fill(Number.NaN);
  private readonly cellZ = new Float64Array(RAIN_COUNT).fill(Number.NaN);
  private next = 0;
  /** Ground look-ups in the last run, for the inspector. */
  lookups = 0;

  constructor(
    private readonly world: World,
    group: Group,
    tint: Node<"vec3">,
    /** Which way the wind blows on the ground (Wind.direction), shared with the grass and trees. */
    private readonly windDir: Node<"vec2">,
  ) {
    // His geometry: four corners with an offset (x across, y along the line).
    const g = new BufferGeometry();
    g.setAttribute(
      "position",
      new Float32BufferAttribute(new Float32Array(12), 3),
    );
    g.setAttribute(
      "corner",
      new Float32BufferAttribute([1, 1, 1, 0, 0, 0, 0, 1], 2),
    );
    g.setIndex(new Uint16BufferAttribute([0, 3, 2, 2, 1, 0], 1));

    // Per drop: x, ground height, z, random (his random per line).
    const r = alea("rain");
    const a = new Float32Array(RAIN_COUNT * 4);
    for (let i = 0; i < RAIN_COUNT; i++) {
      a[i * 4] = r();
      a[i * 4 + 2] = r();
      a[i * 4 + 3] = r();
    }
    this.drops = new InstancedBufferAttribute(a, 4);
    this.drops.setUsage(DynamicDrawUsage);
    // The CPU keeps the square spots apart from the world spots it writes.
    this.home = a.slice();

    const drop = instancedBufferAttribute(
      this.drops,
      "vec4",
    ) as unknown as Node<"vec4">;
    // Both sides: his camera always sees the same face; ours drives in every direction.
    const m = new MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
    });
    m.fog = true;
    m.positionNode = Fn(() => {
      const offset = attribute<"vec2">("corner", "vec2");
      const random = drop.w;
      const p = vec3(drop.x, 0, drop.z).toVar();
      // Snow flakes are wider than rain lines so they read at our distance (ours).
      const thick = mix(
        mix(this.thickness, float(0.12), this.snowy),
        float(0.06),
        this.sandy,
      );
      // Hidden drops get no width at all (his move them 99 m up, which our low camera would see).
      const visible = step(this.visibleRatio, fract(random.mul(99))).oneMinus();
      // His elevation: from the top, the bottom end trails by the length, clamped to the ground.
      const progress = this.localTime.add(random).mod(1);
      const y = this.elevation.add(this.length).toVar();
      y.subAssign(this.length.mul(offset.y.oneMinus()));
      y.subAssign(progress.mul(this.elevation.add(this.length)));
      y.assign(y.clamp(0, this.elevation));
      // His incline from the wind. His tangent is a fixed diagonal, which suits
      // his fixed camera; ours turns with the jeep, so the drops lean with the
      // wind that moves the grass and trees. His wind gusts travel along
      // -Wind.direction (the noise is read at p + direction x time), so that is
      // downwind: a drop falls downwind, and the higher part of it sits upwind.
      const down = this.windDir.normalize().negate();
      p.xz.addAssign(down.mul(y.mul(this.incline).mul(-1)));
      p.y.assign(y.add(drop.y));
      // The line's width is turned square to the view, so a drop seen end-on
      // along the wind is still a line (his tangent only faced his own camera).
      const along = vec3(
        down.x.mul(this.incline).mul(-1),
        1,
        down.y.mul(this.incline).mul(-1),
      ).normalize();
      const toCamera = cameraPosition.sub(p);
      const across = cross(along, toCamera).toVar();
      across.addAssign(vec3(1e-4, 0, 0));
      p.addAssign(across.normalize().mul(offset.x.mul(thick).mul(visible)));
      return p;
    })() as unknown as Node<"vec3">;
    m.colorNode = mix(
      mix(tint, vec3(1, 1, 1), this.snowy.mul(0.7)),
      vec3(0.62, 0.43, 0.24),
      this.sandy,
    ) as unknown as Node<"vec3">;
    m.opacityNode = mix(
      mix(float(0.6), float(0.95), this.snowy),
      float(0.5),
      this.sandy,
    ) as unknown as Node<"float">;
    this.material = m;

    this.mesh = new Mesh(g, m);
    this.mesh.count = RAIN_COUNT;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    this.mesh.layers.set(1);
    this.mesh.visible = false;
    group.add(this.mesh);
  }

  private readonly home: Float32Array;
  private readonly material: MeshBasicNodeMaterial;

  /** His update: the weather sets how much rain or snow there is and how it falls. */
  apply(w: WeatherState, dt: number): void {
    const snowRatio = 1 - Math.pow(1 - Math.max(w.snow, 0), 4);
    // Ours: in a sandstorm the same lines carry sand, low and nearly flat in the wind.
    const sand = remapClamp(w.dust, 0.15, 0.8, 0, 1);
    this.visibleRatio.value = Math.max(Math.pow(w.rain, 2), sand * 0.85);
    this.length.value = lerp(
      lerp(remapClamp(w.rain, 0, 1, 1, 3), 0.1, snowRatio),
      1.6,
      sand,
    );
    this.speed = lerp(
      lerp(remapClamp(w.rain, 0, 1, 0.2, 0.4), 0.05, snowRatio),
      0.9,
      sand,
    );
    this.incline.value = lerp(remapClamp(w.wind, 0, 1, 0.1, 0.4), 2.2, sand);
    this.elevation.value = lerp(20, 5, sand);
    this.snowy.value = snowRatio * (1 - sand);
    this.sandy.value = sand;
    this.mesh.visible = this.visibleRatio.value > 0.00001;
    if (this.mesh.visible) this.localTime.value += dt * this.speed;
  }

  get active(): boolean {
    return this.mesh.visible;
  }

  /**
   * The CPU part (ours): puts every drop in the square around (cx, cz), and looks
   * up the ground under drops that moved to a new spot, plus a rolling slice of
   * the rest (chunks and lakes change under a drop as the world streams in).
   */
  place(cx: number, cz: number, load: number): void {
    const a = this.drops.array as Float32Array;
    const h = this.home;
    let looked = 0;
    const slice = Math.min(RAIN_COUNT * load, RAIN_SLICE * load);
    const refreshFrom = this.next;
    for (let i = 0; i < RAIN_COUNT; i++) {
      const hx = h[i * 4]! * RAIN_SIZE;
      const hz = h[i * 4 + 2]! * RAIN_SIZE;
      // His loop: the drop's spot moved by whole squares to sit around the view (exact between
      // wraps, so a drop that has not wrapped keeps the ground it has).
      const x = hx + RAIN_SIZE * Math.round((cx - hx) / RAIN_SIZE);
      const z = hz + RAIN_SIZE * Math.round((cz - hz) / RAIN_SIZE);
      const due = (i - refreshFrom + RAIN_COUNT) % RAIN_COUNT < slice;
      if (due || x !== this.cellX[i] || z !== this.cellZ[i]) {
        a[i * 4 + 1] = Math.max(
          this.world.height(x, z),
          this.world.waterLevel(x, z),
        );
        this.cellX[i] = x;
        this.cellZ[i] = z;
        looked++;
      }
      a[i * 4] = x;
      a[i * 4 + 2] = z;
    }
    // Heavy setting: the whole look-up again, as many times as asked (real work, same result).
    for (let k = RAIN_SLICE * load; k > RAIN_COUNT; k -= RAIN_COUNT) {
      for (let i = 0; i < RAIN_COUNT; i++)
        a[i * 4 + 1] = Math.max(
          this.world.height(a[i * 4]!, a[i * 4 + 2]!),
          this.world.waterLevel(a[i * 4]!, a[i * 4 + 2]!),
        );
      looked += RAIN_COUNT;
    }
    this.next = (this.next + RAIN_SLICE) % RAIN_COUNT;
    this.lookups = looked;
    this.drops.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}

// ---------------------------------------------------------------- lightning

/** His Geometries/LineGeometry.js: two vertices per point, with the direction to the next and the ratio along. */
function lineGeometry(points: Vector3[]): BufferGeometry {
  const count = points.length;
  const positions = new Float32Array(count * 6);
  const directions = new Float32Array(count * 6);
  const ratios = new Float32Array(count * 2);
  const indices = new Uint16Array((count - 1) * 6);
  const d = new Vector3();
  for (let i = 0; i < count; i++) {
    const p = points[i]!;
    const n = points[Math.min(i + 1, count - 1)]!;
    d.copy(n).sub(p).normalize();
    for (let k = 0; k < 2; k++) {
      positions.set([p.x, p.y, p.z], i * 6 + k * 3);
      directions.set([d.x, d.y, d.z], i * 6 + k * 3);
      ratios[i * 2 + k] = i / (count - 1);
    }
    if (i < count - 1)
      indices.set(
        [i * 2 + 2, i * 2, i * 2 + 1, i * 2 + 1, i * 2 + 3, i * 2 + 2],
        i * 6,
      );
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new Float32BufferAttribute(positions, 3));
  g.setAttribute("direction", new Float32BufferAttribute(directions, 3));
  g.setAttribute("ratio", new Float32BufferAttribute(ratios, 1));
  g.setIndex(new Uint16BufferAttribute(indices, 1));
  return g;
}

/** His timings, in seconds. */
const ANTICIPATION = 5;
const ARC = 3;
const EXPLOSION = 4;
/** Ours: his sizes times this, for our further camera. */
const SCALE = 2.4;

interface Strike {
  start: { value: number };
  /** When the strike began, on the effect clock; NaN when the slot is free. */
  began: number;
  /** Has the arc fired (and the flash been given)? */
  fired: boolean;
  anticipation: Mesh;
  arc: Mesh;
  explosion: Mesh;
  centre: { value: Vector3 };
}

export class Lightnings {
  /** His clock (elapsedScaledUniform), moved by the weather job. */
  readonly clock = uniform(0).setGroup(renderGroup);
  readonly colorA = uniform(color("#ff4c00"));
  readonly colorB = uniform(color("#5180ff"));
  readonly intensity = uniform(3);
  /** Ours: 1 at a strike, fading out; lights the sky and the ground. */
  flash = 0;
  /** Strikes started so far. */
  strikes = 0;
  private second = -1;
  private readonly pool: Strike[] = [];
  private readonly disposables: { dispose(): void }[] = [];

  constructor(
    private readonly world: World,
    private readonly group: Group,
  ) {
    const rng = alea("lightning");
    // Anticipation sparks (his 32 around a 3 m disc, rising 1.5 m).
    const antic = new Float32Array(32 * 4);
    for (let i = 0; i < 32; i++) {
      const angle = Math.PI * 2 * rng();
      const radius = rng() * 3 * SCALE;
      antic.set(
        [
          Math.sin(angle) * radius,
          -rng(),
          Math.cos(angle) * radius,
          rng() * 0.75 + 0.25,
        ],
        i * 4,
      );
    }
    // Explosion sparks (his 128 in a half sphere).
    const boom = new Float32Array(128 * 4);
    for (let i = 0; i < 128; i++) {
      const rad = rng();
      const phi = rng() * 0.5 * Math.PI;
      const theta = rng() * Math.PI * 2;
      boom.set(
        [
          rad * Math.sin(phi) * Math.sin(theta),
          rad * Math.cos(phi),
          rad * Math.sin(phi) * Math.cos(theta),
          rng() * 0.75 + 0.25,
        ],
        i * 4,
      );
    }
    const anticAttr = new InstancedBufferAttribute(antic, 4);
    const boomAttr = new InstancedBufferAttribute(boom, 4);
    const quad = new PlaneGeometry(1, 1);
    // His arc: 15 jittered points, 15 m tall.
    const points: Vector3[] = [];
    for (let i = 0; i < 15; i++)
      points.push(
        new Vector3(
          (rng() - 0.5) * SCALE,
          (i * 15 * SCALE) / 14,
          (rng() - 0.5) * SCALE,
        ),
      );
    const arcGeometry = lineGeometry(points);
    this.disposables.push(quad, arcGeometry);

    const bright = (c: Node<"vec3">) => c.div(luminance(c)).mul(this.intensity);
    for (let s = 0; s < 3; s++) {
      const start = uniform(-100);
      const centre = uniform(new Vector3());
      const local = this.clock.sub(start);

      // Anticipation: sparks rise for his five seconds and shrink away in the second half.
      const a = instancedBufferAttribute(
        anticAttr,
        "vec4",
      ) as unknown as Node<"vec4">;
      const am = new SpriteNodeMaterial({
        transparent: true,
        depthWrite: false,
        blending: AdditiveBlending,
      });
      am.fog = false;
      am.colorNode = bright(this.colorB as unknown as Node<"vec3">);
      const ap = a.xyz.add(
        vec3(
          0,
          min(local.div(ANTICIPATION), 1)
            .max(0)
            .mul(1.5 * SCALE),
          0,
        ),
      );
      am.positionNode = ap as unknown as Node<"vec3">;
      am.scaleNode = a.w
        .mul(0.07 * SCALE)
        .mul(local.remapClamp(ANTICIPATION * 0.5, ANTICIPATION, 1, 0))
        .mul(ap.y.remapClamp(0, 0.2, 0, 1))
        .mul(step(0, local)) as unknown as Node<"float">;
      const anticipation = new Mesh(quad, am);
      anticipation.count = 32;

      // Arc: his camera-facing ribbon that drifts out and thins over three seconds.
      const arcT = local.sub(ANTICIPATION);
      const progress = min(arcT.div(ARC), 1).max(0);
      const arcMat = new MeshBasicNodeMaterial({
        transparent: true,
        depthWrite: false,
        side: DoubleSide,
      });
      arcMat.fog = false;
      const mixStrength = positionWorld
        .sub(centre)
        .length()
        .div(8 * SCALE)
        .min(1);
      arcMat.colorNode = bright(
        mix(this.colorA, this.colorB, mixStrength) as unknown as Node<"vec3">,
      );
      arcMat.vertexNode = Fn(() => {
        const ratio = attribute<"float">("ratio", "float");
        const tipness = step(ratio, 0.01);
        const p = positionGeometry.toVar();
        p.xz.mulAssign(
          progress.oneMinus().pow(5).oneMinus().mul(tipness.oneMinus()).add(1),
        );
        const world = modelWorldMatrix.mul(vec4(p, 1)).toVar();
        const toCamera = world.xyz.sub(cameraPosition).normalize();
        const nextWorld = modelWorldMatrix.mul(
          vec4(positionGeometry.add(attribute("direction", "vec3")), 1),
        );
        const nextDelta = nextWorld.xyz.sub(world.xyz).normalize();
        const tangent = cross(nextDelta, toCamera).normalize();
        const thickness = mul(
          float(0.1 * SCALE * 2.4),
          ratio.mul(10).min(1),
          progress.oneMinus(),
          step(0, arcT),
        );
        const side = floor(
          vertexIndex.toFloat().mul(3).sub(2).div(3).mod(2),
        ).sub(0.5);
        world.addAssign(vec4(tangent.mul(side.mul(thickness)), 0));
        return cameraProjectionMatrix.mul(cameraViewMatrix.mul(world));
      })() as unknown as Node<"vec4">;
      const arc = new Mesh(arcGeometry, arcMat);

      // Explosion: his burst out to 3 m, shrinking over four seconds.
      const boomT = local.sub(ANTICIPATION);
      const b = instancedBufferAttribute(
        boomAttr,
        "vec4",
      ) as unknown as Node<"vec4">;
      const bm = new SpriteNodeMaterial({
        transparent: true,
        depthWrite: false,
        blending: AdditiveBlending,
      });
      bm.fog = false;
      const bMix = positionWorld
        .sub(centre)
        .length()
        .div(4 * SCALE)
        .min(1);
      bm.colorNode = bright(
        mix(this.colorA, this.colorB, bMix) as unknown as Node<"vec3">,
      );
      const bp = min(boomT.div(EXPLOSION * 0.75), 1).max(0);
      const fall = min(boomT.div(EXPLOSION), 1).max(0).mul(-1);
      bm.positionNode = b.xyz
        .mul(
          bp
            .oneMinus()
            .pow(8)
            .oneMinus()
            .mul(3 * SCALE),
        )
        .add(vec3(0, fall, 0)) as unknown as Node<"vec3">;
      bm.scaleNode = b.w
        .mul(0.1 * SCALE)
        .mul(boomT.div(EXPLOSION).oneMinus().max(0))
        .mul(step(0, boomT)) as unknown as Node<"float">;
      const explosion = new Mesh(quad, bm);
      explosion.count = 128;

      for (const m of [anticipation, arc, explosion]) {
        m.frustumCulled = false;
        m.renderOrder = 2;
        m.layers.set(1);
        m.visible = false;
        group.add(m);
      }
      this.disposables.push(am, arcMat, bm);
      this.pool.push({
        start,
        began: Number.NaN,
        fired: false,
        anticipation,
        arc,
        explosion,
        centre,
      });
    }
  }

  /** Meshes to compile once at start-up (made visible for that, then hidden again). */
  get meshes(): Mesh[] {
    return this.pool.flatMap((s) => [s.anticipation, s.arc, s.explosion]);
  }

  get active(): boolean {
    return this.pool.some((s) => !Number.isNaN(s.began)) || this.flash > 0.001;
  }

  /**
   * The CPU part, run by the weather job: moves his clock, rolls his dice once a
   * second, and picks where a strike lands, on the ground ahead of the jeep.
   */
  step(
    dt: number,
    odds: number,
    x: number,
    z: number,
    fx: number,
    fz: number,
    speed = 0,
  ): void {
    this.clock.value += dt;
    const t = this.clock.value;
    this.flash = Math.max(0, this.flash - dt * 2.8);
    for (const s of this.pool) {
      if (Number.isNaN(s.began)) continue;
      const age = t - s.began;
      if (!s.fired && age >= ANTICIPATION) {
        s.fired = true;
        this.flash = 1;
      }
      if (age > ANTICIPATION + Math.max(ARC, EXPLOSION)) {
        s.began = Number.NaN;
        s.anticipation.visible = s.arc.visible = s.explosion.visible = false;
      }
    }
    const second = Math.floor(t);
    if (second === this.second) return;
    this.second = second;
    const rng = alea(`strike${second}`);
    if (rng() >= odds) return;
    const free = this.pool.find((s) => Number.isNaN(s.began));
    if (!free) return;
    // Ahead of the jeep, where the camera looks: up to 25 degrees either side, and far enough
    // out that the jeep has not passed it when the arc comes down five seconds later.
    const ang = (rng() - 0.5) * ((Math.PI * 5) / 18);
    const dist = 28 + rng() * 40 + Math.max(0, speed) * ANTICIPATION;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    const sx = x + (fx * ca - fz * sa) * dist;
    const sz = z + (fx * sa + fz * ca) * dist;
    const sy = Math.max(
      this.world.height(sx, sz),
      this.world.waterLevel(sx, sz),
    );
    free.began = t;
    free.fired = false;
    free.start.value = t;
    free.centre.value.set(sx, sy, sz);
    const yaw = rng() * Math.PI * 2;
    for (const m of [free.anticipation, free.arc, free.explosion]) {
      m.position.set(sx, sy, sz);
      m.rotation.y = yaw;
      m.visible = true;
    }
    this.strikes++;
  }

  dispose(): void {
    for (const s of this.pool)
      for (const m of [s.anticipation, s.arc, s.explosion])
        m.removeFromParent();
    for (const d of this.disposables) d.dispose();
    void this.group;
  }
}
