# Third-party notices

## Jeep model

`apps/demo/src/scene/assets/jeep.bin` is converted (by `tools/jeep2bin.mjs`)
from `public/jeep.glb` in Md's own "Infinite Jeep World" project. That
project does not record where the model first came from; check its licence
before showing the demo outside the course.

## folio-2025 by Bruno Simon

Source: https://github.com/brunosimon/folio-2025 (license file: `license.md`, MIT).

The current "hill road" scene is our own code. folio-2025 was read for ideas
(cheap stylised grass, foliage that sways, a light-weight arcade car), and no
models, textures, sounds or other assets were copied.

The earlier "sunny island" scene (removed on 2026-12-15, still in the git
history) adapted code from folio-2025 in `apps/demo/src/scene/grass.ts`,
`trees.ts` and `wind.ts` (blade shaping and wind, leaf cards, the wind
offset). Its MIT licence is kept here for those commits:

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
