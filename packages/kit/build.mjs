// Builds @frameslice/kit for npm into packages/kit/dist: ESM bundles (the
// scheduler from @frameslice/core is bundled in, lil-gui stays a dependency),
// type declarations, and a package.json, README and LICENSE ready to publish.
// Run from the repo root: npm run build:kit. Then: npm publish packages/kit/dist --access public
// The scoped name needs an npm organisation called frameslice. Without one, build it
// under a plain name instead: npm run build:kit -- --name frameslice-kit
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, 'dist');
const src = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8'));
const at = process.argv.indexOf('--name');
const name = at > 0 ? process.argv[at + 1] : src.name;
if (!name || !/^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/.test(name)) throw new Error(`bad package name: ${name}`);
rmSync(dist, { recursive: true, force: true });

await build({
  entryPoints: { index: join(here, 'src/index.ts'), panel: join(here, 'src/panel.ts') },
  outdir: dist,
  bundle: true,
  splitting: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  external: ['lil-gui'],
  sourcemap: true,
  legalComments: 'none',
  logLevel: 'warning',
});

// Declarations: kit and core together, then point the kit's import of the core at the copy beside it.
execFileSync(process.execPath, [join(here, '../../node_modules/typescript/bin/tsc'), '-p', join(here, 'tsconfig.build.json')], { stdio: 'inherit' });
// Relative imports get their .js (or /index.js) so the types also work under moduleResolution node16/nodenext.
const fixTypes = (dir) => {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) { fixTypes(p); continue; }
    const text = readFileSync(p, 'utf8')
      .replaceAll(/(["'])@frameslice\/core\1/g, "'../../core/src/index.js'")
      .replace(/(from\s+|import\s*\(\s*)(["'])(\.{1,2}\/[^"']+)\2/g, (m, pre, q, spec) => {
        if (spec.endsWith('.js')) return m;
        const isDir = existsSync(join(dirname(p), spec)) && statSync(join(dirname(p), spec)).isDirectory();
        return `${pre}${q}${spec}${isDir ? '/index.js' : '.js'}${q}`;
      });
    writeFileSync(p, text);
  }
};
fixTypes(join(dist, 'types'));

const types = (name) => `./types/kit/src/${name}.d.ts`;
const manifest = {
  name,
  version: src.version,
  description: src.description,
  license: 'MIT',
  author: src.author,
  repository: src.repository,
  homepage: src.homepage,
  keywords: src.keywords,
  type: 'module',
  main: './index.js',
  module: './index.js',
  types: types('index'),
  exports: {
    '.': { types: types('index'), import: './index.js' },
    './panel': { types: types('panel'), import: './panel.js' },
    './package.json': './package.json',
  },
  sideEffects: false,
  dependencies: { 'lil-gui': src.dependencies['lil-gui'] },
};
writeFileSync(join(dist, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
writeFileSync(join(dist, 'README.md'), readFileSync(join(here, 'README.md'), 'utf8').replaceAll(src.name, name));
copyFileSync(join(here, 'LICENSE'), join(dist, 'LICENSE'));

const size = (d) => readdirSync(d).reduce((n, f) => n + (statSync(join(d, f)).isDirectory() ? size(join(d, f)) : statSync(join(d, f)).size), 0);
console.log(`built ${manifest.name}@${manifest.version} in packages/kit/dist (${(size(dist) / 1024).toFixed(1)} kB on disk)`);
