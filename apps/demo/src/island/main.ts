/**
 * Beacon Island: a small original island game that uses Frameslice as a
 * package. All per-frame work is a job given to @frameslice/kit; the panel
 * from @frameslice/kit/panel shows and changes the scheduler live.
 *
 * ?webgl forces the WebGL2 backend. ?panel opens the panel at start.
 */
import {
  CanvasTexture,
  Color,
  DirectionalLight,
  Fog,
  HemisphereLight,
  NeutralToneMapping,
  PCFShadowMap,
  Scene,
  SRGBColorSpace,
  WebGPURenderer,
} from 'three/webgpu';
import { createScheduler } from '@frameslice/kit';
import { createPanel } from '@frameslice/kit/panel';
import { Clouds, Confetti, Sparkles } from './fx';
import { Grass } from './grass';
import { Hud } from './hud';
import { buildLandmarks } from './landmarks';
import { Minimap, type Marker } from './minimap';
import { FollowCamera, Input, Player } from './player';
import { Props } from './props';
import { Quests } from './quests';
import { Terrain } from './terrain';
import { Water } from './water';
import { Colliders, SPOTS } from './world';

const params = new URLSearchParams(location.search);
const phone = matchMedia('(pointer:coarse)').matches;

function skyTexture(): CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 4;
  c.height = 256;
  const g = c.getContext('2d')!;
  const grad = g.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, '#7fc3ea');
  grad.addColorStop(0.55, '#bfe3f2');
  grad.addColorStop(1, '#fbecd2');
  g.fillStyle = grad;
  g.fillRect(0, 0, 4, 256);
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  return t;
}

async function main(): Promise<void> {
  const canvas = document.getElementById('game') as HTMLCanvasElement;
  const forceWebGL = params.has('webgl') || !('gpu' in navigator);
  const renderer = new WebGPURenderer({ canvas, antialias: true, forceWebGL });
  await renderer.init();
  renderer.setPixelRatio(Math.min(devicePixelRatio, phone ? 1.5 : 2));
  renderer.setSize(innerWidth, innerHeight, false);
  renderer.toneMapping = NeutralToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  const backend = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'WebGPU' : 'WebGL2';

  const scene = new Scene();
  scene.background = skyTexture();
  scene.fog = new Fog(new Color(0xf3e6cf), 70, 190);
  const hemi = new HemisphereLight(0xe4f1ff, 0xc2a57a, 1.55);
  const sun = new DirectionalLight(0xfff0d6, 2.5);
  sun.castShadow = true;
  sun.shadow.mapSize.set(phone ? 1024 : 2048, phone ? 1024 : 2048);
  const sc = sun.shadow.camera;
  sc.left = sc.bottom = -26;
  sc.right = sc.top = 26;
  sc.near = 1;
  sc.far = 90;
  sun.shadow.bias = -0.0006;
  sun.shadow.normalBias = 0.03;
  scene.add(hemi, sun, sun.target);

  const colliders = new Colliders();
  const input = new Input(window);
  const hud = new Hud(input);
  const terrain = new Terrain();
  const props = new Props(colliders);
  terrain.onBuilt = t => props.enqueue(t);
  const land = buildLandmarks(colliders);
  const water = new Water();
  const grass = new Grass();
  const sparkles = new Sparkles();
  const confetti = new Confetti();
  const clouds = new Clouds();
  const player = new Player(colliders);
  const cam = new FollowCamera(innerWidth / innerHeight);
  const quests = new Quests(scene, land, hud, player, cam, sparkles, confetti, colliders);
  const minimap = new Minimap(hud.map);
  scene.add(terrain.group, props.group, land.group, water.mesh, grass.group, sparkles.mesh, confetti.mesh, clouds.group, player.bot.root);

  // Ground near the start is built before the first frame, so Pip never
  // stands in the void; the rest streams in through the "tiles" job.
  for (let i = 0; i < 4; i++) terrain.buildNext();
  while (props.hasWork()) props.buildNext();
  grass.follow(player.pos.x, player.pos.z);
  while (grass.hasWork()) grass.step();
  cam.update(player.pos, 0, true);

  const fs = createScheduler({ budgetMs: 10, policy: 'priority-aging' });
  let time = 0;
  let dt = 0;

  fs.submit({
    name: 'player',
    mandatory: true,
    about: 'Input, walking, hopping, talking and picking things up.',
    run: ctx => {
      dt = ctx.dt;
      time += ctx.dt;
      player.update(input, ctx.dt, time);
      quests.update(input, ctx.dt);
      grass.follow(player.pos.x, player.pos.z);
      cam.update(player.pos, ctx.dt);
      sun.position.set(player.pos.x + 18, player.pos.y + 32, player.pos.z + 14);
      sun.target.position.copy(player.pos);
      input.endFrame();
    },
  });
  fs.submit({
    name: 'tiles',
    priority: 3,
    costHintMs: 2,
    color: '#8cc45a',
    about: 'Builds island ground, one 20 m tile per turn, nearest first. Idle once all are built.',
    hasWork: () => terrain.hasWork(),
    run: ctx => terrain.buildNext(ctx.extra),
  });
  fs.submit({
    name: 'props',
    priority: 2,
    costHintMs: 2,
    color: '#5f9e44',
    about: 'Places trees, bushes and rocks on each finished ground tile.',
    hasWork: () => props.hasWork(),
    run: ctx => props.buildNext(ctx.extra),
  });
  fs.submit({
    name: 'grass',
    priority: 2,
    costHintMs: 2,
    color: '#b5d06a',
    about: 'Re-plants grass and flowers around Pip in slices after Pip walks 3 m.',
    hasWork: () => grass.hasWork(),
    run: ctx => grass.step(ctx.extra),
  });
  fs.submit({
    name: 'bots',
    priority: 4,
    costHintMs: 0.3,
    color: '#d9a53a',
    about: 'Animates the four island bots, the items and the lighthouse beam.',
    run: () => quests.animate(time, dt),
  });
  fs.submit({
    name: 'water',
    priority: 1,
    costHintMs: 1,
    color: '#3fb6c8',
    about: 'Moves the sea waves on the CPU (about 9,400 vertices).',
    run: ctx => water.update(ctx.sinceLastRun, ctx.extra),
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
    ...quests.items.filter(i => !i.taken).map(i => ({ x: i.pos.x, z: i.pos.z, color: '#f6c84c', size: 4 })),
    { x: SPOTS.lighthouse.x, z: SPOTS.lighthouse.z, color: quests.s.lit ? '#ffd36b' : '#ffffff', size: 8, ring: true },
  ];
  fs.submit({
    name: 'minimap',
    priority: 1,
    every: 3,
    costHintMs: 1,
    color: '#c59ee6',
    about: 'Paints the round map: the ground a few rows per turn, then markers every 3 frames.',
    run: ctx => {
      if (!minimap.baked || ctx.extra) minimap.bakeRows(phone ? 6 : 10, ctx.extra && minimap.baked);
      if (!ctx.extra) minimap.draw(markers(), player.face);
    },
  });
  fs.submit({
    name: 'sky',
    priority: 0,
    costHintMs: 0.1,
    color: '#bfe3f2',
    about: 'Drifts the clouds.',
    run: ctx => clouds.update(ctx.sinceLastRun, ctx.extra),
  });
  fs.submit({
    name: 'draw',
    mandatory: true,
    last: true,
    about: 'Renders the frame. Never skipped.',
    run: () => renderer.render(scene, cam.camera),
  });

  createPanel(fs, {
    title: `Frameslice · island (${backend})`,
    closed: phone && !params.has('panel'),
    assistant: {
      endpoint: '/api/island',
      context: () => ({ game: 'Beacon Island', backend, story: quests.summary(), groundTilesLeft: terrain.pending, grassBlades: grass.blades }),
    },
  });

  addEventListener('resize', () => {
    renderer.setSize(innerWidth, innerHeight, false);
    cam.camera.aspect = innerWidth / innerHeight;
    cam.camera.updateProjectionMatrix();
  });

  // For screenshots and tests: window.island exposes the game objects.
  Object.assign(window, { island: { fs, player, quests, terrain, props, grass, cam, input, land } });
  renderer.setAnimationLoop(() => fs.tick());
  document.title = 'Beacon Island · Frameslice';
  document.body.dataset.ready = '1';
}

main().catch(err => {
  console.error(err);
  const p = document.createElement('pre');
  p.style.cssText = 'position:fixed;inset:20px;color:#3b2f27;white-space:pre-wrap;font:14px ui-monospace,monospace';
  p.textContent = `Beacon Island could not start.\n\n${String(err?.stack ?? err)}`;
  document.body.appendChild(p);
});
