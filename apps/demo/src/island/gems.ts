/**
 * Gem crystals: two clusters on Beacon Island, two in the Tanglewood, in
 * place of the old chests. Each is a knot of faceted crystals growing out of a
 * rock, in the chunky low-poly style of Bruno Simon's folio-2025 world
 * (made here in code; no folio asset is copied). Taken with the talk button
 * when no bot is near: the crystals lift, spin and drop into Pip's bag. The
 * glow and the lift run in the "gems" job.
 */
import { Color, ConeGeometry, CylinderGeometry, Group, Mesh, MeshStandardMaterial, type BufferGeometry } from 'three/webgpu';
import type { Hud } from './hud';
import type { Input, Player } from './player';
import { rockGeometry } from './props';
import { height, type Colliders } from './world';

/** Crystal colours per cluster, cycling: sea blue, rose, amber, violet. */
const HUES = [
  { color: 0x7fe0ee, glow: 0x2fb6d0 },
  { color: 0xf3a0c4, glow: 0xd8508a },
  { color: 0xffd27a, glow: 0xe09a2a },
  { color: 0xc2a6f2, glow: 0x8a5ad8 },
];
const ROCK = new MeshStandardMaterial({ color: 0x9c958a, roughness: 0.9, flatShading: true });
const ROCK_DARK = new MeshStandardMaterial({ color: 0x7b756c, roughness: 0.95, flatShading: true });

const part = (geo: BufferGeometry, m: MeshStandardMaterial) => {
  const x = new Mesh(geo, m);
  x.castShadow = true;
  x.receiveShadow = true;
  return x;
};

/** One crystal: a six-sided prism with a pointed tip, standing on its base. */
function crystal(r: number, h: number, m: MeshStandardMaterial): Group {
  const g = new Group();
  const body = part(new CylinderGeometry(r, r * 1.08, h, 6), m);
  body.position.y = h / 2;
  const tip = part(new ConeGeometry(r, r * 1.8, 6), m);
  tip.position.y = h + r * 0.9;
  g.add(body, tip);
  return g;
}

interface Gem {
  root: Group;
  cluster: Group;
  mat: MeshStandardMaterial;
  x: number;
  z: number;
  taken: boolean;
  t: number;
  phase: number;
}

export class Gems {
  readonly list: Gem[] = [];
  /** Gems taken so far. */
  found = 0;
  /** True when a gem is the thing the talk button would take. */
  near = false;
  onTake: ((found: number, total: number) => void) | null = null;

  constructor(
    private readonly colliders: Colliders,
    private readonly hud: Hud,
  ) {}

  /** Places a gem cluster turned by `face` and returns its group to add to an area. */
  add(x: number, z: number, face: number): Group {
    const n = this.list.length;
    const hue = HUES[n % HUES.length]!;
    const mat = new MeshStandardMaterial({
      color: hue.color,
      roughness: 0.18,
      metalness: 0.1,
      flatShading: true,
      emissive: new Color(hue.glow),
      emissiveIntensity: 0.55,
    });
    const root = new Group();
    root.position.set(x, height(x, z), z);
    root.rotation.y = face;
    // The rock it grows out of, half sunk, with a smaller stone beside it.
    const rock = part(rockGeometry(11 + n), ROCK);
    rock.scale.set(0.75, 0.55, 0.65);
    rock.position.y = 0.12;
    const pebble = part(rockGeometry(29 + n), ROCK_DARK);
    pebble.scale.setScalar(0.28);
    pebble.position.set(0.62, 0.05, 0.3);
    root.add(rock, pebble);
    // The crystals: one tall in the middle, smaller ones leaning out.
    const cluster = new Group();
    cluster.position.y = 0.3;
    const big = crystal(0.17, 0.75, mat);
    cluster.add(big);
    const ring: [number, number, number, number][] = [
      [0.2, 0.0, 0.11, 0.45],
      [-0.18, 0.12, 0.1, 0.38],
      [0.02, -0.22, 0.09, 0.32],
      [-0.08, 0.24, 0.07, 0.24],
    ];
    for (const [dx, dz, r, h] of ring) {
      const c = crystal(r, h, mat);
      c.position.set(dx, -0.04, dz);
      c.rotation.set(dz * 2.2, 0, -dx * 2.2);
      cluster.add(c);
    }
    root.add(cluster);
    this.colliders.add({ x, z, r: 0.6 });
    this.list.push({ root, cluster, mat, x, z, taken: false, t: 0, phase: n * 1.7 });
    return root;
  }

  get total(): number {
    return this.list.length;
  }

  /** Mandatory part: the prompt and the button. Runs after the talk check. */
  check(input: Input, player: Player, busy: boolean): void {
    this.near = false;
    if (busy) return;
    const p = player.pos;
    for (const g of this.list) {
      if (g.taken || !g.root.parent?.visible) continue;
      if (Math.hypot(g.x - p.x, g.z - p.z) < 1.7) {
        this.near = true;
        this.hud.prompt('Take the gem');
        if (input.took('e', 'enter', 'talk')) {
          g.taken = true;
          g.t = 0;
          this.found++;
          player.lookAt(g.x, g.z);
          this.onTake?.(this.found, this.total);
        }
        return;
      }
    }
  }

  /** The "gems" job: the soft pulse, and the lift and spin when taken. */
  animate(dt: number, t: number): void {
    for (const g of this.list) {
      if (!g.taken) {
        g.mat.emissiveIntensity = 0.45 + 0.3 * (0.5 + 0.5 * Math.sin(t * 2.2 + g.phase));
        continue;
      }
      if (g.t > 2) continue;
      g.t += dt;
      const k = Math.min(1, g.t / 0.9);
      g.cluster.position.y = 0.3 + Math.sin(k * Math.PI * 0.5) * 1.1;
      g.cluster.rotation.y = g.t * 7;
      g.mat.emissiveIntensity = 1.6;
      const s = g.t < 1.2 ? 1 + k * 0.25 : Math.max(0.01, 1.25 * (1.8 - g.t) / 0.6);
      g.cluster.scale.setScalar(s);
      g.cluster.visible = g.t < 1.8;
    }
  }
}
