# Third-party notices

## Jeep model

`apps/demo/src/scene/assets/jeep.bin` is converted (by `tools/jeep2bin.mjs`)
from `public/jeep.glb` in Md's own "Infinite Jeep World" project. That
project does not record where the model first came from; check its licence
before showing the demo outside the course.

## folio-2025 by Bruno Simon

Source: https://github.com/brunosimon/folio-2025 (license file: `license.md`, MIT).

The trees, bushes and flowers of the "hill road" scene are ported from
folio-2025, and include material taken from it:

- `apps/demo/src/scene/folio-data.ts` holds data extracted from his files:
  the trunk meshes and vertex colours of his oak, birch and cherry trees
  (`static/trees/*/*Visual.glb` with their palette texture), the positions and
  sizes of the leaf balls inside each tree, and his foliage SDF texture
  (`static/foliage/foliageSDF.png`). `tools/folio2ts.mjs` produces it from a
  checkout of folio-2025.
- `apps/demo/src/scene/foliage.ts` ports his code: `Foliage.js` (leaf ball
  geometry, alpha, see-through), `Trees.js`, `Bushes.js` and `Flowers.js`
  (colours, flower geometry), `Materials/MeshDefaultMaterial.js` (shading),
  `Wind.js`, the perlin function from `Noises.js`, and the Alea random
  generator from the `seedrandom` package he uses (MIT, David Bau; Alea by
  Johannes Baagøe).
- `apps/demo/src/scene/grass.ts` ports his `World/Grass.js`: the field of
  single-triangle blades wrapped around a moving centre, the blade size
  formula, the perlin height variation, the camera-facing turn, the wind on
  the tip and the shade at the blade base.
- `apps/demo/src/scene/tracks.ts` ports his `Tracks.js` (the `Track` sample
  history and ribbon shader, and the `Tracks` render target and top-down
  camera) and the way his `World/Terrain.js` lowers the grass where the wheels
  went.
- `apps/demo/src/scene/boost.ts` ports his boost: `Trails.js` (the glowing
  ribbons, their rotation matrix and gradient colours), the speed lines from
  `View.js`, and the stronger engine and higher top speed from
  `Physics/PhysicsVehicle.js` (in `apps/demo/src/scene/vehicle.ts`).
- `apps/demo/src/scene/chunks.ts` and the terrain material in
  `apps/demo/src/scene/index.ts` use his floor (`World/Floor.js`) and the grass
  and dirt colours from `World/Terrain.js`.

- `apps/demo/src/scene/daycycle.ts` ports the idea of his
  `Cycles/DayCycles.js`: four presets (day, dusk, night, dawn) blended by the
  time of day, with his light colours, light strengths and shadow colours
  (dusk and night lifted a little). The sky, horizon and fog colours are ours.
- `apps/demo/src/scene/fireflies.ts` ports the fireflies from his
  `World/PoleLights.js`: small camera-facing discs with his orange emissive
  radial gradient (`Materials.js`, `createEmissiveGradient`) and his sine
  flying pattern. Where they appear (around the jeep, over the hills) is ours.
- `apps/demo/src/scene/water.ts` ports the look of his
  `World/WaterSurface.js` and the water part of `World/Floor.js`: ripple bands
  that follow the depth and drift over time, broken up by perlin noise, a white
  rim at the shore, and a floor that darkens with depth. Lake placement and
  the basins in the hills are ours.

- `apps/demo/src/scene/weather.ts` ports his `Weather.js`: the weather
  properties and his formulas for rain, snow and lightning from them, and the
  eased override. The 5-minute script that drives them is ours.
- `apps/demo/src/scene/weatherfx.ts` ports his `World/RainLines.js` (line
  geometry, elevation, length, speed, incline, visible ratio),
  `World/Lightnings.js` (anticipation sparks, arc, explosion, colours, timing)
  and `Geometries/LineGeometry.js`. The ground lookup under each drop on our
  hills, the wider snow, the strike pool placed ahead of the jeep and the sky
  greying and flash are ours.

The bench, bricks, crates, bowling set, cones, outhouse, lanterns and stand in
`kit.ts` are our own simple shapes, inspired by the playful objects in his
world; no geometry was copied.

Placement in the endless world, the pooling per chunk, the camera-facing
leaf balls, the fog hookup, the ground map that the grass reads on our hills
and the fade at the edge of the grass field are ours. The rest of the scene
(terrain shape, road, rocks, jeep handling) is our own code.

The earlier "sunny island" scene (removed on 2026-12-15, still in the git
history) also adapted code from folio-2025 in `grass.ts`, `trees.ts` and
`wind.ts`.

```
MIT License

Copyright (c) 2025 Bruno Simon

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## infinite-terrain by Misha Kiiatkin

Source: https://github.com/mesqme/infinite-terrain (license file: `LICENSE`, MIT).

- `apps/demo/src/scene/assets/kiiatkin-tree.bin` is converted (by
  `tools/tree2bin.mjs`) from his `src/assets/models/tree.glb` (the tree mesh in
  its bind pose) and `src/assets/textures/alpha_leaves.png` (the leaf cut-out,
  shrunk to 128 x 128).
- `apps/demo/src/scene/kiiatkin.ts` follows his tree shader
  (`src/shaders/tree/*.glsl`): which vertices are leaves, the white and black
  bark, the leaf cut-out, the rim light on leaves and the leaf wiggle. The
  colouring goes through Bruno Simon's shading (above). The whole-tree sway
  in our wind, the per-tree colours and stretch, and the placement are ours.

```
MIT License

Copyright (c) 2025 Misha Kiiatkin

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Dashboard UI

The React dashboard (`apps/demo/src/components/ui`) copies component code from
shadcn/ui (https://github.com/shadcn-ui/ui), MIT License, Copyright (c) 2023
shadcn. It uses Radix UI (MIT), lucide-react (ISC), roughjs (MIT, Preet Shihn)
and the fonts Bricolage Grotesque, IBM Plex Sans and Caveat (SIL Open Font
License 1.1) through Fontsource.

## World props and boards

The prop kit (`apps/demo/src/scene/kit.ts`: basalt columns, fences, lamps, camp,
windmill, standing stones, logs, hay, mushrooms, coloured flower patches) is our
own procedural geometry, drawn with the port of Bruno Simon's MeshDefaultMaterial
above. No models or textures were copied.

The board pictures (`apps/demo/src/scene/assets/boards.png`) were drawn for this
project in HTML and CSS and rendered to PNG. The lettering uses Bricolage
Grotesque (SIL Open Font License 1.1, via Fontsource). The play-button and
camera marks are simple shapes drawn by us that point to Md's own YouTube and
Instagram pages.
