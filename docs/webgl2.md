# WebGL 2

WebGL 2 is the browser's older GPU API. It is OpenGL ES 3.0, the phone version
of OpenGL from 2012, wrapped for JavaScript. Every browser has shipped it since
2017–2021, so it runs almost everywhere. On your PC it is the path that holds
60 fps.

## What you need to know first

- **One global state machine.** You don't build objects that describe a draw.
  You set switches on one context (which buffer, which shader, which texture,
  blending on or off), then say "draw". The draw uses whatever the switches
  are at that moment.
- **The browser checks every call.** Each call is validated before it reaches
  the driver, because a web page must not crash or read another page's memory.
- **Shaders are GLSL ES 3.00 text**, compiled while the page runs.
- **No compute shaders.** WebGL 2 can only draw triangles, lines and points.
  General GPU work has to be faked by drawing a full-screen rectangle into a
  texture.
- **The browser decides when your frame is shown.** You draw into the canvas;
  when your JavaScript task ends, the browser takes the picture.

## From a JavaScript call to pixels

```mermaid
flowchart TD
  A["Your JS<br/>gl.drawArrays()"] --> B["Renderer process<br/>validates the call,<br/>writes it to a command buffer"]
  B -->|shared memory| C["GPU process<br/>decodes the commands"]
  C --> D["ANGLE<br/>turns GL ES into the system API"]
  D --> E1["OpenGL (your Linux PC)"]
  D --> E2["Direct3D 11 (Windows)"]
  D --> E3["Metal (Mac)"]
  E1 --> F["GPU driver (Mesa for your Intel UHD 630)"]
  F --> G["GPU draws into the canvas's buffer"]
  G --> H["Compositor puts the canvas<br/>on screen with the rest of the page"]
```

Two things in that picture matter for Frameslice:

1. **Your JavaScript never talks to the GPU.** Chrome runs the GPU in its own
   process. `gl.drawArrays()` only writes a command into a shared buffer; the
   GPU process runs it later. That is why the call returns in microseconds even
   when the draw takes 10 ms.
2. **ANGLE is in the middle.** Chrome, Edge and Brave ship ANGLE, a library
   that turns GL ES calls into whatever the machine has. Your chrome://gpu says
   `ANGLE (Intel, Mesa Intel(R) UHD Graphics 630 ...)` and
   `Display type: ANGLE_OPENGL`: WebGL goes ANGLE → OpenGL → Mesa. The browser's
   compositor uses the same OpenGL, so the finished picture is already where
   the compositor wants it. No copy, no wait.

## The state machine, in code

Drawing one triangle with a colour:

```js
// WebGL 2: set switches, then draw
const gl = canvas.getContext('webgl2');

const buf = gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER, buf);                 // switch: "current buffer"
gl.bufferData(gl.ARRAY_BUFFER, positions, gl.STATIC_DRAW);

gl.useProgram(program);                              // switch: "current shader"
gl.enableVertexAttribArray(0);
gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0); // reads the bound buffer

gl.uniform4f(colorLoc, 1, 0.6, 0.1, 1);              // switch: a shader input
gl.drawArrays(gl.TRIANGLES, 0, 3);                   // uses all switches as they are now
```

The danger is hidden state. Forget to bind the right buffer before a draw and
the draw uses whatever an earlier piece of code left bound. three.js keeps a
copy of every switch so it only changes the ones that differ, because each
change costs a check in the browser and in the driver.

## Shaders: GLSL

A shader is a small program the GPU runs once per vertex (vertex shader) or
once per pixel (fragment shader).

```glsl
#version 300 es
// vertex shader: runs once per corner
in vec2 position;
void main() {
  gl_Position = vec4(position, 0.0, 1.0);
}
```

```glsl
#version 300 es
// fragment shader: runs once per pixel
precision highp float;
uniform vec4 color;
out vec4 outColor;
void main() {
  outColor = color;
}
```

The text is compiled when the page calls `gl.compileShader` and
`gl.linkProgram`. The first frames of Frameslice are slow partly for this
reason: every material is compiled the first time it is drawn.

**In Frameslice** nobody writes GLSL by hand. The materials are written in
three.js TSL (shader nodes in JavaScript, in `apps/demo/src/scene/*.ts`), and
three.js turns them into GLSL when the page is on WebGL 2 and into WGSL when
it is on WebGPU. That is how one scene runs on both.

## Drawing into textures (render targets)

You can point the draws at a texture instead of the screen
(`gl.bindFramebuffer`). Frameslice does this for the sky, the minimap and the
main scene (`RenderTarget` in `apps/demo/src/scene/index.ts`), then puts them
together in a final pass. Each of those is a separate job the scheduler can
run or hold back.

## Knowing when the GPU is done

The CPU runs ahead of the GPU. To know a frame is finished you need a fence:

```js
const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
gl.flush();
// later, without blocking:
const r = gl.clientWaitSync(sync, 0, 0); // ALREADY_SIGNALED when done
```

`gl.finish()` also waits, but it freezes the page until the GPU is idle.

**In Frameslice** `glFence()` in `packages/adapter-three/src/three-adapter.ts`
inserts a fence and polls it every millisecond. The scheduler uses it to keep
at most two frames in flight: it does not queue a third frame while two are
still on the GPU.

## Timing the GPU

`performance.now()` around a draw call measures nothing useful, because the
draw runs later in another process. GPU time needs a timer query:

```js
const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
const q = gl.createQuery();
gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
drawEverything();
gl.endQuery(ext.TIME_ELAPSED_EXT);
// a frame or two later:
if (gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) {
  const ns = gl.getQueryParameter(q, gl.QUERY_RESULT);
}
```

"Disjoint" means the GPU can report that something (a clock change, another
app) spoiled the measurement. Many browsers hide this extension or round its
numbers, because exact GPU timing can be used to fingerprint a device. Where it
is missing, the Control room's GPU card says "Not timed here" and Frameslice
falls back to wall-clock time from submit to fence.

## When things go wrong

The context can be lost (driver reset, too much memory, a laptop switching
GPU). The canvas fires `webglcontextlost`. Frameslice listens for it in
`startScene()` (`apps/demo/src/live.ts`) and drops to the simulated GPU, so
the dashboard keeps running.

## What WebGL 2 cannot do well

- **Lots of small draws.** Every call is checked twice, so thousands of draws a
  frame cost real CPU time. three.js uses instancing (one draw for all the
  trees) to keep the count down.
- **Compute.** No compute shaders, no storage buffers.
- **Multithreading.** One context belongs to one thread. Frameslice's
  `?worker=1` mode moves the whole canvas to a worker with `OffscreenCanvas`
  rather than sharing it.

These are the gaps WebGPU was built to close. See [WebGPU](webgpu) and
[WebGL 2 vs WebGPU](webgl2-vs-webgpu).
