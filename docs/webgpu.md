# WebGPU

WebGPU is the browser's newer GPU API, shaped like the modern native APIs
(Vulkan, Metal, Direct3D 12). Chrome turned it on by default on Windows, Mac
and ChromeOS in 2023, and Safari in 2025. On many Linux setups it still sits
behind the "Unsafe WebGPU" flag, which is why your PC needed it.

## What you need to know first

- **You build objects up front, then use them.** A *pipeline* holds the
  shaders and every fixed setting of a draw. A *bind group* holds the buffers
  and textures a shader reads. Building them is slow and checked once; using
  them is cheap.
- **You record work, then submit it.** Draws go into a *command encoder*. When
  the frame is recorded you hand the finished *command buffer* to the *queue*.
  Nothing reaches the GPU before `queue.submit()`.
- **Shaders are WGSL**, a new language written for WebGPU.
- **Compute shaders are built in.** The GPU can run any parallel job, not only
  draw triangles.
- **Finishing is a promise.** `queue.onSubmittedWorkDone()` resolves when the
  GPU has finished everything submitted so far.

## The objects and how they connect

```mermaid
flowchart LR
  GPU["navigator.gpu"] --> AD["Adapter<br/>(one real GPU)"]
  AD --> DEV["Device<br/>(your connection to it)"]
  DEV --> Q["Queue"]
  DEV --> SM["Shader module<br/>(WGSL)"]
  DEV --> BGL["Bind group layout"]
  SM --> PL["Render pipeline"]
  BGL --> PL
  DEV --> BUF["Buffers, textures"]
  BUF --> BG["Bind group"]
  BGL --> BG
  DEV --> ENC["Command encoder"]
  ENC --> PASS["Render pass<br/>setPipeline, setBindGroup, draw"]
  PL --> PASS
  BG --> PASS
  PASS --> CB["Command buffer"]
  CB --> Q
```

## From a JavaScript call to pixels

```mermaid
flowchart TD
  A["Your JS<br/>pass.draw(), queue.submit()"] --> B["Renderer process<br/>light checks, serialises the commands"]
  B -->|shared memory| C["GPU process: Dawn"]
  C --> D1["Vulkan (Linux, Android)"]
  C --> D2["Direct3D 12 (Windows)"]
  C --> D3["Metal (Mac)"]
  D1 --> E["GPU driver (Mesa Vulkan for your Intel UHD 630)"]
  E --> F["GPU draws into the canvas texture"]
  F --> G["Hand the texture to the compositor"]
  G --> H["Compositor shows it"]
```

Dawn is Chrome's WebGPU library, the WebGPU version of ANGLE. Safari uses
Apple's own implementation on Metal, and Firefox uses wgpu, written in Rust.

The last two boxes are where your PC loses a second per frame. More on that
below.

## The same triangle, WebGPU style

```js
// setup, once
const adapter = await navigator.gpu.requestAdapter();
const device = await adapter.requestDevice();
const ctx = canvas.getContext('webgpu');
ctx.configure({ device, format: navigator.gpu.getPreferredCanvasFormat() });

const module = device.createShaderModule({ code: wgsl });
const pipeline = device.createRenderPipeline({
  layout: 'auto',
  vertex: { module, entryPoint: 'vs', buffers: [{ arrayStride: 8,
    attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x2' }] }] },
  fragment: { module, entryPoint: 'fs',
    targets: [{ format: navigator.gpu.getPreferredCanvasFormat() }] },
});
const buf = device.createBuffer({ size: positions.byteLength,
  usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
device.queue.writeBuffer(buf, 0, positions);
```

```js
// every frame
const enc = device.createCommandEncoder();
const pass = enc.beginRenderPass({ colorAttachments: [{
  view: ctx.getCurrentTexture().createView(),
  loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }] });
pass.setPipeline(pipeline);   // everything the draw needs, in one object
pass.setVertexBuffer(0, buf);
pass.draw(3);
pass.end();
device.queue.submit([enc.finish()]); // now the GPU gets it
```

More code for one triangle than WebGL 2, and less work per frame for a big
scene: the per-frame part only picks prepared objects, so there are far fewer
checks than with WebGL's switches.

## Shaders: WGSL

The same two shaders as the [WebGL 2 page](webgl2), in one WGSL module:

```wgsl
@vertex
fn vs(@location(0) position: vec2f) -> @builtin(position) vec4f {
  return vec4f(position, 0.0, 1.0);
}

@group(0) @binding(0) var<uniform> color: vec4f;

@fragment
fn fs() -> @location(0) vec4f {
  return color;
}
```

```glsl
#version 300 es
// GLSL needs two separate programs for the same thing
in vec2 position;
void main() { gl_Position = vec4(position, 0.0, 1.0); }
// ---
precision highp float;
uniform vec4 color;
out vec4 outColor;
void main() { outColor = color; }
```

`@group(0) @binding(0)` is the bind group slot: the shader says where its
inputs come from, and the pipeline layout must match. Mistakes are caught when
the pipeline is built, not at draw time.

**In Frameslice** the shaders are written once in three.js TSL. On WebGPU,
three.js turns them into WGSL; on WebGL 2, into GLSL.

## Compute

```wgsl
@group(0) @binding(0) var<storage, read_write> heights: array<f32>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  heights[id.x] = sin(f32(id.x) * 0.1);
}
```

```js
pass = enc.beginComputePass();
pass.setPipeline(computePipeline);
pass.setBindGroup(0, bindGroup);
pass.dispatchWorkgroups(Math.ceil(count / 64)); // 64 threads per group
pass.end();
```

**In Frameslice** there is no compute pass yet. The grass job bakes its
ground map on the CPU and uploads it as a texture, so the scene works the same
on WebGL 2. Moving that bake into a compute shader is a natural next step on
WebGPU only.

## Knowing when the GPU is done

```js
device.queue.submit([commands]);
await device.queue.onSubmittedWorkDone(); // GPU finished everything so far
```

**In Frameslice** this is how `ThreeAdapter.runBatch()` knows a batch is
finished. The scheduler keeps two batches in flight at most, so the CPU never
queues more than two frames ahead of the GPU.

## Timing the GPU

With the `timestamp-query` feature, a pass can write the GPU clock when it
starts and ends:

```js
const device = await adapter.requestDevice({ requiredFeatures: ['timestamp-query'] });
const qs = device.createQuerySet({ type: 'timestamp', count: 2 });
const pass = enc.beginRenderPass({ ...desc,
  timestampWrites: { querySet: qs, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } });
// ... draws, pass.end()
enc.resolveQuerySet(qs, 0, 2, resolveBuf, 0);
// copy to a mappable buffer, then: await readBuf.mapAsync(GPUMapMode.READ)
```

The result comes back a frame or two later. Browsers round it to
microseconds (or coarser) so it cannot be used to fingerprint a device.

**In Frameslice** three.js does the timestamp work (`trackTimestamp: true`)
and `collectTimestamps()` in `packages/adapter-three/src/three-adapter.ts`
reads the results in the background, one read at a time, and keeps the newest
time per job. That is the "GPU ms" on the Control room and in the bench.

One caution from your PC: a timestamp measures from the start to the end of
the pass on the GPU. If the GPU has to wait inside the pass (for the canvas
texture to come back from the compositor, say), the wait is counted too. Your
WebGPU bench showed about 1,100 ms of "GPU time" for a scene that WebGL 2
draws in a few milliseconds, so on that path the number most likely includes
the browser's wait, not only our draws.

## Errors and lost devices

```js
device.lost.then(info => console.log(info.reason, info.message));
device.addEventListener('uncapturederror', e => console.log(e.error.message));
```

**In Frameslice** both feed the fault check in `startScene()`
(`apps/demo/src/live.ts`). Five GPU errors, three failed batches in a row or a
lost device restart the scene on WebGL 2, and the renderer card says why.

## Why WebGPU runs at 1 fps on your PC

Your chrome://gpu, in the parts that matter:

| Line | What it means |
|---|---|
| `WebGPU: Hardware accelerated` | Dawn found your real Intel GPU through Vulkan. Not a software fallback. |
| `Vulkan: Disabled`, `Skia Backend: GaneshGL` | The browser itself draws the page with OpenGL, not Vulkan. |
| `WebGPU interop: Disabled` | There is no fast way to share a Vulkan picture with the OpenGL compositor. |
| `finish_gl_before_dawn_vulkan_image_access` (driver workaround) | Before Dawn touches a shared image, Chrome waits for all OpenGL work to finish. |

So every frame takes the long way round:

```mermaid
sequenceDiagram
  participant JS as Frameslice (JS)
  participant Dawn as Dawn (Vulkan)
  participant GL as Compositor (OpenGL)
  JS->>Dawn: submit the frame
  Dawn->>Dawn: draw into a Vulkan image
  Dawn->>GL: hand the image over (no fast interop)
  GL->>GL: wait for all GL work to finish
  GL->>GL: copy the picture, compose the page
  GL-->>Dawn: image free again
  Note over JS,GL: about 1 s per frame on your PC
```

WebGL 2 goes ANGLE → OpenGL, the same API as the compositor, so none of this
happens and it holds 60 fps. This is a browser and driver path problem on Linux
with an OpenGL compositor, and a big part of why WebGPU is still behind a flag
there. The exact cost of each step is our best reading of chrome://gpu, not
something we measured inside the browser.

What Frameslice does about it: after a 1.5 s warm-up it times the gaps between
the first eight new pictures on WebGPU. If the middle value is over 100 ms, it
restarts on WebGL 2 and the renderer card says "WebGPU too slow in this
browser, using WebGL 2". `?renderer=webgpu` skips that check, for testing.

Things that may make WebGPU fast on your PC (untested): running Chrome with
Vulkan for the whole browser (`--enable-features=Vulkan`), or an X11 session
instead of Wayland. Each changes how the whole browser draws, so treat them
as experiments.

See [WebGL 2 vs WebGPU](webgl2-vs-webgpu) for the side-by-side summary.
