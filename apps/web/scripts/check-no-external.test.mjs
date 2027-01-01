// @vitest-environment node
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {
  externalUrlsIn,
  findDnsPrefetchingPages,
  findExternalUrls,
  findTypekitReferences
} from './check-no-external.mjs';

/** @type {string} */
let dir;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'beacon-external-'));
  mkdirSync(path.join(dir, 'assets'));
  mkdirSync(path.join(dir, 'fonts'));
});

afterEach(() => {
  rmSync(dir, {recursive: true, force: true});
});

describe('findTypekitReferences', () => {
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

describe('findExternalUrls', () => {
  it('reports absolute URLs to other hosts, with the file they appear in', () => {
    writeFileSync(path.join(dir, 'index.html'), '<script src="https://cdn.example.com/lib.js">');
    writeFileSync(
      path.join(dir, 'assets', 'app.js'),
      'fetch(`http://analytics.example.net/collect?id=1`)'
    );

    expect(findExternalUrls(dir)).toEqual(
      expect.arrayContaining([
        {file: 'index.html', url: 'https://cdn.example.com/lib.js'},
        {file: path.join('assets', 'app.js'), url: 'http://analytics.example.net/collect?id=1'}
      ])
    );
    expect(findExternalUrls(dir)).toHaveLength(2);
  });

  it("allows XML namespaces, React's error page link and the router's fallback origin", () => {
    writeFileSync(
      path.join(dir, 'assets', 'app.js'),
      'a="http://www.w3.org/2000/svg";b=`https://react.dev/errors/`+c;d=`http://localhost`'
    );

    expect(findExternalUrls(dir)).toEqual([]);
  });

  it("allows Lexical's error page and a scheme followed only by a placeholder", () => {
    writeFileSync(
      path.join(dir, 'assets', 'vendor.js'),
      'a=new URL("https://lexical.dev/docs/error");' +
        'b=`http://${i}`;c=`http://${e.url}`;d=`https://${t}`'
    );

    expect(findExternalUrls(dir)).toEqual([]);
  });

  it('still reports a placeholder with a host or path around it, and other Lexical pages', () => {
    writeFileSync(
      path.join(dir, 'assets', 'app.js'),
      'a=`https://${x}.evil.test`;b=`https://${x}/collect`;c=`https://cdn.example.com/${x}`;' +
        'd="https://lexical.dev/other"'
    );

    expect(findExternalUrls(dir).map(({url}) => url)).toEqual([
      'https://${x}.evil.test',
      'https://${x}/collect',
      'https://cdn.example.com/${x}',
      'https://lexical.dev/other'
    ]);
  });

  it("allows the changelog introduction's two links, but nothing else on those hosts", () => {
    writeFileSync(
      path.join(dir, 'assets', 'changelog.js'),
      'a="The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the ' +
        'project uses [Semantic Versioning](https://semver.org/)."'
    );
    expect(findExternalUrls(dir)).toEqual([]);

    writeFileSync(
      path.join(dir, 'assets', 'app.js'),
      'fetch("https://semver.org/collect");b="https://keepachangelog.com/en/1.1.0/x"'
    );
    expect(findExternalUrls(dir).map(({url}) => url)).toEqual([
      'https://semver.org/collect',
      'https://keepachangelog.com/en/1.1.0/x'
    ]);
  });

  it('skips binary files such as fonts, whose metadata can hold licence URLs', () => {
    writeFileSync(path.join(dir, 'fonts', 'Font.woff2'), 'wOF2 https://scripts.sil.org/OFL');

    expect(findExternalUrls(dir)).toEqual([]);
  });
});

// The What's new page builds the whole of CHANGELOG.md in as text, so an address written in it
// would fail the build, and with it the release's image on the NAS. This catches it in npm test.
describe('CHANGELOG.md', () => {
  it('holds no address the check would refuse', () => {
    const changelog = readFileSync(
      fileURLToPath(new URL('../../../CHANGELOG.md', import.meta.url)),
      'utf8'
    );

    expect(externalUrlsIn(changelog)).toEqual([]);
  });

  it('would report an address written in an entry', () => {
    expect(externalUrlsIn('- Link previews, as on https://example.com/page.\n')).toEqual([
      'https://example.com/page.'
    ]);
  });
});

describe('findDnsPrefetchingPages', () => {
  it('reports pages that would let the browser look up linked hosts ahead of time', () => {
    writeFileSync(path.join(dir, 'index.html'), '<head><meta charset="utf-8"></head>');
    writeFileSync(
      path.join(dir, 'offline.html'),
      '<head><meta http-equiv="x-dns-prefetch-control" content="off"></head>'
    );
    writeFileSync(path.join(dir, 'assets', 'app.js'), 'const html = "<p>";');

    expect(findDnsPrefetchingPages(dir)).toEqual(['index.html']);
  });
});
