/**
 * The story and the four island bots. Lumen's lighthouse went dark in a
 * storm; Pip fetches the lens (Moss), the gear (Tock) and the spark core
 * (Kettle points the way: it rolled through the ruins arch into the
 * Tanglewood, where the Clinkers guard it), and the light comes back on.
 */
import { Group, Vector3, type Color, type MeshStandardMaterial, type Scene } from 'three/webgpu';
import { animateBot, makeBot, marks, type Bot, type BotKind, type Mood } from './bots';
import type { Confetti, Sparkles } from './fx';
import type { Hud, LogLine } from './hud';
import { makeItem, type Landmarks } from './landmarks';
import type { FollowCamera, Input, Player } from './player';
import { height, SPOTS, type Colliders } from './world';

type ItemKind = 'can' | 'glass' | 'core';
interface Item {
  kind: ItemKind;
  group: Group;
  pos: Vector3;
  taken: boolean;
}

interface Npc {
  bot: Bot;
  kind: Exclude<BotKind, 'pip'>;
  color: string;
  home: { x: number; z: number };
}

const TALK_RANGE = 2.8;

export class Quests {
  readonly npcs: Npc[] = [];
  readonly items: Item[] = [];
  readonly group = new Group();
  /** Story state. */
  readonly s = {
    metLumen: false,
    metKettle: false,
    hasCan: false,
    watered: false,
    glass: 0,
    chimed: false,
    has: { lens: false, gear: false, core: false },
    given: { lens: false, gear: false, core: false },
    lit: false,
  };
  private lines: string[] = [];
  private speaker: Npc | null = null;
  private after: (() => void) | null = null;
  private finaleT = -1;
  private nearest: Npc | null = null;
  /** Other things to sparkle at (the core in the forest). */
  extraTargets: Vector3[] = [];
  /** Gems taken, shown in the bag. */
  gems = { found: 0, total: 0 };
  /** Shrine puzzles solved (0 to 2). */
  seals = 0;
  /** Hook for pickup and finale sounds. */
  onSound: ((kind: 'pickup' | 'finale' | 'core') => void) | null = null;
  /** Times Pip got singed and sent back to the arch. */
  retries = 0;
  /** The driving trial: best time through Ember Pass, and how many tries. */
  readonly drive = { best: Infinity, tries: 0 };

  constructor(
    scene: Scene,
    private readonly land: Landmarks,
    private readonly hud: Hud,
    private readonly player: Player,
    private readonly cam: FollowCamera,
    private readonly sparkles: Sparkles,
    private readonly confetti: Confetti,
    colliders: Colliders,
  ) {
    const place: [Exclude<BotKind, 'pip'>, { x: number; z: number }, string, Mood][] = [
      ['lumen', SPOTS.lumen, '#d9a53a', 'worried'],
      ['moss', SPOTS.moss, '#5f9e44', 'worried'],
      ['tock', SPOTS.tock, '#4f86b8', 'curious'],
      ['kettle', SPOTS.kettle, '#d9573b', 'happy'],
    ];
    for (const [kind, at, color, mood] of place) {
      const bot = makeBot(kind);
      bot.mood = mood;
      bot.root.position.set(at.x, height(at.x, at.z), at.z);
      bot.root.rotation.y = Math.atan2(SPOTS.spawn.x - at.x, SPOTS.spawn.z - at.z);
      colliders.add({ x: at.x, z: at.z, r: bot.radius * 0.9 });
      this.group.add(bot.root);
      this.npcs.push({ bot, kind, color, home: at });
    }
    const addItem = (kind: ItemKind, x: number, z: number, y = height(x, z), variant = 0) => {
      const group = makeItem(kind, variant);
      group.position.set(x, y, z);
      this.group.add(group);
      this.items.push({ kind, group, pos: group.position, taken: false });
    };
    addItem('can', SPOTS.can.x, SPOTS.can.z, Math.max(height(SPOTS.can.x, SPOTS.can.z), 0));
    SPOTS.shells.forEach((p, i) => addItem('glass', p.x, p.z, Math.max(height(p.x, p.z), 0), i));
    scene.add(this.group);
    this.refresh();
  }

  get talking(): boolean {
    return this.speaker !== null;
  }

  /** Mandatory work: talk, pick things up, keep the log current. */
  update(input: Input, dt: number): void {
    const p = this.player.pos;
    if (this.speaker) {
      if (input.took('e', 'enter', 'talk')) this.next();
    } else {
      let best: Npc | null = null;
      let bd = TALK_RANGE;
      for (const n of this.npcs) {
        const d = Math.hypot(n.bot.root.position.x - p.x, n.bot.root.position.z - p.z) - n.bot.radius;
        if (d < bd) {
          bd = d;
          best = n;
        }
      }
      this.nearest = best;
      this.hud.prompt(best ? `Talk to ${best.bot.name}` : null);
      if (best && input.took('e', 'enter', 'talk')) this.start(best);
    }
    for (const it of this.items) {
      if (it.taken) continue;
      if (Math.hypot(it.pos.x - p.x, it.pos.z - p.z) < 1.5 && Math.abs(it.pos.y - p.y) < 2) this.take(it);
    }
    if (this.finaleT >= 0) {
      this.finaleT += dt;
      if (this.finaleT > 7 && this.cam.focus) {
        this.cam.focus = null;
        this.player.canMove = true;
        this.hud.showEnd();
      }
    }
    this.player.canMove = !this.speaker && !(this.finaleT >= 0 && this.finaleT < 7);
  }

  /** The "bots" job: idle animation, turning to Pip, item spin, beam. */
  animate(t: number, dt: number): void {
    const p = this.player.pos;
    for (const n of this.npcs) {
      const b = n.bot;
      const dx = p.x - b.root.position.x;
      const dz = p.z - b.root.position.z;
      if (dx * dx + dz * dz < 64) {
        const want = Math.atan2(dx, dz);
        let d = want - b.root.rotation.y;
        d = Math.atan2(Math.sin(d), Math.cos(d));
        b.root.rotation.y += d * (1 - Math.exp(-dt * 4));
      }
      animateBot(b, t, 0, this.speaker === n);
      // Happy little hops once the light is back.
      if (this.s.lit) b.body.position.y = Math.abs(Math.sin((t + b.phase) * 5)) * 0.25;
    }
    for (const it of this.items) {
      if (it.taken) continue;
      it.group.rotation.y = t * 1.4;
      it.group.position.y = it.pos.y;
      it.group.children.forEach(c => (c.position.y = (c.userData.y ??= c.position.y) + Math.sin(t * 2.4) * 0.08));
    }
    if (this.s.lit) this.land.beam.rotation.y = t * 0.7;
  }

  private say(lines: string[], who: Npc, after: (() => void) | null = null): void {
    this.speaker = who;
    this.lines = [...lines];
    this.after = after;
    this.player.lookAt(who.bot.root.position.x, who.bot.root.position.z);
    this.hud.hideHelp();
    this.next();
  }

  private next(): void {
    const line = this.lines.shift();
    if (line === undefined || !this.speaker) {
      this.hud.closeTalk();
      this.speaker = null;
      const after = this.after;
      this.after = null;
      after?.();
      this.refresh();
      return;
    }
    this.hud.say(this.speaker.bot.name, this.speaker.color, line);
  }

  private start(n: Npc): void {
    const s = this.s;
    switch (n.kind) {
      case 'lumen':
        return this.talkLumen(n);
      case 'moss':
        if (s.watered)
          return this.say(['The beds are standing up straight again. Thank you, Pip!'], n);
        if (s.hasCan)
          return this.say(['My watering can! Let me give them a drink.'], n, () => {
            s.watered = true;
            s.hasCan = false;
            this.land.flowers.visible = true;
            for (const sp of this.land.sprouts) {
              sp.rotation.z = 0;
              (sp.material as MeshStandardMaterial).color.set(0x6fb04a);
            }
            n.bot.mood = 'happy';
            this.say(
              [
                'Look at them stand up!',
                s.metLumen
                  ? "Here, take the lens. I was only using it to catch the sun. Lumen needs it more."
                  : 'You know, Lumen at the lighthouse lost a lens in the storm. I found one in my beds. Take it to them?',
              ],
              n,
              () => this.give('lens'),
            );
          });
        return this.say(
          [
            'Oh, hello! My garden beds are so thirsty they have gone all floppy.',
            'I dropped my watering can by the pond in the storm. Could you bring it back?',
            ...(s.metLumen ? ["The lens? I found it in the soil. Water my beds and it's yours."] : []),
          ],
          n,
        );
      case 'tock':
        if (s.chimed) return this.say(['Tick, tock, ding. Right on time.'], n);
        if (s.glass >= 3)
          return this.say(['Three bits of sea glass! Let me hang them up.'], n, () => {
            s.chimed = true;
            this.land.chimes.visible = true;
            n.bot.mood = 'happy';
            this.say(['Hear that? Perfectly in tune.', 'I only need my spare gear on leap days. Lumen can have it.'], n, () =>
              this.give('gear'),
            );
          });
        return this.say(
          [
            s.glass > 0 ? `Tick, tock. That's ${s.glass} of 3 bits of sea glass.` : 'Tick, tock. The storm broke the three glass bars of my chime.',
            'The sea grinds glass smooth and leaves it on the beaches to the south and east.',
            ...(s.metLumen && !s.has.gear && !s.given.gear ? ['Fix my chime and you can have my spare gear.'] : []),
          ],
          n,
        );
      case 'kettle':
        s.metKettle = true;
        if (s.lit) return this.say(['Whistle! I can see the beam from here. The boats will be fine tonight.'], n);
        if (s.has.core || s.given.core) return this.say(["You got it back from the Clinkers! It's still warm. Hurry to Lumen."], n);
        return this.say(
          [
            "Whistle! I'm Kettle. I keep an eye on the boats from this dock.",
            ...(s.metLumen
              ? [
                  "A spark core? Lumen's spare sat on a stone in the old ruins, past Tock's hill to the north-west.",
                  'The storm rolled it off, right through the shimmering arch there. That arch leads to the Tanglewood.',
                  'Careful, Pip. The Clinkers live in there. Grumpy old furnace bots that lob fireballs at anyone who comes near.',
                  'Keep moving, watch for the red rings on the ground and hop clear of the splash.',
                ]
              : ['Have you met Lumen at the lighthouse? They looked worried after the storm.']),
          ],
          n,
        );
    }
  }

  private talkLumen(n: Npc): void {
    const s = this.s;
    if (s.lit) return this.say(['Look at it turn! Thank you, Pip. Come back any time.'], n);
    if (!s.metLumen)
      return this.say(
        [
          "Oh! A visitor. I'm Lumen, and I look after this lighthouse.",
          "Last night's storm shook my lamp apart. The lens, the gear and the spark core all went missing.",
          "Without the light, the boats can't find Beacon Island tonight. Could you help me find them?",
          'Moss in the garden, Tock on the hill and Kettle at the dock may know where they went.',
        ],
        n,
        () => (s.metLumen = true),
      );
    const brought = (['lens', 'gear', 'core'] as const).filter(k => s.has[k] && !s.given[k]);
    if (brought.length === 0) {
      const left = (['lens', 'gear', 'core'] as const).filter(k => !s.given[k]).map(label);
      return this.say([`Still missing: ${list(left)}.`], n);
    }
    for (const k of brought) {
      s.has[k] = false;
      s.given[k] = true;
    }
    const done = s.given.lens && s.given.gear && s.given.core;
    if (!done) {
      const left = (['lens', 'gear', 'core'] as const).filter(k => !s.given[k]).map(label);
      return this.say([`You brought ${list(brought.map(label))}! Thank you.`, `Now just ${list(left)}.`], n);
    }
    this.say([`${brought.length < 3 ? 'And that' : 'That'}'s everything! Lens, gear and spark core.`, 'Stand back, I am switching it on!'], n, () =>
      this.finale(n),
    );
  }

  private finale(n: Npc): void {
    const s = this.s;
    s.lit = true;
    const lampMat = this.land.lamp.material as MeshStandardMaterial;
    lampMat.color.set(0xfff4c8);
    (lampMat.emissive as Color).set(0xffd36b);
    lampMat.emissiveIntensity = 2.2;
    this.land.beam.visible = true;
    for (const x of this.npcs) x.bot.mood = 'excited';
    n.bot.mood = 'excited';
    this.confetti.burst(this.land.lampPos);
    this.cam.focus = this.land.lampPos;
    this.finaleT = 0;
    this.player.canMove = false;
    this.onSound?.('finale');
    this.hud.toast('The lighthouse is shining again');
  }

  private give(k: 'lens' | 'gear'): void {
    this.s.has[k] = true;
    this.onSound?.('pickup');
    this.hud.toast(`Got the ${label(k)}`);
    this.refresh();
  }

  /** Pip grabbed the core at the forest shrine. */
  takeCore(): void {
    this.s.has.core = true;
    this.extraTargets = [];
    this.onSound?.('core');
    this.hud.toast('Got the spark core! The Clinkers cooled down');
    this.refresh();
  }

  private take(it: Item): void {
    it.taken = true;
    it.group.visible = false;
    this.onSound?.('pickup');
    const s = this.s;
    if (it.kind === 'can') {
      s.hasCan = true;
      this.hud.toast('Found the watering can');
    } else if (it.kind === 'glass') {
      s.glass++;
      this.hud.toast(`Found sea glass (${s.glass} of 3)`);
    } else {
      s.has.core = true;
      this.hud.toast('Found the spark core');
    }
    this.refresh();
  }

  /** Rebuilds the quest log, the bag and the marks over heads. */
  refresh(): void {
    const s = this.s;
    const log: LogLine[] = [];
    if (!s.metLumen) log.push({ text: 'Find Lumen at the lighthouse (east)' });
    else if (s.lit) log.push({ text: 'The light is back on', done: true }, { text: 'Explore the island', sub: true });
    else {
      const lens = s.given.lens || s.has.lens;
      log.push({ text: 'Lens: help Moss in the garden (west)', done: lens });
      if (!lens && s.hasCan) log.push({ text: 'Bring the watering can to Moss', sub: true });
      else if (!lens) log.push({ text: 'The watering can is near the pond', sub: true });
      const gear = s.given.gear || s.has.gear;
      log.push({ text: 'Gear: help Tock on the hill (north)', done: gear });
      if (!gear) log.push({ text: s.glass >= 3 ? 'Bring the sea glass to Tock' : `Sea glass ${s.glass} of 3, on south and east beaches`, sub: true });
      const core = s.given.core || s.has.core;
      log.push({ text: s.metKettle ? 'Spark core: through the ruins arch, into the Tanglewood' : 'Spark core: ask Kettle at the dock (south)', done: core });
      if (s.metKettle && !core) {
        log.push({ text: 'Dodge the Clinkers. Hop over the red rings', sub: true });
        log.push({ text: `Open the shrine seal: bend the light to the crystal post and push both blocks onto the pads (${this.seals} of 2)`, sub: true });
      }
      const ready = (['lens', 'gear', 'core'] as const).filter(k => s.has[k]).length;
      const given = (['lens', 'gear', 'core'] as const).filter(k => s.given[k]).length;
      log.push({ text: `Bring the parts to Lumen (${given} of 3)${ready ? `, ${ready} in your bag` : ''}` });
    }
    const d = this.drive;
    if (Number.isFinite(d.best)) log.push({ text: `Ember Pass cleared in ${Math.floor(d.best / 60)}:${String(Math.floor(d.best % 60)).padStart(2, '0')}`, done: true });
    else log.push({ text: 'Side trial: drive the jeep through Ember Pass' });
    this.hud.setLog(log);
    const bag: string[] = [];
    if (s.hasCan) bag.push('Watering can');
    if (s.glass && !s.chimed) bag.push(`Sea glass ${s.glass}/3`);
    if (s.has.lens) bag.push('Lens');
    if (s.has.gear) bag.push('Gear');
    if (s.has.core) bag.push('Spark core');
    if (this.gems.found) bag.push(`Gems ${this.gems.found}/${this.gems.total}`);
    this.hud.setInventory(bag);

    const m = marks();
    const mark = (n: Npc, which: 'quest' | 'wait' | 'done' | null) => {
      n.bot.mark.visible = which !== null;
      if (which) n.bot.mark.material = m[which];
    };
    for (const n of this.npcs) {
      if (s.lit) mark(n, 'done');
      else if (n.kind === 'lumen') mark(n, !s.metLumen || (['lens', 'gear', 'core'] as const).some(k => s.has[k]) ? 'quest' : 'wait');
      else if (n.kind === 'moss') mark(n, s.watered ? 'done' : s.hasCan || !s.metLumen ? 'quest' : 'wait');
      else if (n.kind === 'tock') mark(n, s.chimed ? 'done' : s.glass >= 3 || !s.metLumen ? 'quest' : 'wait');
      else mark(n, s.metKettle ? (s.has.core || s.given.core ? 'done' : 'wait') : s.metLumen ? 'quest' : null);
    }
    this.sparkles.targets = [...this.items.filter(i => !i.taken).map(i => i.pos), ...this.extraTargets];
  }

  /** One line for the AI helper about where the story is. */
  summary(): string {
    const s = this.s;
    if (s.lit) return 'Story finished: the lighthouse is lit.';
    if (!s.metLumen) return 'Story start: Pip has not met Lumen yet.';
    const given = (['lens', 'gear', 'core'] as const).filter(k => s.given[k]);
    return `Pip is collecting lighthouse parts; given to Lumen: ${given.length ? given.join(', ') : 'none'}; sea glass ${s.glass}/3; spark core ${s.has.core || s.given.core ? 'taken from the Tanglewood' : 'still in the Tanglewood'}; gems ${this.gems.found}/${this.gems.total}, shrine puzzles ${this.seals}/2; retries ${this.retries}; Ember Pass ${Number.isFinite(this.drive.best) ? `cleared, best ${Math.round(this.drive.best)} s` : `not cleared, ${this.drive.tries} tries`}.`;
  }

  get nearestName(): string | null {
    return this.nearest?.bot.name ?? null;
  }
}

function label(k: 'lens' | 'gear' | 'core'): string {
  return k === 'core' ? 'spark core' : k;
}

function list(xs: string[]): string {
  if (xs.length <= 1) return xs.join('');
  return `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
}
