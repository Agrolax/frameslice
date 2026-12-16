/**
 * Fireflies, ported from Bruno Simon's folio-2025 (MIT), World/PoleLights.js
 * setFireflies() and the emissiveOrangeRadialGradient of Materials.js: small
 * orange glowing discs (a CircleGeometry drawn as camera-facing sprites), each
 * drifting on his offset sin(t * 0.4) * 0.5, sin(t) * 0.2, sin(t * 0.3) * 0.5
 * around its spot, and growing in at night and out by day like his
 * firefliesScale. His sit five to a lamp post; ours have no posts, so they
 * hover over the ground in a tile that follows the jeep, and they are larger
 * because our camera is closer and lower.
 *
 * The spots and the clock are moved on the CPU in the "dust" job; when that
 * job is starved the fireflies freeze in the air.
 */
import { CircleGeometry, DynamicDrawUsage, InstancedBufferAttribute, Mesh, SpriteNodeMaterial, type Group, type Node } from 'three/webgpu';
import { Fn, color, hash, instanceIndex, instancedBufferAttribute, luminance, mix, renderGroup, sin, smoothstep, uniform, uv, vec3, vec4 } from 'three/tsl';
import type { World } from './terrain';

const SPAN = 70;

function rand(i: number, k: number): number {
  const x = Math.sin(i * 127.1 + k * 311.7) * 43758.5453;
  return x - Math.floor(x);
}

export class Fireflies {
  readonly mesh: Mesh;
  readonly count: number;
  private readonly spots: InstancedBufferAttribute;
  private readonly material: SpriteNodeMaterial;
  /** His elapsedScaledUniform: only advances when the job runs. */
  private readonly clock = uniform(0).setGroup(renderGroup);

  constructor(
    private readonly world: World,
    group: Group,
    night: Node<'float'>,
    count = 120,
  ) {
    this.count = count;
    this.spots = new InstancedBufferAttribute(new Float32Array(count * 3), 3);
    this.spots.setUsage(DynamicDrawUsage);
    const spot = instancedBufferAttribute(this.spots, 'vec3') as unknown as Node<'vec3'>;

    const m = new SpriteNodeMaterial({ transparent: true, depthWrite: false });
    // His emissive gradient: '#ff8641' to '#ff3e00' from the centre out, normalised by luminance, times 1.7.
    const mixed = mix(color('#ff8641'), color('#ff3e00'), uv().sub(0.5).length().mul(2));
    m.outputNode = Fn(() => vec4(mixed.div(luminance(mixed)).mul(1.7), 1))() as unknown as Node<'vec4'>;
    m.fog = false;
    const baseTime = this.clock.add(hash(instanceIndex).mul(999));
    const fly = vec3(sin(baseTime.mul(0.4)).mul(0.5), sin(baseTime).mul(0.2), sin(baseTime.mul(0.3)).mul(0.5));
    m.positionNode = spot.add(fly);
    // His firefliesScale fades over 5 s when night starts and ends; ours follows how dark it is.
    m.scaleNode = smoothstep(0.35, 0.8, night);
    this.material = m;

    this.mesh = new Mesh(new CircleGeometry(0.085, 8), m);
    this.mesh.count = count;
    this.mesh.frustumCulled = false;
    this.mesh.layers.set(1);
    group.add(this.mesh);
  }

  /** Keeps every spot within SPAN/2 of (cx, cz) and on the ground, and moves the clock: the CPU part. */
  step(dt: number, cx: number, cz: number): void {
    this.clock.value += dt;
    const a = this.spots.array as Float32Array;
    for (let i = 0; i < this.count; i++) {
      const ox = rand(i, 1) * SPAN;
      const oz = rand(i, 3) * SPAN;
      const x = cx + ((((ox - cx) % SPAN) + SPAN * 1.5) % SPAN) - SPAN / 2;
      const z = cz + ((((oz - cz) % SPAN) + SPAN * 1.5) % SPAN) - SPAN / 2;
      // His sit 1 m above the lamp's base; ours 0.6 to 1.8 m above the ground.
      a[i * 3] = x;
      a[i * 3 + 1] = Math.max(this.world.height(x, z), this.world.waterLevel(x, z)) + 0.6 + rand(i, 5) * 1.2;
      a[i * 3 + 2] = z;
    }
    this.spots.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.material.dispose();
    this.mesh.geometry.dispose();
  }
}
