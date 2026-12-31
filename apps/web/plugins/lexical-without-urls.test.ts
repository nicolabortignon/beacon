// @vitest-environment node
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import path from 'node:path';
import {describe, expect, it} from 'vitest';
import {lexicalWithoutUrls} from './lexical-without-urls';

const LINK_MODULE = '/repo/node_modules/@lexical/link/dist/LexicalLink.prod.js';

/** Stands in for the bundler's plugin context, whose error() aborts the build by throwing. */
const pluginContext = {
  error(message: string): never {
    throw new Error(message);
  }
};

function transform(code: string, id = LINK_MODULE): string | null {
  return lexicalWithoutUrls().transform.call(pluginContext, code, id)?.code ?? null;
}

/** Every production file of the Lexical packages installed in the workspace. */
function installedLexicalFiles(): string[] {
  const lexicalDist = path.dirname(createRequire(import.meta.url).resolve('lexical'));
  const scope = path.join(lexicalDist, '..', '..', '@lexical');
  const dists = [
    lexicalDist,
    ...readdirSync(scope).map(name => path.join(scope, name, 'dist'))
  ].filter(dir => existsSync(dir));
  return dists.flatMap(dir =>
    readdirSync(dir)
      .filter(name => name.endsWith('.prod.js'))
      .map(name => path.join(dir, name))
  );
}

describe('lexicalWithoutUrls', () => {
  it('points Lexical’s minified errors at a reference that names no host', () => {
    const code = 'const n=new URL("https://lexical.dev/docs/error"),o=new URLSearchParams;';
    expect(transform(code)).toBe('const n=new URL("lexical:docs/error"),o=new URLSearchParams;');

    // Lexical still adds the error code and arguments to it.
    const reference = new URL('lexical:docs/error');
    reference.search = new URLSearchParams([['code', '12'], ['v', 'a']]).toString();
    expect(reference.toString()).toBe('lexical:docs/error?code=12&v=a');
  });

  it('leaves a URL without a scheme as it is instead of sending it to https', () => {
    const code = 'return At.test(t)?`tel:${t}`:`https://${t}`}';
    expect(transform(code)).toBe('return At.test(t)?`tel:${t}`:t}');
  });

  it('only rewrites Lexical’s files, and only when they need it', () => {
    const code = 'const n=new URL("https://lexical.dev/docs/error");';
    expect(transform(code, '/repo/apps/web/src/composer/Composer.tsx')).toBeNull();
    expect(transform(code, '/repo/node_modules/react-dom/cjs/react-dom.production.js')).toBeNull();
    expect(transform('export const x = 1;')).toBeNull();
  });

  it('fails the build when a Lexical file holds a URL it doesn’t know how to remove', () => {
    expect(() => transform('const docs="https://lexical.dev/docs/intro";')).toThrow(
      /LexicalLink\.prod\.js contains https:\/\/lexical\.dev\/docs\/intro/
    );
  });

  it('removes every absolute URL from the installed Lexical production files', () => {
    const files = installedLexicalFiles();
    expect(files.length).toBeGreaterThan(10);
    for (const file of files) {
      const code = readFileSync(file, 'utf8');
      expect(() => transform(code, file), file).not.toThrow();
    }
  });
});
