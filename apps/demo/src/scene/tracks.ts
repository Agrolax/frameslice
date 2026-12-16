/**
 * Bruno Simon's wheel tracks from folio-2025 (Tracks.js, MIT, see
 * THIRD_PARTY_NOTICES.md): where the wheels drive, the grass lies down and the
 * floor shows the dirt under it.
 *
 * His, as written: each wheel keeps its last 128 positions in a 128 x 1 float
 * texture (a new sample once it has moved 0.2 m and 1/30 s has passed; slot 0
 * always holds where the wheel is now). A ribbon of 128 segments is laid along
 * those samples in the vertex shader, offset sideways by the track's
 * thickness, and drawn with additive blending into one channel of a 512 x 512
 * render target. That target is a 40 m square seen from above by an
 * orthographic camera that follows the jeep. The ribbon fades in at its start,
 * out over its older half, across its width, where the wheel is off the
 * ground, and near the edge of the square. The grass and the floor read the
 * target's red channel and multiply their "how much grass" by (1 - red).
 *
 * Ours: his ground is flat at y = 0, ours is hills, so the samples are stored
 * at y = 0 and only x and z matter (the camera sees a flat sheet). He also
 * draws a wide green track under the whole car, which only his snow reads; we
 * have no snow, so we leave it out. And the pass is a scheduler job ("tracks",
 * GPU): the samples are recorded every frame whatever happens, but the target
 * is only redrawn when the job gets a turn. A starved job leaves the old
 * picture where it was in the world (the offset the grass reads moves with
 * the picture, not with the jeep), so the jeep simply stops leaving tracks
 * until the job runs again, and then the whole recent path appears at once.
 */
import {
  AdditiveBlending,
  ClampToEdgeWrapping,
  DataTexture,
  FloatType,
  LinearFilter,
  Mesh,
  MeshBasicNodeMaterial,
  OrthographicCamera,
  PlaneGeometry,
  RGBAFormat,
  RenderTarget,
  Scene,
  Vector2,
  type Node,
  type UniformNode,
  type WebGPURenderer,
} from 'three/webgpu';
import {
  Fn,
  atan,
  cos,
  float,
  mul,
  positionGeometry,
  renderGroup,
  screenUV,
  sign,
  sin,
  texture,
  uniform,
  uv,
  varying,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { renderPass } from '@frameslice/adapter-three';

const SUBDIVISIONS = 128;
const TIME_THROTTLE = 1 / 30;
const DISTANCE_THROTTLE = 0.2;

export class Track {
  readonly mesh: Mesh;
  private readonly dataTexture: DataTexture;
  /** His sample history: x, y, z, touching per slot; slot 0 is now. */
  readonly data: Float32Array;
  private lastTime = Number.NEGATIVE_INFINITY;
  private lastX = Number.POSITIVE_INFINITY;
  private lastZ = Number.POSITIVE_INFINITY;

  constructor(readonly thickness = 0.5) {
    this.data = new Float32Array(SUBDIVISIONS * 4);
    this.dataTexture = new DataTexture(this.data, SUBDIVISIONS, 1, RGBAFormat, FloatType);

    const geometry = new PlaneGeometry(1, 1, SUBDIVISIONS, 1);
    geometry.translate(0.5, 0, 0);
    const material = new MeshBasicNodeMaterial({ depthTest: false, depthWrite: false, transparent: true, blending: AdditiveBlending });

    const trackData = varying(vec4());
    const dataTexture = this.dataTexture;
    material.positionNode = Fn(() => {
      const fragmentSize = float(1).div(SUBDIVISIONS);
      const ratio = uv().x.sub(fragmentSize.mul(0.5));
      trackData.assign(texture(dataTexture, vec2(ratio, 0.5)));
      const prev = texture(dataTexture, vec2(ratio.sub(fragmentSize), 0.5));
      const angle = atan(trackData.z.sub(prev.z), trackData.x.sub(prev.x));
      const sideSign = sign(positionGeometry.y).mul(-1);
      const side = vec2(cos(angle.add(sideSign.mul(Math.PI * 0.5))), sin(angle.add(sideSign.mul(Math.PI * 0.5)))).mul(thickness);
      return vec3(trackData.x.add(side.x), trackData.y, trackData.z.add(side.y));
    })();

    material.outputNode = Fn(() => {
      const endAlpha = uv().x.smoothstep(0.5, 1).oneMinus();
      const startAlpha = uv().x.smoothstep(0, 0.05);
      const contactAlpha = trackData.a;
      const renderEdgeAlpha = mul(
        screenUV.x.remapClamp(0, 0.2, 0, 1),
        screenUV.x.remapClamp(0.8, 1, 1, 0),
        screenUV.y.remapClamp(0, 0.2, 0, 1),
        screenUV.y.remapClamp(0.8, 1, 1, 0),
      );
      const trackEdgeAlpha = uv().y.sub(0.5).abs().mul(2).oneMinus();
      const alpha = endAlpha.mul(startAlpha).mul(contactAlpha).mul(trackEdgeAlpha).mul(renderEdgeAlpha);
      return vec4(1, 0, 0, alpha);
    })();

    this.mesh = new Mesh(geometry, material);
    this.mesh.frustumCulled = false;
  }

  /** His update: shift the history by one sample when far and late enough, then write the current position. */
  update(time: number, x: number, z: number, touching: boolean): void {
    const d = this.data;
    if (time - this.lastTime > TIME_THROTTLE) {
      const dist = Math.hypot(this.lastX - x, this.lastZ - z);
      if (dist > DISTANCE_THROTTLE) {
        d.copyWithin(4, 0, (SUBDIVISIONS - 1) * 4);
        this.lastTime = time;
        this.lastX = x;
        this.lastZ = z;
      }
    }
    d[0] = x;
    d[1] = 0;
    d[2] = z;
    d[3] = touching ? 1 : 0;
    this.dataTexture.needsUpdate = true;
  }

  /** Forget the path (after a jump of position, so no ribbon is drawn across it). */
  reset(x: number, z: number): void {
    for (let i = 0; i < SUBDIVISIONS; i++) {
      this.data[i * 4] = x;
      this.data[i * 4 + 1] = 0;
      this.data[i * 4 + 2] = z;
      this.data[i * 4 + 3] = 0;
    }
    this.lastX = x;
    this.lastZ = z;
    this.dataTexture.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as MeshBasicNodeMaterial).dispose();
    this.dataTexture.dispose();
  }
}

export class Tracks {
  readonly resolution = 512;
  readonly size = 40;
  readonly halfSize = 20;
  readonly renderTarget: RenderTarget;
  /** Where the camera is looking from (the jeep), set every frame. */
  readonly focusPoint = new Vector2();
  /** Where the picture in the target was taken: moves only when the target is redrawn. */
  readonly delta: UniformNode<'vec2', Vector2>;
  readonly tracks: Track[] = [];
  /** How many times the target has been drawn. 0: nothing to read yet. */
  draws = 0;
  private readonly scene = new Scene();
  private readonly camera: OrthographicCamera;

  constructor() {
    const h = this.halfSize;
    this.camera = new OrthographicCamera(-h, h, h, -h, 0.1, 10);
    this.camera.position.y = 5;
    this.camera.rotation.x = -Math.PI * 0.5;
    this.scene.add(this.camera);
    this.renderTarget = new RenderTarget(this.resolution, this.resolution, {
      minFilter: LinearFilter,
      magFilter: LinearFilter,
      wrapS: ClampToEdgeWrapping,
      wrapT: ClampToEdgeWrapping,
      depthBuffer: false,
    });
    // Far away until the first draw, so nothing reads a track that is not there.
    this.delta = uniform(new Vector2(1e7, 1e7)).setGroup(renderGroup);
  }

  add(track: Track): Track {
    this.tracks.push(track);
    this.scene.add(track.mesh);
    return track;
  }

  /** How much the ground at this world (x, z) has been driven over, 0..1 (the red channel). */
  node(xz: Node<'vec2'>): Node<'float'> {
    const uvNode = xz.add(this.halfSize).sub(this.delta).div(this.size);
    return texture(this.renderTarget.texture, uvNode).r as unknown as Node<'float'>;
  }

  /** The "tracks" job: draw every ribbon into the target, seen from above the jeep. */
  render(r: WebGPURenderer): void {
    this.camera.position.x = this.focusPoint.x;
    this.camera.position.z = this.focusPoint.y;
    this.camera.updateMatrixWorld();
    renderPass(r, this.scene, this.camera, this.renderTarget, true, 0x000000, 0);
    this.delta.value.copy(this.focusPoint);
    this.draws++;
  }

  compile(r: WebGPURenderer): Promise<void> {
    const prev = r.getRenderTarget();
    r.setRenderTarget(this.renderTarget);
    return r.compileAsync(this.scene, this.camera).finally(() => r.setRenderTarget(prev));
  }

  dispose(): void {
    for (const t of this.tracks) t.dispose();
    this.renderTarget.dispose();
  }
}
