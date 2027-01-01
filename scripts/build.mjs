// Bundles the window code and copies assets to dist-app/.
import { build } from 'esbuild';
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

await rm('dist-app', { recursive: true, force: true });
await mkdir('dist-app', { recursive: true });
await build({
  entryPoints: { app: 'src/renderer/app.js', worker: 'src/renderer/worker.js' },
  bundle: true, minify: true, format: 'esm', target: 'chrome130', outdir: 'dist-app', legalComments: 'linked',
  // satellite.js can also run as WebAssembly; the plain JavaScript version is used here, so leave that out.
  plugins: [{ name: 'no-wasm', setup(b) {
    b.onLoad({ filter: /satellite\.js[\\/]dist[\\/]wasm[\\/]index\.js$/ }, () => ({ contents: 'export {}' }));
  } }],
});
await cp('src/renderer/index.html', 'dist-app/index.html');
await cp('src/renderer/style.css', 'dist-app/style.css');
await cp('src/renderer/assets', 'dist-app/assets', { recursive: true });

const cities = createRequire(import.meta.url)('all-the-cities')
  .filter((c) => c.population >= 5000)
  .sort((a, b) => b.population - a.population)
  .map((c) => [c.name, c.country, c.country === 'US' ? c.adminCode : '', +c.loc.coordinates[1].toFixed(3), +c.loc.coordinates[0].toFixed(3)]);
await writeFile('dist-app/cities.json', JSON.stringify(cities));
console.log(`Built dist-app (${cities.length} places)`);
