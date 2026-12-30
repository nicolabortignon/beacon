// @vitest-environment node
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {findTypekitReferences} from './check-no-typekit.mjs';

describe('findTypekitReferences', () => {
  /** @type {string} */
  let dir;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'beacon-typekit-'));
    mkdirSync(path.join(dir, 'assets'));
  });

  afterEach(() => {
    rmSync(dir, {recursive: true, force: true});
  });

  it('reports every file that mentions Typekit, in any case, including nested ones', () => {
    writeFileSync(path.join(dir, 'index.html'), '<link href="https://use.typekit.net/abc.css">');
    writeFileSync(path.join(dir, 'assets', 'app.js'), 'window.TypeKit.load()');
    writeFileSync(path.join(dir, 'assets', 'clean.js'), 'console.log("ok")');

    expect(findTypekitReferences(dir).sort()).toEqual(
      [path.join('assets', 'app.js'), 'index.html'].sort()
    );
  });

  it("accepts S2's fallback font stack, which names adobe-clean but loads nothing", () => {
    writeFileSync(
      path.join(dir, 'assets', 's2-styles.css'),
      '.a{font-family:var(--s2-font-family-sans,adobe-clean-spectrum-vf),adobe-clean,system-ui}'
    );

    expect(findTypekitReferences(dir)).toEqual([]);
  });
});
