/**
 * Treasure chests: two on Beacon Island, two in the Tanglewood. Each holds a
 * shiny bolt. Opened with the talk button when no bot is near. The lid swing
 * and the bolt popping out run in the "chests" job.
 */
import { BoxGeometry, CylinderGeometry, Group, Mesh, MeshStandardMaterial, type BufferGeometry } from 'three/webgpu';
import type { Hud } from './hud';
import type { Input, Player } from './player';
import { height, type Colliders } from './world';

const WOODEN = new MeshStandardMaterial({ color: 0xa8683a, roughness: 0.8 });
const WOOD_DARK = new MeshStandardMaterial({ color: 0x7a4a2a, roughness: 0.85 });
const BAND = new MeshStandardMaterial({ color: 0x4d4640, roughness: 0.5 });
const BRASS = new MeshStandardMaterial({ color: 0xe0b44a, roughness: 0.35 });
const STEEL = new MeshStandardMaterial({ color: 0xc9ced6, roughness: 0.3 });

const part = (geo: BufferGeometry, m: MeshStandardMaterial) => {
  const x = new Mesh(geo, m);
  x.castShadow = true;
  return x;
};

interface Chest {
  root: Group;
  lid: Group;
  bolt: Group;
  x: number;
  z: number;
  open: boolean;
  t: number;
}

/** A hex bolt with a short threaded shaft. */
function makeBolt(): Group {
  const g = new Group();
  const head = part(new CylinderGeometry(0.17, 0.17, 0.1, 6), STEEL);
  head.position.y = 0.3;
  const shaft = part(new CylinderGeometry(0.06, 0.06, 0.3, 8), STEEL);
  shaft.position.y = 0.12;
  g.add(head, shaft);
  for (let i = 0; i < 4; i++) {
    const thread = part(new CylinderGeometry(0.075, 0.075, 0.025, 8), STEEL);
    thread.position.y = 0.02 + i * 0.06;
    g.add(thread);
  }
  g.visible = false;
  return g;
}

function makeChest(): { root: Group; lid: Group } {
  const root = new Group();
  const base = part(new BoxGeometry(0.95, 0.48, 0.62), WOODEN);
  base.position.y = 0.26;
  const plinth = part(new BoxGeometry(1.0, 0.06, 0.66), WOOD_DARK);
  plinth.position.y = 0.03;
  root.add(base, plinth);
  for (const x of [-0.33, 0.33]) {
    const band = part(new BoxGeometry(0.08, 0.5, 0.66), BAND);
    band.position.set(x, 0.26, 0);
    root.add(band);
  }
  // The lid hinges at the back edge.
  const lid = new Group();
  lid.position.set(0, 0.5, -0.31);
  const top = part(new CylinderGeometry(0.31, 0.31, 0.95, 14, 1, false, 0, Math.PI), WOODEN);
  top.rotation.z = Math.PI / 2;
  top.position.z = 0.31;
  lid.add(top);
  for (const x of [-0.33, 0.33]) {
    const band = part(new CylinderGeometry(0.325, 0.325, 0.08, 14, 1, false, 0, Math.PI), BAND);
    band.rotation.z = Math.PI / 2;
    band.position.set(x, 0, 0.31);
    lid.add(band);
  }
  const lock = part(new BoxGeometry(0.16, 0.2, 0.05), BRASS);
  lock.position.set(0, 0.02, 0.63);
  lid.add(lock);
  root.add(lid);
  return { root, lid };
}

export class Chests {
  readonly list: Chest[] = [];
  /** Bolts found so far. */
  found = 0;
  /** True when a chest is the thing the talk button would open. */
  near = false;
  onOpen: ((found: number, total: number) => void) | null = null;

  constructor(
    private readonly colliders: Colliders,
    private readonly hud: Hud,
  ) {}

  /** Places a chest facing `face` and returns its group to add to an area. */
  add(x: number, z: number, face: number): Group {
    const { root, lid } = makeChest();
    const bolt = makeBolt();
    root.add(bolt);
    root.position.set(x, height(x, z), z);
    root.rotation.y = face;
    this.colliders.add({ x, z, r: 0.55 });
    this.list.push({ root, lid, bolt, x, z, open: false, t: 0 });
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
    for (const c of this.list) {
      if (c.open || !c.root.parent?.visible) continue;
      if (Math.hypot(c.x - p.x, c.z - p.z) < 1.7) {
        this.near = true;
        this.hud.prompt('Open the chest');
        if (input.took('e', 'enter', 'talk')) {
          c.open = true;
          c.t = 0;
          this.found++;
          player.lookAt(c.x, c.z);
          this.onOpen?.(this.found, this.total);
        }
        return;
      }
    }
  }

  /** The "chests" job: lid swing and the bolt popping out. */
  animate(dt: number, t: number): void {
    for (const c of this.list) {
      if (!c.open) {
        // A little wiggle so they read as something to open.
        c.lid.rotation.x = Math.max(0, Math.sin(t * 3 + c.x)) * 0.04;
        continue;
      }
      if (c.t > 4) continue;
      c.t += dt;
      const k = Math.min(1, c.t / 0.5);
      c.lid.rotation.x = -1.95 * (1 - (1 - k) * (1 - k) * (1 - k));
      c.bolt.visible = c.t < 3.2;
      const r = Math.min(1, c.t / 0.8);
      c.bolt.position.y = 0.4 + Math.sin(r * Math.PI * 0.5) * 0.9;
      c.bolt.rotation.y = c.t * 6;
      c.bolt.scale.setScalar(c.t < 2.6 ? 1.6 : Math.max(0.01, 1.6 * (3.2 - c.t) / 0.6));
    }
  }
}
