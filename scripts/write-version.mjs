// Genera dist/version.json con versión, build, archivo de entrada legacy y su huella SHA-256.
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const distDir = join(ROOT, 'dist');
const assetsDir = join(distDir, 'assets');
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const build = Number(process.env.GITHUB_RUN_NUMBER || process.env.VERSION_CODE || 0) || 0;

const entryFile = readdirSync(assetsDir).find(f => /^index-legacy-[A-Za-z0-9_-]+\.js$/.test(f));
if (!entryFile) {
  throw new Error('No se encontró dist/assets/index-legacy-*.js');
}
const entryRel = 'assets/' + entryFile;
const entrySha256 = createHash('sha256').update(readFileSync(join(assetsDir, entryFile))).digest('hex');

writeFileSync(
  join(distDir, 'version.json'),
  JSON.stringify({
    version: pkg.version,
    build,
    updatedAt: new Date().toISOString(),
    entry: entryRel,
    entrySha256
  })
);
console.log('version.json escrito:', pkg.version, entryRel, entrySha256.slice(0, 12) + '...');
