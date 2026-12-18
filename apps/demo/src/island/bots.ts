/**
 * The island's bots. Original designs: soft round bodies, no eyes, just two
 * eyebrows and a small mouth that carry the mood. Built from primitives so
 * there are no model files.
 */
import {
  CanvasTexture,
  CapsuleGeometry,
  Color,
  CylinderGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  SphereGeometry,
  Sprite,
  SpriteMaterial,
  TorusGeometry,
  BoxGeometry,
  ConeGeometry,
  SRGBColorSpace,
} from 'three/webgpu';

export type BotKind = 'pip' | 'lumen' | 'moss' | 'tock' | 'kettle';
export type Mood = 'happy' | 'worried' | 'curious' | 'excited';

export interface Bot {
  kind: BotKind;
  name: string;
  root: Group;
  /** The part that bobs and squashes. */
  body: Group;
  browL: Object3D;
  browR: Object3D;
  mouth: Mesh;
  mark: Sprite;
  /** Bounding radius for collisions and talking. */
  radius: number;
  /** Height of the top of the head. */
  top: number;
  extras: Record<string, Object3D>;
  mood: Mood;
  phase: number;
}

const DARK = new MeshStandardMaterial({ color: 0x2a2522, roughness: 0.6 });
const CHEEK = new MeshStandardMaterial({ color: 0xf29a8e, roughness: 0.8 });
const FOOT = new MeshStandardMaterial({ color: 0x4a4440, roughness: 0.7 });

function mat(color: number, rough = 0.55, extra: Partial<{ emissive: number; emissiveIntensity: number; transparent: boolean; opacity: number; metalness: number }> = {}) {
  const m = new MeshStandardMaterial({ color, roughness: rough, metalness: extra.metalness ?? 0 });
  if (extra.emissive !== undefined) {
    m.emissive = new Color(extra.emissive);
    m.emissiveIntensity = extra.emissiveIntensity ?? 1;
  }
  if (extra.transparent) {
    m.transparent = true;
    m.opacity = extra.opacity ?? 0.5;
  }
  return m;
}

function mesh(geo: import('three/webgpu').BufferGeometry, m: MeshStandardMaterial, shadow = true): Mesh {
  const x = new Mesh(geo, m);
  x.castShadow = shadow;
  return x;
}

/**
 * Face on the front (+z) of a body. `r` is the body radius at face height
 * and `y` the face height.
 */
function addFace(body: Group, y: number, r: number, scale = 1) {
  const brow = new BoxGeometry(0.17 * scale, 0.045 * scale, 0.05 * scale);
  const browL = new Group();
  const browR = new Group();
  const bl = mesh(brow, DARK, false);
  const br = mesh(brow, DARK, false);
  browL.add(bl);
  browR.add(br);
  const off = 0.13 * scale;
  const zf = Math.sqrt(Math.max(0, r * r - off * off)) - 0.01;
  browL.position.set(-off, y + 0.12 * scale, zf);
  browR.position.set(off, y + 0.12 * scale, zf);
  // The mouth: half a ring, a small smile.
  const mouth = mesh(new TorusGeometry(0.07 * scale, 0.018 * scale, 6, 14, Math.PI), DARK, false);
  mouth.rotation.z = Math.PI;
  mouth.position.set(0, y - 0.03 * scale, Math.sqrt(Math.max(0, r * r - 0.01)) + 0.005);
  const cheekGeo = new SphereGeometry(0.055 * scale, 10, 8);
  const cl = mesh(cheekGeo, CHEEK, false);
  const cr = mesh(cheekGeo, CHEEK, false);
  const co = 0.21 * scale;
  const cz = Math.sqrt(Math.max(0, r * r - co * co)) - 0.02;
  cl.position.set(-co, y - 0.01 * scale, cz);
  cr.position.set(co, y - 0.01 * scale, cz);
  cl.scale.set(1, 0.6, 0.4);
  cr.scale.set(1, 0.6, 0.4);
  body.add(browL, browR, mouth, cl, cr);
  return { browL, browR, mouth };
}

function feet(body: Group, spread: number, scale = 1) {
  const g = new SphereGeometry(0.12 * scale, 12, 8);
  for (const s of [-1, 1]) {
    const f = mesh(g, FOOT);
    f.scale.set(1, 0.6, 1.3);
    f.position.set(s * spread, 0.06 * scale, 0.04);
    body.add(f);
  }
}

function markTexture(text: string, bg: string): CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  g.fillStyle = bg;
  g.beginPath();
  g.arc(64, 60, 46, 0, Math.PI * 2);
  g.fill();
  g.beginPath();
  g.moveTo(52, 100);
  g.lineTo(64, 122);
  g.lineTo(76, 100);
  g.fill();
  g.fillStyle = '#2a2522';
  g.font = 'bold 64px system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, 64, 64);
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  return t;
}

let MARKS: Record<'quest' | 'wait' | 'done', SpriteMaterial> | null = null;
export function marks() {
  if (!MARKS) {
    MARKS = {
      quest: new SpriteMaterial({ map: markTexture('!', '#ffd24a'), depthTest: false }),
      wait: new SpriteMaterial({ map: markTexture('?', '#e6e6e6'), depthTest: false }),
      done: new SpriteMaterial({ map: markTexture('♪', '#9be08a'), depthTest: false }),
    };
  }
  return MARKS;
}

export function makeBot(kind: BotKind): Bot {
  const root = new Group();
  const body = new Group();
  root.add(body);
  root.name = kind;
  const extras: Record<string, Object3D> = {};
  let face: ReturnType<typeof addFace>;
  let radius = 0.6;
  let top = 1.2;
  let name = '';

  switch (kind) {
    case 'pip': {
      name = 'Pip';
      const b = mesh(new SphereGeometry(0.45, 28, 20), mat(0xf4efe4, 0.45));
      b.position.y = 0.5;
      b.scale.set(1, 0.95, 1);
      body.add(b);
      face = addFace(body, 0.55, 0.45, 0.85);
      feet(body, 0.2, 0.9);
      const stalk = mesh(new CylinderGeometry(0.02, 0.025, 0.32, 8), mat(0x4a4440));
      stalk.position.y = 1.05;
      const ball = mesh(new SphereGeometry(0.075, 14, 10), mat(0xe8833a, 0.4, { emissive: 0xe8833a, emissiveIntensity: 0.35 }));
      ball.position.y = 1.24;
      body.add(stalk, ball);
      extras.antenna = ball;
      radius = 0.5;
      top = 1.35;
      break;
    }
    case 'lumen': {
      name = 'Lumen';
      const b = mesh(new CapsuleGeometry(0.42, 0.9, 10, 24), mat(0xf5dd8c, 0.5));
      b.position.y = 0.88;
      body.add(b);
      // A belt band, like a lighthouse stripe.
      const band = mesh(new CylinderGeometry(0.43, 0.43, 0.16, 24), mat(0xd9573f, 0.6));
      band.position.y = 0.62;
      body.add(band);
      face = addFace(body, 1.12, 0.42, 0.9);
      feet(body, 0.2);
      const cap = mesh(new CylinderGeometry(0.2, 0.26, 0.08, 16), mat(0x4a4440));
      cap.position.y = 1.72;
      const glass = mesh(new SphereGeometry(0.2, 16, 12), mat(0xdff4ff, 0.1, { transparent: true, opacity: 0.45 }), false);
      glass.position.y = 1.86;
      const bulb = mesh(new SphereGeometry(0.09, 12, 8), mat(0xfff1b0, 0.3, { emissive: 0xffd35a, emissiveIntensity: 0.2 }), false);
      bulb.position.y = 1.84;
      const lid = mesh(new ConeGeometry(0.16, 0.12, 16), mat(0x4a4440));
      lid.position.y = 2.06;
      body.add(cap, glass, bulb, lid);
      extras.bulb = bulb;
      radius = 0.55;
      top = 2.15;
      break;
    }
    case 'moss': {
      name = 'Moss';
      const b = mesh(new SphereGeometry(0.55, 28, 18), mat(0x86c47a, 0.55));
      b.position.y = 0.5;
      b.scale.set(1.15, 0.82, 1.05);
      body.add(b);
      face = addFace(body, 0.5, 0.56, 1);
      feet(body, 0.28);
      const pot = mesh(new CylinderGeometry(0.3, 0.22, 0.3, 16), mat(0xc8714a, 0.8));
      pot.position.y = 1.03;
      const rim = mesh(new CylinderGeometry(0.33, 0.33, 0.07, 16), mat(0xb8643f, 0.8));
      rim.position.y = 1.2;
      const soil = mesh(new CylinderGeometry(0.28, 0.28, 0.02, 16), mat(0x5b4030, 0.9), false);
      soil.position.y = 1.235;
      body.add(pot, rim, soil);
      const sprout = new Group();
      const stem = mesh(new CylinderGeometry(0.015, 0.02, 0.22, 6), mat(0x4f8f3a));
      stem.position.y = 0.11;
      const leafGeo = new SphereGeometry(0.08, 10, 6);
      const l1 = mesh(leafGeo, mat(0x5fae45));
      l1.scale.set(1.4, 0.35, 0.8);
      l1.position.set(-0.08, 0.22, 0);
      l1.rotation.z = 0.4;
      const l2 = mesh(leafGeo, mat(0x5fae45));
      l2.scale.set(1.4, 0.35, 0.8);
      l2.position.set(0.08, 0.24, 0);
      l2.rotation.z = -0.4;
      sprout.add(stem, l1, l2);
      sprout.position.y = 1.24;
      body.add(sprout);
      extras.sprout = sprout;
      radius = 0.7;
      top = 1.6;
      break;
    }
    case 'tock': {
      name = 'Tock';
      const b = mesh(new SphereGeometry(0.58, 28, 20), mat(0x7fb2e5, 0.45));
      b.position.y = 0.62;
      body.add(b);
      face = addFace(body, 0.95, 0.42, 0.85);
      feet(body, 0.26);
      // Clock face on the belly.
      const dial = mesh(new CylinderGeometry(0.24, 0.24, 0.05, 24), mat(0xfaf6ea, 0.5), false);
      dial.rotation.x = Math.PI / 2;
      dial.position.set(0, 0.5, 0.55);
      const ring = mesh(new TorusGeometry(0.24, 0.025, 6, 24), mat(0xd8b24a, 0.4, { metalness: 0.3 }), false);
      ring.position.set(0, 0.5, 0.578);
      const hands = new Group();
      const hh = mesh(new BoxGeometry(0.025, 0.12, 0.015), DARK, false);
      hh.position.y = 0.06;
      const mh = mesh(new BoxGeometry(0.02, 0.18, 0.015), DARK, false);
      mh.position.y = 0.09;
      const hourHand = new Group();
      hourHand.add(hh);
      const minHand = new Group();
      minHand.add(mh);
      hands.add(hourHand, minHand);
      hands.position.set(0, 0.5, 0.6);
      body.add(dial, ring, hands);
      extras.hour = hourHand;
      extras.minute = minHand;
      // A winding key on the back.
      const key = new Group();
      const shaft = mesh(new CylinderGeometry(0.03, 0.03, 0.2, 8), mat(0xd8b24a, 0.4, { metalness: 0.4 }));
      shaft.rotation.x = Math.PI / 2;
      shaft.position.z = -0.1;
      const loop1 = mesh(new TorusGeometry(0.09, 0.025, 6, 14), mat(0xd8b24a, 0.4, { metalness: 0.4 }));
      loop1.position.set(-0.09, 0, -0.22);
      loop1.rotation.y = Math.PI / 2;
      const loop2 = loop1.clone();
      loop2.position.x = 0.09;
      key.add(shaft, loop1, loop2);
      key.position.set(0, 0.72, -0.56);
      body.add(key);
      extras.key = key;
      radius = 0.68;
      top = 1.3;
      break;
    }
    case 'kettle': {
      name = 'Kettle';
      const b = mesh(new SphereGeometry(0.55, 28, 20), mat(0xf08f7a, 0.4));
      b.position.y = 0.58;
      b.scale.set(1.1, 0.88, 1);
      body.add(b);
      face = addFace(body, 0.62, 0.55, 0.95);
      feet(body, 0.28);
      const spout = mesh(new CylinderGeometry(0.05, 0.1, 0.45, 10), mat(0xf08f7a, 0.4));
      spout.position.set(0.62, 0.78, 0);
      spout.rotation.z = -0.9;
      const handle = mesh(new TorusGeometry(0.2, 0.045, 8, 16, Math.PI * 1.2), mat(0x4a4440));
      handle.position.set(-0.6, 0.62, 0);
      handle.rotation.z = Math.PI / 2 - 0.3;
      const lid = mesh(new SphereGeometry(0.3, 18, 8, 0, Math.PI * 2, 0, Math.PI / 2), mat(0xe07862, 0.4));
      lid.position.y = 1.0;
      lid.scale.y = 0.5;
      const knob = mesh(new SphereGeometry(0.07, 12, 8), mat(0x4a4440));
      knob.position.y = 1.18;
      body.add(spout, handle, lid, knob);
      extras.lid = lid;
      extras.knob = knob;
      radius = 0.75;
      top = 1.35;
      break;
    }
  }

  const mark = new Sprite(marks().quest);
  mark.scale.set(0.55, 0.55, 1);
  mark.position.y = top + 0.5;
  mark.visible = false;
  mark.renderOrder = 10;
  root.add(mark);

  return { kind, name, root, body, browL: face!.browL, browR: face!.browR, mouth: face!.mouth, mark, radius, top, extras, mood: 'happy', phase: Math.random() * 10 };
}

/** tilt > 0 lifts the inner ends of the brows (soft, worried); < 0 lowers them (cross). */
const MOOD_BROWS: Record<Mood, { tiltL: number; tiltR: number; lift: number; mouth: number }> = {
  happy: { tiltL: 0.12, tiltR: 0.12, lift: 0.01, mouth: 1 },
  worried: { tiltL: 0.5, tiltR: 0.5, lift: 0.02, mouth: -1 },
  curious: { tiltL: 0.05, tiltR: -0.25, lift: 0.04, mouth: 0.5 },
  excited: { tiltL: 0.05, tiltR: 0.05, lift: 0.07, mouth: 1.35 },
};

/**
 * One animation step: idle bob, a squash when hopping, brows for the mood and
 * a little bounce while talking. `speed` is how fast the bot moves (m/s).
 */
export function animateBot(b: Bot, t: number, speed: number, talking: boolean): void {
  const p = t + b.phase;
  const m = MOOD_BROWS[b.mood];
  if (speed > 0.2) {
    const hop = Math.abs(Math.sin(p * 11));
    b.body.position.y = hop * 0.22;
    const sq = 1 - (1 - hop) * 0.12;
    b.body.scale.set(1 / Math.sqrt(sq), sq, 1 / Math.sqrt(sq));
  } else {
    const breathe = Math.sin(p * 2.2) * 0.025;
    b.body.position.y = 0;
    b.body.scale.set(1 - breathe * 0.5, 1 + breathe, 1 - breathe * 0.5);
  }
  const talk = talking ? Math.abs(Math.sin(p * 9)) * 0.035 : 0;
  b.browL.rotation.z = m.tiltL;
  b.browR.rotation.z = -m.tiltR;
  const baseY: number = b.browL.userData.baseY ?? (b.browL.userData.baseY = b.browL.position.y);
  b.browL.position.y = baseY + m.lift + talk;
  b.browR.position.y = baseY + m.lift + (m.tiltR < 0 ? 0.03 : 0) + talk;
  // Mouth: a smile (1) flips to a frown (-1); talking opens it a little.
  b.mouth.scale.set(1, Math.abs(m.mouth) * (talking ? 1 + Math.abs(Math.sin(p * 12)) * 0.8 : 1), 1);
  b.mouth.rotation.z = m.mouth >= 0 ? Math.PI : 0;
  b.mark.position.y = b.top + 0.5 + Math.sin(p * 3) * 0.06;

  const e = b.extras;
  if (e.key) e.key.rotation.z = p * 1.5;
  if (e.minute) e.minute.rotation.z = -p * 0.8;
  if (e.hour) e.hour.rotation.z = -p * 0.07;
  if (e.sprout) e.sprout.rotation.z = Math.sin(p * 1.7) * 0.12;
  if (e.antenna) e.antenna.position.x = Math.sin(p * 4) * 0.02 * (speed > 0.2 ? 3 : 1);
  if (e.lid) e.lid.position.y = 1.0 + (talking ? Math.abs(Math.sin(p * 10)) * 0.05 : 0);
  if (e.knob) e.knob.position.y = (e.lid?.position.y ?? 1) + 0.18;
}
