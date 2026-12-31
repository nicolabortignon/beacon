// @vitest-environment node
import {describe, expect, it} from 'vitest';
import {FONTS_STUB, stubS2Fonts} from './stub-s2-fonts';

const S2_PRIVATE = '/repo/node_modules/@react-spectrum/s2/dist/private';
const PROVIDER = `${S2_PRIVATE}/Provider.mjs`;

/** Stands in for the bundler's plugin context, whose error() aborts the build by throwing. */
const pluginContext = {
  error(message: string): never {
    throw new Error(message);
  }
};

describe('stubS2Fonts', () => {
  it("redirects S2's relative Fonts imports, and nothing else, to the no-op stub", () => {
    const plugin = stubS2Fonts();

    expect(plugin.resolveId('./Fonts.mjs', PROVIDER)).toBe(FONTS_STUB);
    expect(plugin.resolveId('./Fonts.cjs', `${S2_PRIVATE}/Provider.cjs`)).toBe(FONTS_STUB);
    expect(plugin.resolveId('./Button.mjs', PROVIDER)).toBeNull();
    expect(plugin.resolveId('./Fonts.mjs', '/repo/apps/web/src/main.tsx')).toBeNull();
  });

  it("fails the build when S2's Provider was bundled but its Fonts import was never redirected", () => {
    const plugin = stubS2Fonts();
    // As after an S2 update that renamed the module: the Provider no longer imports ./Fonts.mjs.
    plugin.resolveId('./FontLoader.mjs', PROVIDER);

    expect(() => plugin.buildEnd.call(pluginContext)).toThrow(/Fonts module/);
  });

  it("lets the build finish once the redirect happened, or when S2's Provider isn't bundled", () => {
    const stubbed = stubS2Fonts();
    stubbed.resolveId('./Provider.css', PROVIDER);
    stubbed.resolveId('./Fonts.mjs', PROVIDER);
    expect(() => stubbed.buildEnd.call(pluginContext)).not.toThrow();

    const withoutS2 = stubS2Fonts();
    withoutS2.resolveId('react', '/repo/apps/web/src/main.tsx');
    expect(() => withoutS2.buildEnd.call(pluginContext)).not.toThrow();
  });
});
