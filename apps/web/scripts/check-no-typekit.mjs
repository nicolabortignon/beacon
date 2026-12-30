// Fails the build if anything in dist/ mentions Typekit, Adobe's font CDN.
//
// Beacon makes no third-party calls at runtime. S2's Adobe font loader is stubbed out in
// vite.config.ts; this check proves the stub still applies after dependency upgrades.
// "adobe-clean" is allowed: it remains in S2's fallback font stacks but loads nothing.
//
// Usage: node scripts/check-no-typekit.mjs [dir]   (default: dist next to this script)
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const PATTERN = /typekit/i;

/**
 * Lists the files under `dir` (relative paths) whose contents mention Typekit.
 *
 * @param {string} dir
 * @returns {string[]}
 */
export function findTypekitReferences(dir) {
  return readdirSync(dir, {recursive: true, withFileTypes: true})
    .filter(entry => entry.isFile())
    .map(entry => path.join(entry.parentPath, entry.name))
    .filter(file => PATTERN.test(readFileSync(file, 'latin1')))
    .map(file => path.relative(dir, file));
}

function main() {
  const dir = path.resolve(
    process.argv[2] ?? fileURLToPath(new URL('../dist', import.meta.url))
  );
  if (!existsSync(dir)) {
    console.error(`check-no-typekit: ${dir} doesn't exist. Run the build first.`);
    process.exit(1);
  }
  const offenders = findTypekitReferences(dir);
  if (offenders.length > 0) {
    console.error(
      'check-no-typekit: the build references Typekit, a third-party font CDN, in:\n' +
        offenders.map(file => `  - ${file}\n`).join('') +
        "Beacon must make no third-party calls. Check that the S2 font loader stub in\n" +
        'vite.config.ts still matches the Fonts module path of the installed @react-spectrum/s2.'
    );
    process.exit(1);
  }
  console.log(`check-no-typekit: no Typekit references in ${path.relative(process.cwd(), dir) || '.'}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
