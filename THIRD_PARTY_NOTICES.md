# Third-party notices

## folio-2025 by Bruno Simon

Source: https://github.com/brunosimon/folio-2025 (license file: `license.md`, MIT).

Parts of the demo scene adapt code from this project. Only code was adapted;
no models, textures, sounds or other assets were copied. Each file that holds
adapted code says so in a header comment:

| Our file | Adapted from | What |
| --- | --- | --- |
| `apps/demo/src/scene/grass.ts` | `sources/Game/World/Grass.js`, `sources/Game/Tracks.js`, `sources/Game/Terrain.js` | One-triangle blades shaped by `vertexIndex % 3` and turned to face the camera, wind weighted by tipness and height; a ribbon drawn additively by a top-down orthographic camera into a trail map that presses the grass down, and its world-to-uv lookup |
| `apps/demo/src/scene/trees.ts` | `sources/Game/World/Foliage.js` | Leaf cards scattered in a ball with a surface bias, shading normals blended 85% towards the ball normal, two-color mix by sun facing, leaf shape rotated by wind strength |
| `apps/demo/src/scene/wind.ts` | `sources/Game/Wind.js` | Wind offset from two noise lookups scrolling along one direction |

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
