/**
 * Beacon Island: a small original island game that uses Frameslice as a
 * package. All per-frame work is a job given to @frameslice/kit; the panel
 * from @frameslice/kit/panel shows and changes the scheduler live.
 *
 * The look is the main app's port of Bruno Simon's folio-2025 (MIT, see
 * THIRD_PARTY_NOTICES.md): his shading, trees, bushes, flowers, grass, sea
 * and sky. Two areas share one scene: Beacon Island around (0, 0) and the
 * Tanglewood around (1000, 0). Walking through the ruins arch changes area.
 * Tock's jeep, parked by the start, drives to Ember Pass around (2000, 0):
 * the driving trial, on the main app's jeep model and driving code.
 *
 * ?renderer=webgl (or ?webgl) forces WebGL 2, ?renderer=webgpu keeps WebGPU even
 * when slow, ?quality=low suits weak integrated GPUs. ?panel opens the panel at start.
 */
import {
  Group,
  NeutralToneMapping,
  PCFShadowMap,
  RenderTarget,
  Scene,
  Vector2,
  Vector3,
  WebGPURenderer,
} from 'three/webgpu';
import { attribute, positionWorld, renderGroup, uniform } from 'three/tsl';
import type { Node } from 'three/webgpu';
import { createScheduler, type Kit } from '@frameslice/kit';
import { createPanel } from '@frameslice/kit/panel';
import { defaultMaterial, FolioFoliage } from '../scene/foliage';
import { JeepModel } from '../scene/jeep';
import { Grass, grassFieldFade } from '../scene/grass';
import type { World } from '../scene/terrain';
import { Sound } from './audio';
import { Gems } from './gems';
import { Puzzles } from './puzzles';
import { Confetti, Sparkles } from './fx';
import { Hud } from './hud';
import { buildLandmarks } from './landmarks';
import { createLook } from './look';
import { Minimap, type Marker } from './minimap';
import { makeIslandVehicle, Pass } from './pass';
import { FollowCamera, Input, Player } from './player';
import { Props } from './props';
import { Quests } from './quests';
import { brunoShade } from './shade';
import { Terrain } from './terrain';
import { Warp, type Area } from './warp';
import { Water } from './water';
import { Woods } from './woods';
import { Colliders, groundAt, height, inForest, PASS, PASS_X, SPOTS, WOOD } from './world';

const params = new URLSearchParams(location.search);
const phone = matchMedia('(pointer:coarse)').matches;
/** ?renderer=webgl (or ?webgl) forces WebGL 2; ?renderer=webgpu keeps WebGPU even when it is slow. Same as the main app. */
const rendererParam = params.get('renderer');
const keepWebGPU = rendererParam === 'webgpu';
/** ?quality=low for weak integrated GPUs: phone-sized scenery, fewer grass blades, smaller shadows, pixel ratio 1. */
const qualityParam = params.get('quality');
const low = qualityParam === 'low';
/** Lighter scenery on phones and at ?quality=low. The grass stays full on phones: it is the look Md cares most about. */
const lite = phone || low;
const quality = low ? 'low' : phone ? 'phone (full grass)' : 'high';

/** What Bruno's grass and the jeep code need to know about our ground. */
const world: World = {
  height,
  normalY(x: number, z: number, e = 0.8) {
    const gx = (height(x + e, z) - height(x - e, z)) / (2 * e);
    const gz = (height(x, z + e) - height(x, z - e)) / (2 * e);
    return 1 / Math.sqrt(1 + gx * gx + gz * gz);
  },
  ground(x: number, z: number) {
    return groundAt(x, z) === 'grass' ? 'grass' : 'dirt';
  },
} as unknown as World;

async function main(): Promise<void> {
  const canvas = document.getElementById('game') as HTMLCanvasElement;
  const forceWebGLChosen = params.has('webgl') || rendererParam === 'webgl';
  const forceWebGL = forceWebGLChosen || !('gpu' in navigator);
  const renderer = new WebGPURenderer({ canvas, antialias: !lite, forceWebGL });
  await renderer.init();
  renderer.setPixelRatio(Math.min(devicePixelRatio, phone ? 1.5 : lite ? 1 : 2));
  renderer.setSize(innerWidth, innerHeight, false);
  renderer.toneMapping = NeutralToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  const backend = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'WebGPU' : 'WebGL2';

  const scene = new Scene();
  const look = createLook(scene, lite);
  const shading = look.shading;

  // ---- ground, shared by both areas ---------------------------------------
  const grassSize = low ? 44 : 52;
  const grassCenter = uniform(new Vector2()).setGroup(renderGroup);
  const worldXZ = positionWorld.xz as unknown as Node<'vec2'>;
  const groundMat = defaultMaterial(shading, {
    colorNode: attribute('color', 'vec3') as unknown as Node<'vec3'>,
    lightBounce: false,
    // Bruno's floor: the ground under the blades sits in shade, so the grass reads as a field.
    shadowNode: attribute('grass', 'float').mul(grassFieldFade(worldXZ, grassCenter, grassSize)) as unknown as Node<'float'>,
  });
  const rockMat = defaultMaterial(shading, { colorNode: attribute('color', 'vec3') as unknown as Node<'vec3'>, lightBounce: false });

  const colliders = new Colliders();
  const input = new Input(window);
  const hud = new Hud(input);
  const sound = new Sound();
  hud.setMuted(sound.muted);
  hud.onMute = () => {
    sound.start();
    sound.setMuted(!sound.muted);
    hud.setMuted(sound.muted);
  };
  // Each bot chatters at its own pitch.
  const VOICE: Record<string, number> = { Lumen: 520, Moss: 380, Tock: 680, Kettle: 820, Pip: 600 };
  const say = hud.say.bind(hud);
  hud.say = (name, color, text) => {
    say(name, color, text);
    sound.play('talk', undefined, VOICE[name] ?? 500);
  };

  // ---- Beacon Island -------------------------------------------------------
  const islandArea = new Group();
  islandArea.name = 'Beacon Island';
  const islandLeaves = new Group();
  const islandFoliage = new FolioFoliage(islandLeaves, {
    ctx: shading,
    shadows: true,
    trunkCapacity: { oak: lite ? 420 : 700, birch: 100, cherry: lite ? 160 : 250 },
    leafCapacity: { oak: lite ? 2520 : 4200, birch: 600, cherry: lite ? 960 : 1500, bush: lite ? 1600 : 2600 },
    flowerCapacity: lite ? 3000 : 5000,
  });
  const islandTerrain = new Terrain({ name: 'island', cx: 0, cz: 0, span: 80, start: SPOTS.spawn }, groundMat);
  const islandProps = new Props(colliders, islandFoliage, rockMat);
  islandTerrain.onBuilt = t => islandProps.enqueue(t);
  const land = buildLandmarks(colliders);
  const water = new Water(look.cycle, islandFoliage, shading.fogFactor);
  islandArea.add(islandTerrain.group, islandLeaves, islandProps.group, land.group, water.mesh);

  // ---- Tanglewood ----------------------------------------------------------
  const forestArea = new Group();
  forestArea.name = 'Tanglewood';
  const forestLeaves = new Group();
  const forestFoliage = new FolioFoliage(forestLeaves, {
    ctx: shading,
    shadows: true,
    trunkCapacity: { oak: lite ? 420 : 650, birch: lite ? 100 : 160, cherry: 70 },
    leafCapacity: { oak: lite ? 2520 : 3900, birch: lite ? 600 : 960, cherry: 420, bush: lite ? 1000 : 1600 },
    flowerCapacity: lite ? 1600 : 2600,
  });
  const forestTerrain = new Terrain({ name: 'forest', cx: WOOD.entry.x, cz: 0, span: 60, start: WOOD.entry }, groundMat);
  const forestProps = new Props(colliders, forestFoliage, rockMat);
  forestTerrain.onBuilt = t => forestProps.enqueue(t);
  forestArea.add(forestTerrain.group, forestLeaves, forestProps.group);
  forestArea.visible = false;

  // ---- Ember Pass ------------------------------------------------------------
  const passArea = new Group();
  passArea.name = 'Ember Pass';
  const passLeaves = new Group();
  const passFoliage = new FolioFoliage(passLeaves, {
    ctx: shading,
    shadows: true,
    trunkCapacity: { oak: lite ? 120 : 200, birch: 40, cherry: 4 },
    leafCapacity: { oak: lite ? 720 : 1200, birch: 240, cherry: 24, bush: lite ? 700 : 1100 },
    flowerCapacity: lite ? 400 : 700,
  });
  const passTerrain = new Terrain({ name: 'pass', cx: PASS_X, cz: 0, span: 80, start: PASS.start }, groundMat);
  const passProps = new Props(colliders, passFoliage, rockMat);
  passTerrain.onBuilt = t => passProps.enqueue(t);
  passArea.add(passTerrain.group, passLeaves, passProps.group);
  passArea.visible = false;
  const regions = [
    { area: 'island' as Area, t: islandTerrain, p: islandProps, f: islandFoliage },
    { area: 'forest' as Area, t: forestTerrain, p: forestProps, f: forestFoliage },
    { area: 'pass' as Area, t: passTerrain, p: passProps, f: passFoliage },
  ];

  // The main app's jeep: its model (Md's wheels, body built in code) and its driving model.
  const jeepData = await fetch(new URL('../scene/assets/jeep.bin', import.meta.url))
    .then(r => (r.ok ? r.arrayBuffer() : null))
    .catch(() => null);
  const jeep = new JeepModel(jeepData, shading);
  const { vehicle, ground: driveGround } = makeIslandVehicle();

  // ---- shared --------------------------------------------------------------
  const grass = new Grass(world, scene as unknown as Group, {
    size: grassSize,
    subdivisions: low ? 150 : 280,
    shading,
    wind: islandFoliage.wind,
    perlin: islandFoliage.perlin,
    center: grassCenter,
  });
  const sparkles = new Sparkles();
  const confetti = new Confetti();
  const player = new Player(colliders);
  const cam = new FollowCamera(innerWidth / innerHeight);
  cam.camera.layers.enable(1);
  const quests = new Quests(scene, land, hud, player, cam, sparkles, confetti, colliders);
  const minimap = new Minimap(hud.map);
  const warp = new Warp();
  const startWarp = warp.start.bind(warp);
  warp.start = to => {
    if (!warp.busy) sound.play('warp');
    startWarp(to);
  };
  let area: Area = 'island';
  const sendBack = () => {
    const s = new Vector3(player.pos.x, player.pos.y + 0.6, player.pos.z).project(cam.camera);
    warp.cx = (s.x * 0.5 + 0.5) * innerWidth;
    warp.cy = (0.5 - s.y * 0.5) * innerHeight;
    warp.start('forest');
  };
  const woods = new Woods(colliders, player, {
    onHit: h => hud.setHearts(h, woods.maxHearts),
    onDown: () => {
      hud.setHearts(0, woods.maxHearts);
      quests.retries++;
      hud.toast('Pip got too toasty. Back to the arch to try again');
      sound.play('down');
      sendBack();
    },
    onCore: () => quests.takeCore(),
    onSound: (kind, at) => sound.play(kind, at),
  });
  forestArea.add(woods.group);
  quests.extraTargets = [woods.corePos];
  const gems = new Gems(colliders, hud);
  const gemRoots = [
    ...SPOTS.chests.map((c, i) => {
      const r = gems.add(c.x, c.z, i ? -0.9 : 0.4);
      islandArea.add(r);
      return r;
    }),
    ...WOOD.chests.map((c, i) => {
      const r = gems.add(c.x, c.z, i ? -2.2 : 1.6);
      forestArea.add(r);
      return r;
    }),
  ];
  quests.gems.total = gems.total;
  gems.onTake = (found, total) => {
    quests.gems.found = found;
    sound.play('gem', player.pos);
    hud.toast(found === total ? `All ${total} gems! Nice treasure hunting` : `Found a gem (${found} of ${total})`);
    quests.refresh();
  };
  const puzzles = new Puzzles(colliders, hud, {
    onSound: (kind, at) => sound.play(kind, at),
    onSolved: (which, done) => {
      hud.toast(which === 'beam' ? `The crystal post is lit (${done} of 2 seals)` : `Both pads are down (${done} of 2 seals)`);
      quests.seals = done;
      quests.refresh();
    },
    onOpen: () => {
      woods.sealed = false;
      hud.toast('The seal sank. The spark core is free');
      quests.refresh();
    },
  });
  forestArea.add(puzzles.group);
  quests.onSound = kind => sound.play(kind);
  const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
  const pass = new Pass(vehicle, driveGround, jeep, {
    onHit: h => hud.setHearts(h, pass.maxHearts),
    onReset: why => {
      hud.setHearts(pass.maxHearts, pass.maxHearts);
      quests.drive.tries++;
      hud.toast(why === 'fell' ? 'Over the edge! Back to the last checkpoint' : 'Too many hits. Back to the last checkpoint');
      sound.play('down');
    },
    onCheckpoint: n => {
      hud.toast(`Checkpoint ${n} of 3`);
      sound.play('checkpoint');
    },
    onFinish: sec => {
      quests.drive.best = Math.min(quests.drive.best, sec);
      quests.refresh();
      hud.toast(`Made it to the depot in ${clock(sec)}!`);
      sound.play('core');
      confetti.burst(player.pos);
    },
    onSound: (kind, at) => sound.play(kind, at),
  });
  passArea.add(pass.group);
  jeep.root.add(pass.driver.root);
  pass.driver.root.visible = false;
  // Parked by the start, at an angle to the camera.
  const parkJeep = () => pass.placeAtPoint(SPOTS.jeep.x, SPOTS.jeep.z, 0.7);
  parkJeep();
  colliders.add({ x: SPOTS.jeep.x, z: SPOTS.jeep.z, r: 1.7 });
  quests.refresh();
  scene.add(islandArea, forestArea, passArea, jeep.root, sparkles.mesh, confetti.mesh, player.bot.root);

  const shadeModels = () => {
    brunoShade(shading, land.group);
    brunoShade(shading, quests.group);
    brunoShade(shading, player.bot.root);
    brunoShade(shading, woods.group);
    brunoShade(shading, puzzles.group);
    brunoShade(shading, pass.group);
    brunoShade(shading, pass.driver.root);
    for (const r of gemRoots) brunoShade(shading, r);
  };
  shadeModels();

  // Ground near the start is built before the first frame, so Pip never
  // stands in the void; the rest streams in through the "tiles" job.
  for (let i = 0; i < 4; i++) islandTerrain.buildNext();
  while (islandProps.hasWork()) islandProps.buildNext();
  grass.focusOn(player.pos.x, player.pos.z - 3);
  grass.layout(Infinity);
  water.bake(40);
  cam.update(player.pos, 0, true);
  look.follow(cam.camera.position, player.pos);
  look.paintSky(renderer, 0);

  // ---- areas and the scene change -----------------------------------------
  const here = () => regions.find(r => r.area === area)!;
  let armed = true;
  let loadBudget: number | null = null;
  let walkZoom = 1;
  const PLACE: Record<Area, string> = { island: 'Beacon Island', forest: 'Tanglewood', pass: 'Ember Pass' };
  warp.onSwitch = to => {
    const from = area;
    area = to;
    islandArea.visible = to === 'island';
    quests.group.visible = to === 'island';
    forestArea.visible = to === 'forest';
    passArea.visible = to === 'pass';
    hud.map.style.visibility = to === 'island' ? 'visible' : 'hidden';
    const hearts = to === 'forest' ? woods.maxHearts : to === 'pass' ? pass.maxHearts : 0;
    hud.setHearts(hearts, hearts);
    hud.setPlace(PLACE[to]);
    const driving = to === 'pass';
    hud.setDriving(driving, input);
    player.bot.root.visible = !driving;
    pass.driver.root.visible = driving;
    pass.active = false;
    if (driving) {
      walkZoom = cam.zoom;
      // A tall phone screen sees little sideways, so the camera sits further back there.
      cam.zoom = phone && innerHeight > innerWidth ? 1.7 : 1.45;
      pass.begin();
      quests.drive.tries++;
      player.pos.set(vehicle.x, vehicle.y, vehicle.z);
      hud.showHelp('<b>W</b> gas, <b>S</b> reverse, <b>A</b> <b>D</b> to steer<br><b>Shift</b> boost, <b>Space</b> brake, <b>Esc</b> back to the island');
    } else if (from === 'pass') {
      cam.zoom = walkZoom;
      parkJeep();
      const x = SPOTS.jeep.x + 2.4;
      const z = SPOTS.jeep.z + 1.2;
      player.pos.set(x, height(x, z), z);
      player.face = 0;
    } else if (to === 'forest') {
      woods.reset();
      player.pos.set(WOOD.entry.x, height(WOOD.entry.x, WOOD.entry.z), WOOD.entry.z);
      player.face = Math.PI;
    } else {
      const g = land.gate;
      const x = g.x - g.inX * 2.6;
      const z = g.z - g.inZ * 2.6;
      player.pos.set(x, height(x, z), z);
      player.face = Math.atan2(-g.inX, -g.inZ);
    }
    player.vel.set(0, 0, 0);
    player.bot.root.position.copy(player.pos);
    armed = false;
    cam.update(player.pos, 0, true);
    grass.focusOn(player.pos.x, player.pos.z - 3);
  };

  // ?spot=beams|blocks|shrine|gem starts Pip at that place (for screenshots and the video).
  const SPOT_AT: Record<string, { x: number; z: number; forest: boolean }> = {
    beams: { x: WOOD.beams.x + 6, z: WOOD.beams.z + 7, forest: true },
    blocks: { x: WOOD.blocks.x - 3, z: WOOD.blocks.z + 7, forest: true },
    shrine: { x: WOOD.shrine.x, z: WOOD.shrine.z + 6, forest: true },
    gem: { x: SPOTS.chests[0]!.x + 1.5, z: SPOTS.chests[0]!.z + 2.5, forest: false },
  };
  const spot = SPOT_AT[params.get('spot') ?? ''];
  if (spot) {
    if (spot.forest) warp.onSwitch?.('forest');
    player.pos.set(spot.x, height(spot.x, spot.z), spot.z);
    player.bot.root.position.copy(player.pos);
    cam.update(player.pos, 0, true);
    grass.focusOn(player.pos.x, player.pos.z - 3);
    (window as unknown as { __island: unknown }).__island = { puzzles, player, woods, gems };
  }
  warp.progress = () => {
    const { t, p } = here();
    // Ready once the nearest ground tiles and their plants are in, and the grass is baked.
    const built = t.tiles.length - t.pending;
    // The jeep covers the whole pass in a minute, so all of it is built before the iris opens.
    const want = area === 'pass' ? t.tiles.length : Math.min(9, t.tiles.length);
    const ground = want ? Math.min(1, built / want) : 1;
    const plants = p.hasWork() ? 0.7 : 1;
    const blades = grass.pending === 0 ? 1 : 0.6;
    return ground * plants * blades;
  };
  const checkGates = () => {
    if (warp.busy || quests.talking) return;
    const p = player.pos;
    const gate = area === 'island' ? land.gate : WOOD.gate;
    const d = Math.hypot(p.x - gate.x, p.z - gate.z);
    if (!armed) {
      if (d > 2) armed = true;
      return;
    }
    if (d < 0.95) {
      const s = new Vector3(p.x, p.y + 0.6, p.z).project(cam.camera);
      warp.cx = (s.x * 0.5 + 0.5) * innerWidth;
      warp.cy = (0.5 - s.y * 0.5) * innerHeight;
      warp.start(area === 'island' ? 'forest' : 'island');
    }
  };

  const leavePass = () => {
    if (area !== 'pass' || warp.busy) return;
    const s = new Vector3(vehicle.x, vehicle.y + 0.8, vehicle.z).project(cam.camera);
    warp.cx = (s.x * 0.5 + 0.5) * innerWidth;
    warp.cy = (0.5 - s.y * 0.5) * innerHeight;
    warp.start('island');
  };
  hud.onLeave = leavePass;
  /** Near the parked jeep: offer a drive. */
  const checkJeep = () => {
    if (area !== 'island' || warp.busy || quests.talking || gems.near || puzzles.near || quests.nearestName !== null) return;
    const p = player.pos;
    if (Math.hypot(p.x - vehicle.x, p.z - vehicle.z) > 3.1) return;
    hud.prompt('Drive the jeep to Ember Pass');
    if (input.took('e', 'enter', 'talk')) {
      const s = new Vector3(vehicle.x, vehicle.y + 0.8, vehicle.z).project(cam.camera);
      warp.cx = (s.x * 0.5 + 0.5) * innerWidth;
      warp.cy = (0.5 - s.y * 0.5) * innerHeight;
      warp.start('pass');
    }
  };

  // ---- the scheduler ------------------------------------------------------
  const fs = createScheduler({ budgetMs: 10, policy: 'priority-aging' });
  let time = 0;
  let dt = 0;
  let frames = 0;
  const pipScreen = new Vector3();
  const camTarget = new Vector3();

  // The jeep runs before the player job, so the camera follows where it is this frame.
  /** True when the bench or the panel has made this job heavy (pressure above x1). */
  const heavier = (name: string) => (fs.job(name)?.heavy ?? 1) > 1;
  fs.submit({
    name: 'jeep',
    mandatory: true,
    about: "Drives the jeep in Ember Pass: the main app's suspension and jump physics, the canyon walls, falls, checkpoints and the finish.",
    hasWork: () => area === 'pass',
    run: ctx => {
      if (area !== 'pass') return;
      pass.active = !warp.busy;
      if (input.took('escape')) leavePass();
      pass.drive(Math.min(ctx.dt, 0.1), warp.busy ? { throttle: 0, steer: 0, brake: true } : input.drive());
      player.pos.set(vehicle.x, vehicle.y, vehicle.z);
      hud.dash(pass.kmh, pass.clock, pass.best);
    },
  });

  fs.submit({
    name: 'player',
    mandatory: true,
    about: 'Input, walking, hopping, talking, picking things up and the scene change.',
    run: ctx => {
      dt = ctx.dt;
      time += ctx.dt;
      frames++;
      // Loading screen: the picture is hidden, so the scheduler gets a much bigger
      // budget (like a console game's load screen) and the user's own budget comes back after.
      if (warp.state === 'loading' && loadBudget === null) {
        loadBudget = fs.budgetMs;
        fs.budgetMs = Math.max(loadBudget, 45);
      } else if (warp.state !== 'loading' && loadBudget !== null) {
        fs.budgetMs = loadBudget;
        loadBudget = null;
      }
      if (area !== 'pass') {
        player.update(input, ctx.dt, time);
        quests.update(input, ctx.dt);
        if (area === 'forest') puzzles.collide(player, ctx.dt);
        gems.check(input, player, quests.talking || warp.busy || quests.nearestName !== null);
        if (area === 'forest') puzzles.check(input, player, quests.talking || warp.busy || gems.near, woods.corePos, woods.coreTaken);
        checkJeep();
        checkGates();
      } else hud.prompt(null);
      warp.update(ctx.dt);
      if (warp.busy) player.canMove = false;
      // While driving, the camera looks a little ahead of the jeep.
      camTarget.copy(player.pos);
      if (area === 'pass') {
        const ahead = Math.max(-4, Math.min(9, vehicle.speed * 0.32));
        camTarget.x += vehicle.forwardX * ahead;
        camTarget.z += vehicle.forwardZ * ahead;
      }
      cam.update(camTarget, ctx.dt);
      cam.camera.updateMatrixWorld();
      look.follow(cam.camera.position, player.pos);
      grass.focusOn(player.pos.x, player.pos.z - 3);
      grass.view(cam.camera);
      // Leaves in front of Pip open up so Pip stays in view (Bruno's see-through).
      pipScreen.set(player.pos.x, player.pos.y + 0.6, player.pos.z);
      const dist = cam.camera.position.distanceTo(pipScreen);
      pipScreen.project(cam.camera);
      const foliage = here().f;
      foliage.update(ctx.dt, pipScreen.x * 0.5 + 0.5, 0.5 - pipScreen.y * 0.5, dist);
      input.endFrame();
    },
  });
  fs.submit({
    name: 'tiles',
    priority: 3,
    costHintMs: 3,
    color: '#8cc45a',
    about: 'Builds ground, one 20 m tile per turn, nearest first: the area Pip is in, then the others in the background.',
    hasWork: () => regions.some(r => r.t.hasWork()),
    run: ctx => {
      const first = here().t;
      const t = first.hasWork() ? first : regions.find(r => r.t.hasWork())!.t;
      // Behind the loading screen it takes several tiles per turn.
      const n = warp.state === 'loading' && t === first ? 4 : 1;
      for (let i = 0; i < n && t.hasWork(); i++) t.buildNext(ctx.extra);
    },
  });
  fs.submit({
    name: 'props',
    priority: 2,
    costHintMs: 3,
    color: '#5f9e44',
    about: "Plants Bruno's trees, bushes, flowers and rocks on each finished ground tile.",
    hasWork: () => regions.some(r => r.p.hasWork()),
    run: ctx => {
      const first = here().p;
      const p = first.hasWork() ? first : regions.find(r => r.p.hasWork())!.p;
      const n = warp.state === 'loading' && p === first ? 4 : 1;
      for (let i = 0; i < n && p.hasWork(); i++) p.buildNext(ctx.extra);
    },
  });
  fs.submit({
    name: 'grass',
    priority: 3,
    costHintMs: 1.5,
    color: '#b5d06a',
    about: `Bakes the ground under Bruno's grass field (${grass.blades.toLocaleString()} blades) as Pip walks.`,
    hasWork: () => grass.pending > 0,
    // Right after a scene change there is a whole field to bake, so it takes bigger bites.
    // While the screen is dark nobody sees a slow frame, so it bakes in much bigger bites.
    // The jeep outruns Pip, so in the pass it bakes faster too.
    run: ctx => grass.layout(warp.state === 'loading' ? 24 : area === 'pass' ? 8 : ctx.extra || grass.pending > 20 ? 6 : 2),
  });
  fs.submit({
    name: 'sea',
    priority: 1,
    costHintMs: 1,
    color: '#3fb6c8',
    about: 'Measures how deep the sea is, row by row, for the shore foam and colour.',
    hasWork: () => water.hasWork() || heavier('sea'),
    run: ctx => water.bake(ctx.extra ? 8 : 3, ctx.extra),
  });
  fs.submit({
    name: 'bots',
    priority: 4,
    costHintMs: 0.4,
    color: '#d9a53a',
    about: 'Animates the island bots, the items and the shimmer in the ruins arch.',
    run: () => {
      if (area === 'island') quests.animate(time, dt);
      land.gate.veil.material.opacity = 0.32 + Math.sin(time * 2.2) * 0.1;
      // Parts that were added or swapped (marks, items) get Bruno's shading too.
      if (frames % 30 === 0) shadeModels();
    },
  });
  const fighting = () => area === 'forest' && !warp.busy && !quests.talking;
  fs.submit({
    name: 'goons',
    priority: 3,
    costHintMs: 0.4,
    color: '#e0362b',
    about: 'The Clinkers in the Tanglewood: keep their distance, back off, strafe, wind up and fire. Cool down once the core is taken.',
    hasWork: () => area === 'forest',
    run: ctx => woods.updateGoons(Math.min(ctx.sinceLastRun, 0.1), time, fighting()),
  });
  fs.submit({
    name: 'fireballs',
    priority: 5,
    costHintMs: 0.3,
    color: '#ff8a2a',
    about: 'Moves every fireball in the air, splashes it on the ground and checks if Pip was hit. Uses the time since its last turn, so a skipped frame catches up.',
    hasWork: () => area === 'forest',
    run: ctx => woods.updateBalls(Math.min(ctx.sinceLastRun, 0.1), time),
  });
  fs.submit({
    name: 'embers',
    priority: 0,
    costHintMs: 0.3,
    color: '#ffc070',
    about: 'Hot bits that trail the fireballs and burst on a splash. Pure decoration, first to go when the frame is full.',
    hasWork: () => area === 'forest',
    run: ctx => woods.updateEmbers(ctx.sinceLastRun),
  });
  const racing = () => area === 'pass';
  fs.submit({
    name: 'cannons',
    priority: 3,
    costHintMs: 0.3,
    color: '#c8452f',
    about: 'The cannon Clinkers on the Ember Pass walls: turn to the jeep, wind up and lob a shell where it is heading.',
    hasWork: racing,
    run: ctx => pass.aim(Math.min(ctx.sinceLastRun, 0.1), time),
  });
  fs.submit({
    name: 'shells',
    priority: 5,
    costHintMs: 0.3,
    color: '#ff6a2a',
    about: 'Moves the cannon shells, bursts them on the ground and checks if the jeep was hit. Uses the time since its last turn, so a skipped frame catches up.',
    hasWork: racing,
    run: ctx => pass.updateShells(Math.min(ctx.sinceLastRun, 0.1), time),
  });
  fs.submit({
    name: 'dust',
    priority: 0,
    costHintMs: 0.2,
    color: '#d8b48a',
    about: 'Dust behind the wheels and sparks from the shells and wall scrapes. Decoration, first to go when the frame is full.',
    hasWork: racing,
    run: ctx => pass.updatePuffs(Math.min(ctx.sinceLastRun, 0.25)),
  });
  fs.submit({
    name: 'gems',
    priority: 2,
    costHintMs: 0.1,
    color: '#e0b44a',
    about: 'Makes the gem crystals glow, and lifts and spins one when Pip takes it.',
    run: ctx => gems.animate(ctx.sinceLastRun, time),
  });
  fs.submit({
    name: 'puzzles',
    priority: 3,
    costHintMs: 0.2,
    color: '#ffd98a',
    about: 'The shrine puzzles: turns the mirrors, traces the light beam cell by cell, slides the stone blocks, lights the pads and sinks the seal. Pushing and the talk button stay in the player job.',
    hasWork: () => area === 'forest',
    run: ctx => puzzles.update(Math.min(ctx.sinceLastRun, 0.1), time, ctx.extra),
  });
  // Footsteps, hops and landings come from how Pip moves, worked out in the audio job.
  let stepDist = 0;
  let wasUp = false;
  const lastStep = new Vector3();
  fs.submit({
    name: 'audio',
    priority: 4,
    costHintMs: 0.3,
    color: '#7fb8e8',
    about: 'Sound: plays queued effects panned by where they are on screen, footsteps, the jeep engine, and the sea, wind, leaves and creaks around Pip. No music. Drops a sound that waited over 0.25 s.',
    hasWork: () => sound.running,
    run: ctx => {
      const dt = Math.min(ctx.sinceLastRun, 0.25);
      const p = player.pos;
      const up = player.airborne;
      const driving = area === 'pass';
      sound.engine.on = driving && !warp.busy;
      sound.engine.rpm = Math.abs(vehicle.speed) / 24;
      sound.engine.load = driving ? Math.abs(input.drive().throttle) : 0;
      if (!driving && up && !wasUp && !warp.busy) sound.play('hop', p);
      if (!driving && !up && wasUp) sound.play('land', p);
      wasUp = up;
      if (!driving && !up && !warp.busy) {
        stepDist += Math.hypot(p.x - lastStep.x, p.z - lastStep.z);
        if (stepDist > 50) stepDist = 0;
        const stride = player.speed > 5 ? 0.95 : 0.7;
        if (stepDist > stride && player.speed > 0.6) {
          stepDist = 0;
          sound.play('step', p, groundAt(p.x, p.z) === 'grass' ? 1 : 0);
        }
      }
      lastStep.copy(p);
      // How close the sea is: the island edge sits around 60 m from the middle.
      const r = Math.hypot(p.x, p.z);
      const sea = area === 'island' ? Math.min(1, Math.max(0.15, (r - 20) / 40)) : 0;
      const gust = 0.5 + 0.5 * Math.sin(time * 0.31) * Math.sin(time * 0.17 + 2);
      sound.update(dt, cam.camera, cam.camera.position, { area, sea, gust });
    },
  });
  fs.submit({
    name: 'sparkles',
    priority: 1,
    costHintMs: 0.2,
    color: '#f6c84c',
    about: 'Sparkles around things to find, and confetti in the finale.',
    run: ctx => {
      sparkles.update(ctx.sinceLastRun, ctx.extra);
      confetti.update(ctx.sinceLastRun, ctx.extra);
    },
  });
  const markers = (): Marker[] => [
    { x: player.pos.x, z: player.pos.z, color: '#e8833a', size: 0 },
    ...quests.npcs.map(n => ({ x: n.home.x, z: n.home.z, color: n.color, size: 6 })),
    ...quests.items.filter(i => !i.taken && !inForest(i.pos.x)).map(i => ({ x: i.pos.x, z: i.pos.z, color: '#f6c84c', size: 4 })),
    { x: SPOTS.lighthouse.x, z: SPOTS.lighthouse.z, color: quests.s.lit ? '#ffd36b' : '#ffffff', size: 8, ring: true },
    { x: land.gate.x, z: land.gate.z, color: '#7fdc9a', size: 5, ring: true },
    { x: SPOTS.jeep.x, z: SPOTS.jeep.z, color: '#b8492f', size: 5 },
    ...gems.list.filter(g => !g.taken && !inForest(g.x)).map(g => ({ x: g.x, z: g.z, color: '#7fe0ee', size: 4 })),
  ];
  fs.submit({
    name: 'minimap',
    priority: 1,
    every: 3,
    costHintMs: 1,
    color: '#c59ee6',
    about: 'Paints the round map: the ground a few rows per turn, then markers every 3 frames.',
    hasWork: () => area === 'island',
    run: ctx => {
      if (!minimap.baked || ctx.extra) minimap.bakeRows(lite ? 6 : 10, ctx.extra && minimap.baked);
      if (!ctx.extra) minimap.draw(markers(), player.face);
    },
  });
  fs.submit({
    name: 'sky',
    priority: 0,
    every: 2,
    costHintMs: 0.3,
    color: '#bfe3f2',
    about: "Repaints Bruno's sky panorama with drifting clouds on the GPU.",
    run: () => look.paintSky(renderer, time),
  });
  // Bench pressure on the GPU, like the main app's GPU pressure: each heavy
  // copy (x2 and up) renders the scene again, shadows included, into a hidden
  // half-size target. At x1 it never runs, so normal play is unchanged. It is
  // synthetic test load, not part of the game.
  const loadRT = new RenderTarget(1, 1, { depthBuffer: true });
  const drawn = new Vector2();
  fs.submit({
    name: 'gpu load',
    priority: 0,
    costHintMs: 1.5,
    color: '#8a8a8a',
    about: 'Test load for the bench: each pressure step above x1 renders the scene once more off screen. Synthetic.',
    hasWork: () => heavier('gpu load'),
    run: ctx => {
      if (!ctx.extra) return;
      renderer.getDrawingBufferSize(drawn);
      const w = Math.max(1, Math.round(drawn.x / 2));
      const h = Math.max(1, Math.round(drawn.y / 2));
      if (loadRT.width !== w || loadRT.height !== h) loadRT.setSize(w, h);
      renderer.setRenderTarget(loadRT);
      renderer.render(scene, cam.camera);
      renderer.setRenderTarget(null);
    },
  });
  fs.submit({
    name: 'draw',
    mandatory: true,
    last: true,
    about: 'Uploads what changed and renders the frame. Never skipped.',
    run: () => {
      islandFoliage.flush();
      forestFoliage.flush();
      passFoliage.flush();
      water.flush();
      grass.flush();
      renderer.render(scene, cam.camera);
    },
  });

  const panel = createPanel(fs, {
    title: `Frameslice · island (${backend})`,
    closed: phone && !params.has('panel'),
    info: () => ({
      page: '/demo-game',
      backend,
      quality,
      screen: `${innerWidth}x${innerHeight}`,
      pixelRatio: renderer.getPixelRatio(),
      drawnPixels: `${canvas.width}x${canvas.height}`,
      phone,
      grassField: `${grassSize} m`,
      gpuTime: 'not measured; outsideMs is frame time minus scheduled work (drawing and the browser)',
    }),
    assistant: {
      endpoint: '/api/island',
      context: () => ({
        game: 'Beacon Island',
        backend,
        area,
        story: quests.summary(),
        groundTilesLeft: islandTerrain.pending + forestTerrain.pending + passTerrain.pending,
        grassField: `${grassSize} m`,
        trees: islandProps.trees + forestProps.trees + passProps.trees,
        hearts: area === 'forest' ? woods.hearts : area === 'pass' ? pass.hearts : null,
        drivingTrial:
          area === 'pass'
            ? { kmh: pass.kmh, seconds: Math.round(pass.clock), checkpoint: pass.checkpoint, shellsInAir: pass.flying, hits: pass.hits, falls: pass.falls }
            : { best: Number.isFinite(quests.drive.best) ? Math.round(quests.drive.best) : null, tries: quests.drive.tries },
        fireballsInAir: woods.flying,
        gems: `${gems.found}/${gems.total}`,
        shrinePuzzles: { beam: puzzles.beamSolved, blocks: puzzles.blocksSolved, sealed: puzzles.sealed },
        sound: sound.running ? (sound.muted ? 'muted' : `on, ${Math.round(sound.volume * 100)}%`) : 'waiting for a tap',
        soundsPlayed: sound.played,
        soundsDropped: sound.dropped,
      }),
    },
  });

  // Quality and renderer. Both apply on reload, since they size the scenery at start.
  const gfx = panel.gui.addFolder('Graphics');
  const reloadWith = (key: string, value: string | null) => {
    const q = new URLSearchParams(location.search);
    if (value === null) q.delete(key);
    else q.set(key, value);
    q.delete('auto');
    location.search = q.toString();
  };
  const gctl = { quality: qualityParam === 'low' ? 'low' : 'auto', renderer: forceWebGLChosen ? 'webgl' : rendererParam === 'webgpu' ? 'webgpu' : 'auto' };
  gfx.add(gctl, 'quality', { 'Auto (low on phones)': 'auto', 'Low (weak GPUs)': 'low' }).name('Quality').onChange((v: string) => reloadWith('quality', v === 'auto' ? null : v));
  gfx.add(gctl, 'renderer', { 'Auto (WebGPU, falls back)': 'auto', WebGL2: 'webgl', 'WebGPU (never fall back)': 'webgpu' }).name('Renderer').onChange((v: string) => reloadWith('renderer', v === 'auto' ? null : v));
  if (!phone) gfx.close();

  // Sound controls in the panel. The button on the quest card does the same as Mute.
  const snd = panel.gui.addFolder('Sound');
  const sctl = { muted: sound.muted, volume: sound.volume };
  snd.add(sctl, 'muted').name('Mute').onChange((v: boolean) => {
    sound.start();
    sound.setMuted(v);
    hud.setMuted(v);
  }).listen();
  snd.add(sctl, 'volume', 0, 1, 0.05).name('Volume').onChange((v: number) => {
    sound.start();
    sound.setVolume(v);
  });
  const muteFromCard = hud.onMute;
  hud.onMute = () => {
    muteFromCard?.();
    sctl.muted = sound.muted;
  };
  snd.close();

  addEventListener('resize', () => {
    renderer.setSize(innerWidth, innerHeight, false);
    cam.camera.aspect = innerWidth / innerHeight;
    cam.camera.updateProjectionMatrix();
  });

  // For screenshots and tests: window.island exposes the game objects.
  Object.assign(window, {
    island: {
      fs,
      player,
      quests,
      cam,
      input,
      land,
      grass,
      warp,
      woods,
      gems,
      sound,
      look,
      terrain: islandTerrain,
      props: islandProps,
      forest: { terrain: forestTerrain, props: forestProps },
      pass,
      vehicle,
      jeep,
      passArea: { terrain: passTerrain, props: passProps },
      get area() {
        return area;
      },
      goto(to: Area) {
        warp.start(to);
      },
    },
  });
  renderer.setAnimationLoop(() => fs.tick());
  watchSpeed(backend, hud, fs);
  document.title = 'Beacon Island · Frameslice';
  document.body.dataset.ready = '1';
}

/**
 * Same idea as the main app's "WebGPU too slow" check: some integrated GPUs
 * (Intel UHD 630 on Linux is one) run WebGPU at a few frames a second but
 * WebGL 2 at full speed. After a short warm-up, take the median frame time; if
 * WebGPU is that slow, reload once on WebGL 2. If WebGL 2 is still slow on a
 * desktop at full quality, reload once at low quality. ?renderer=webgpu or a
 * chosen ?quality turns the matching step off. Each step runs once per tab.
 */
function watchSpeed(backend: string, hud: Hud, fs: Kit) {
  const notes: Record<string, string> = {
    webgl: 'WebGPU was very slow on this GPU, so the island switched to WebGL 2.',
    low: 'This GPU struggled, so the island switched to low quality. The Graphics folder in the panel changes it back.',
  };
  const auto = params.get('auto');
  const note = auto ? notes[auto] : undefined;
  if (note) setTimeout(() => hud.showHelp(note, 7000), 1500);
  // Let shaders compile and the first bakes finish, then judge the frames the
  // scheduler itself measured (its last ~2 s). A bench or a hidden tab waits.
  let start = performance.now();
  const check = () => {
    if (document.hidden || fs.isBenching) {
      start = performance.now();
      setTimeout(check, 1000);
      return;
    }
    if (performance.now() - start < 9000) {
      setTimeout(check, 500);
      return;
    }
    const s = fs.stats();
    if (s.window < 5) {
      setTimeout(check, 1000);
      return;
    }
    const ms = s.avgMs;
    const q = new URLSearchParams(location.search);
    const tried = sessionStorage.getItem('island-speed') ?? '';
    if (backend === 'WebGPU' && rendererParam !== 'webgpu' && ms > 50 && !tried.includes('webgl')) {
      sessionStorage.setItem('island-speed', tried + 'webgl');
      q.set('renderer', 'webgl');
      q.set('auto', 'webgl');
      location.search = q.toString();
    } else if (!low && !qualityParam && ms > 40 && !tried.includes('low')) {
      sessionStorage.setItem('island-speed', tried + 'low');
      q.set('quality', 'low');
      q.set('auto', 'low');
      location.search = q.toString();
    }
  };
  setTimeout(check, 500);
}

main().catch(err => {
  console.error(err);
  const p = document.createElement('pre');
  p.style.cssText = 'position:fixed;inset:20px;color:#3b2f27;white-space:pre-wrap;font:14px ui-monospace,monospace';
  p.textContent = `Beacon Island could not start.\n\n${String(err?.stack ?? err)}`;
  document.body.appendChild(p);
});
