/**
 * Bruno Simon's boost from folio-2025 (MIT, see THIRD_PARTY_NOTICES.md):
 * hold Shift and the jeep pulls harder and goes faster, two glowing ribbons
 * stream from its back corners, and white speed lines close in on it from the
 * edges of the screen.
 *
 * His, as written:
 * - `Trails.js`: each ribbon is an open four-sided tube of 32 rings. A 32 x 1
 *   float texture holds the last 32 positions (a new one every 0.4 m) and
 *   their alpha, which decays by 0.2 a second. The vertex shader lays each
 *   ring at its sample, turned to face along the ribbon. The colour comes
 *   from his orange, pink and deep-blue gradient, five times over-bright so
 *   the glow picks it up, shifted by a fresnel term at the tube's sides
 *   (ours is three times over-bright: five washed out under our glow).
 * - `View.js` speed lines: 30 thin triangles whose base sits just outside the
 *   screen and whose tip moves in towards the jeep's place on screen, each on
 *   its own sine, scaled by a strength eased towards 1 while boosting fast.
 * - `PhysicsVehicle.js`: the engine pulls (1 + 2 x boost) times harder and
 *   the top speed rises while boosting.
 *
 * Ours: his gradient is a canvas texture; ours is the same three colours
 * mixed in the shader (the scene can run in a worker with no canvas). The
 * ribbons start at the jeep's back corners. The top speed goes from 24 to
 * 36 m/s instead of his numbers, which are for his physics. His car's glowing
 * energy cells are part of his model; our jeep is left as it is.
 */
import {
  DataTexture,
  FloatType,
  CylinderGeometry,
  Float32BufferAttribute,
  BufferGeometry,
  Mesh,
  MeshBasicNodeMaterial,
  RGBAFormat,
  Vector2,
  Vector3,
  type Group,
  type Camera,
  type Node,
  type UniformNode,
} from 'three/webgpu';
import {
  Fn,
  attribute,
  color,
  cross,
  dot,
  float,
  mat3,
  mix,
  modelViewMatrix,
  positionGeometry,
  renderGroup,
  smoothstep,
  texture,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { alea } from './foliage';

const SUBDIVISIONS = 32;
const TEXEL = 1 / SUBDIVISIONS;
const DISTANCE_THROTTLE = 0.4;
const DECAY = 0.2;

// His Materials.js gradient: 0 orange, 0.5 pink, 1 deep blue.
const gradient = (v: Node<'float'>): Node<'vec3'> => {
  const a = color('#ffb646');
  const b = color('#ff347e');
  const c = color('#01005f');
  const t = v.clamp(0, 1);
  return mix(mix(a, b, smoothstep(0, 0.5, t)), c, smoothstep(0.5, 1, t)) as unknown as Node<'vec3'>;
};

// His getRotationMatrix: the rotation that takes u onto v.
const getRotationMatrix = Fn(([u, v]: [Node<'vec3'>, Node<'vec3'>]) => {
  const cosTheta = dot(u, v);
  const axis = cross(u, v).toVar();
  const sinTheta = axis.length();
  axis.assign(axis.normalize());
  const c = cosTheta;
  const s = sinTheta;
  const t = c.oneMinus();
  return mat3(
    t.mul(axis.x).mul(axis.x).add(c), t.mul(axis.x).mul(axis.y).sub(s.mul(axis.z)), t.mul(axis.x).mul(axis.z).add(s.mul(axis.y)),
    t.mul(axis.x).mul(axis.y).add(s.mul(axis.z)), t.mul(axis.y).mul(axis.y).add(c), t.mul(axis.y).mul(axis.z).sub(s.mul(axis.x)),
    t.mul(axis.x).mul(axis.z).sub(s.mul(axis.y)), t.mul(axis.y).mul(axis.z).add(s.mul(axis.x)), t.mul(axis.z).mul(axis.z).add(c),
  );
});

/** One of his boost ribbons. */
export class Trail {
  readonly mesh: Mesh;
  readonly position = new Vector3();
  alpha = 0;
  readonly data: Float32Array;
  private readonly dataTexture: DataTexture;
  private readonly last = new Vector3(Infinity, Infinity, Infinity);

  constructor(geometry: BufferGeometry, emissive: UniformNode<'float', number>, fresnelOffset: UniformNode<'float', number>) {
    this.data = new Float32Array(SUBDIVISIONS * 4);
    this.dataTexture = new DataTexture(this.data, SUBDIVISIONS, 1, RGBAFormat, FloatType);
    const tex = this.dataTexture;

    const material = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
    const customNormal = vec3().toVarying();
    const ratio = float(0).toVarying();
    const alpha = float(0).toVarying();

    material.positionNode = Fn(() => {
      ratio.assign(positionGeometry.z.oneMinus());
      const trailData = texture(tex, vec2(ratio, 0.5));
      const trailPosition = trailData.xyz;
      const nextPosition = texture(tex, vec2(ratio.add(TEXEL), 0.5)).xyz;
      // Ours: a hair of offset so a ribbon at rest (all samples equal) does not divide by zero.
      const direction = nextPosition.sub(trailPosition).add(vec3(0, 1e-5, 0)).normalize();
      const rotationMatrix = getRotationMatrix(direction, vec3(0, 0, -1));
      const rotatedPoint = rotationMatrix.mul(vec3(positionGeometry.x, positionGeometry.y, 0));
      customNormal.assign(modelViewMatrix.mul(vec4(rotationMatrix.mul(attribute('normal', 'vec3')), 0)).xyz);
      alpha.assign(trailData.w);
      return trailPosition.add(rotatedPoint);
    })();

    material.outputNode = Fn(() => {
      const fresnel = customNormal.dot(vec3(0, 0, 1)).abs().oneMinus();
      const v = ratio.oneMinus().sub(fresnel.oneMinus().mul(fresnelOffset));
      // His gradient texture is read top-down; v = 0 is the bottom (deep blue) of the canvas.
      const baseColor = gradient(v.oneMinus() as unknown as Node<'float'>).mul(emissive);
      return vec4(baseColor, ratio.oneMinus().mul(alpha));
    })();

    this.mesh = new Mesh(geometry, material);
    this.mesh.renderOrder = 1;
    this.mesh.frustumCulled = false;
    this.mesh.layers.set(1);
  }

  /** His Trails.update for one item. */
  update(dt: number): void {
    const d = this.data;
    // Ours: his car starts at the origin, ours anywhere. On the first update (or after a jump)
    // every sample starts where the ribbon is, so no segment stretches back to (0, 0, 0).
    if (!Number.isFinite(this.last.x) || this.last.distanceTo(this.position) > 20) {
      for (let i = 0; i < SUBDIVISIONS; i++) d.set([this.position.x, this.position.y, this.position.z, 0], i * 4);
      this.last.copy(this.position);
    }
    if (this.last.distanceTo(this.position) > DISTANCE_THROTTLE) {
      d.copyWithin(4, 0, (SUBDIVISIONS - 1) * 4);
      this.last.copy(this.position);
    }
    for (let i = SUBDIVISIONS - 1; i >= 0; i--) d[i * 4 + 3] = Math.max(d[i * 4 + 3]! - dt * DECAY, 0);
    d[0] = this.position.x;
    d[1] = this.position.y;
    d[2] = this.position.z;
    d[3] = this.alpha;
    this.dataTexture.needsUpdate = true;
  }

  dispose(): void {
    (this.mesh.material as MeshBasicNodeMaterial).dispose();
    this.dataTexture.dispose();
  }
}

/** His speed lines: 30 white slivers from the screen edge towards the jeep. */
export class SpeedLines {
  readonly mesh: Mesh;
  strength = 0;
  readonly smoothedStrength = uniform(0).setGroup(renderGroup);
  readonly clipSpaceTarget = uniform(new Vector3()).setGroup(renderGroup);
  readonly time = uniform(0).setGroup(renderGroup);
  readonly speed = uniform(12);
  private readonly material: MeshBasicNodeMaterial;

  constructor() {
    const rng = alea('speedLines');
    const linesCount = 30;
    const positionArray = new Float32Array(linesCount * 9);
    const timeRandomness = new Float32Array(linesCount * 3);
    const distanceArray = new Float32Array(linesCount * 3);
    const tipness = new Float32Array(linesCount * 3);
    const maxDistance = Math.hypot(1, 1);
    const origin = new Vector2();
    for (let i = 0; i < linesCount; i++) {
      const middle = new Vector2(0, 1).rotateAround(origin, Math.PI * 2 * rng());
      const thickness = rng() * 0.01 + 0.002;
      const left = middle.clone().rotateAround(origin, thickness).multiplyScalar(maxDistance);
      const right = middle.clone().rotateAround(origin, -thickness).multiplyScalar(maxDistance);
      middle.multiplyScalar(maxDistance);
      positionArray.set([left.x, left.y, 0, middle.x, middle.y, 0, right.x, right.y, 0], i * 9);
      timeRandomness.set([i, i, i], i * 3);
      const distance = rng() * 0.4 + 0.4;
      distanceArray.set([distance, distance, distance], i * 3);
      tipness.set([0, 1, 0], i * 3);
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(positionArray, 3));
    geometry.setAttribute('timeRandomness', new Float32BufferAttribute(timeRandomness, 1));
    geometry.setAttribute('distance', new Float32BufferAttribute(distanceArray, 1));
    geometry.setAttribute('tipness', new Float32BufferAttribute(tipness, 1));

    const m = new MeshBasicNodeMaterial({ depthWrite: false, depthTest: false });
    m.vertexNode = Fn(() => {
      const osc = this.time.mul(this.speed).add(attribute('timeRandomness', 'float')).sin().div(2).add(0.5);
      const p = mix(
        positionGeometry.xy,
        this.clipSpaceTarget.xy,
        attribute('tipness', 'float').mul(osc).mul(attribute('distance', 'float')).mul(this.smoothedStrength),
      );
      return vec4(p, 0, 1);
    })();
    m.outputNode = vec4(1);
    this.material = m;
    this.mesh = new Mesh(geometry, m);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 10;
    // Main view only (the minimap camera does not see layer 1).
    this.mesh.layers.set(1);
  }

  /** His View.update: project the jeep, ease the strength. */
  update(dt: number, time: number, target: Vector3, camera: Camera): void {
    this.clipSpaceTarget.value.copy(target).project(camera);
    const k = Math.min(1, dt * 2);
    this.smoothedStrength.value += (this.strength - this.smoothedStrength.value) * k;
    this.time.value = time;
    // Nothing to draw at rest: the slivers would sit at the screen edge.
    this.mesh.visible = this.smoothedStrength.value > 0.002;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}

export class Boost {
  readonly left: Trail;
  readonly right: Trail;
  readonly speedLines = new SpeedLines();
  private readonly geometry: CylinderGeometry;
  // His 5 is for his tone mapping and glow; 3 keeps his orange-pink visible under ours.
  readonly emissiveMultiplier = uniform(3);
  readonly fresnelOffset = uniform(0.25);

  constructor(group: Group) {
    // His Trails.setGeometry.
    this.geometry = new CylinderGeometry(0.1, 0.1, 1, 4, SUBDIVISIONS, true);
    this.geometry.rotateY(Math.PI * 0.25);
    this.geometry.rotateX(-Math.PI * 0.5);
    this.geometry.translate(0, 0, 0.5);
    this.geometry.deleteAttribute('uv');
    this.left = new Trail(this.geometry, this.emissiveMultiplier, this.fresnelOffset);
    this.right = new Trail(this.geometry, this.emissiveMultiplier, this.fresnelOffset);
    group.add(this.left.mesh, this.right.mesh, this.speedLines.mesh);
  }

  dispose(): void {
    for (const m of [this.left.mesh, this.right.mesh, this.speedLines.mesh]) m.removeFromParent();
    this.left.dispose();
    this.right.dispose();
    this.speedLines.dispose();
    this.geometry.dispose();
  }
}
