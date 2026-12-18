# WebGL 2 vs WebGPU

Both APIs drive the same GPU. They differ in when the work of checking and
setting up happens, and in what the GPU is allowed to do.

## One frame, side by side

WebGL 2: set switches, draw.

```mermaid
flowchart LR
  a1["bind buffer,<br/>use program,<br/>set uniforms"] --> a2["draw"] --> a3["bind texture,<br/>set uniforms"] --> a4["draw"]
```

WebGPU: record, then submit.

```mermaid
flowchart LR
  b1["begin pass"] --> b2["set pipeline<br/>and bind group,<br/>draw"] --> b3["set bind group,<br/>draw"] --> b4["end pass,<br/>queue.submit"]
```

In WebGL 2 every switch is checked when you set it, every frame. In WebGPU the
pipeline and bind groups were checked once when they were made, so a frame is
mostly "pick this, draw".

## The table

| | WebGL 2 | WebGPU |
|---|---|---|
| Based on | OpenGL ES 3.0 (2012) | Vulkan, Metal, Direct3D 12 |
| How you draw | Global state machine | Pipelines, bind groups, command buffers |
| Shader language | GLSL ES 3.00 | WGSL |
| Compute shaders | No | Yes |
| Storage buffers | No | Yes |
| When work reaches the GPU | Whenever the browser flushes | At `queue.submit()` |
| Knowing the GPU is done | `fenceSync` + polling | `queue.onSubmittedWorkDone()` |
| GPU timing | `EXT_disjoint_timer_query_webgl2` (often hidden) | `timestamp-query` feature |
| Errors | `gl.getError()`, checked by you | Error scopes, `device.lost` promise |
| Chrome's library | ANGLE | Dawn |
| Where it runs | Nearly every browser and phone | Chrome/Edge on Windows, Mac, ChromeOS, Android; Safari 26+; Linux often behind a flag |
| Frameslice on Md's PC | 60 fps | about 1 fps (see [WebGPU](webgpu)) |
| Frameslice on Md's iPhone | Works | 60 fps, GPU about 1 ms a frame |

## The same draw in both

```js
// WebGL 2
gl.useProgram(program);
gl.bindVertexArray(vao);
gl.uniform4f(colorLoc, 1, 0.6, 0.1, 1);
gl.drawArrays(gl.TRIANGLES, 0, 3);
```

```js
// WebGPU
pass.setPipeline(pipeline);
pass.setVertexBuffer(0, buf);
pass.setBindGroup(0, colorGroup);
pass.draw(3);
```

They look alike because three.js hides both. The difference is underneath:
WebGL checks each line now, WebGPU checked `pipeline` and `colorGroup` when
they were made.

## How Frameslice uses both

```mermaid
flowchart TD
  S["startScene()"] --> K{"WebGPU adapter?"}
  K -->|real GPU| WG["three.js WebGPURenderer<br/>on WebGPU (WGSL)"]
  K -->|software or none| GL["same renderer<br/>on WebGL 2 (GLSL)"]
  WG --> P{"pictures after 3 s<br/>over 300 ms each?"}
  P -->|yes| GL
  P -->|no| RUN["scheduler runs the jobs"]
  GL --> RUN
  WG -.->|"device lost,<br/>repeated GPU errors"| GL
  GL -.->|"context lost"| SIM["simulated GPU<br/>(dashboard keeps working)"]
```

- One renderer, two back ends: three.js `WebGPURenderer` picks WebGPU or
  WebGL 2 at start. The materials are TSL shader nodes, turned into WGSL or
  GLSL.
- The scheduler does not care which API is underneath. Its jobs (`terrain`,
  `grass`, `sky`, `minimap`, `weather` and the rest) go through
  `ThreeAdapter.runBatch()`, which times them with whichever GPU timer the
  browser offers.
- Waiting for the GPU: `onSubmittedWorkDone()` on WebGPU, a polled fence on
  WebGL 2. Both feed the "two frames in flight" rule.
- `?renderer=webgl` forces WebGL 2. `?renderer=webgpu` keeps WebGPU even when
  it is slow.

## Which one to use for the report's numbers

- **PC:** WebGL 2. WebGPU's frame time there is the browser's copy, not the
  scene.
- **iPhone:** WebGPU. It is fast there and has GPU timing.

Say in the report which API each number came from, because the GPU times are
measured differently on each.

## Words you'll meet

- **Adapter:** one physical GPU (or a software one) the browser offers.
- **Device:** your private connection to an adapter. Everything is made from it.
- **Pipeline:** shaders plus every fixed draw setting, built once.
- **Bind group:** the set of buffers and textures one draw reads.
- **Command buffer:** a recorded list of GPU work, sent with `queue.submit()`.
- **Render target / framebuffer:** a texture you draw into instead of the screen.
- **Compositor:** the part of the browser that puts the page, the canvas and
  everything else together into the picture you see.
- **ANGLE / Dawn:** Chrome's libraries that turn WebGL / WebGPU into the
  system's own API.
