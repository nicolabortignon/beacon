import path from 'node:path';
import {fileURLToPath} from 'node:url';

const S2_FONTS_MODULE = /@react-spectrum[\\/]s2[\\/]dist[\\/]private[\\/]Fonts\.(mjs|cjs)$/;
const S2_PROVIDER_MODULE = /@react-spectrum[\\/]s2[\\/]dist[\\/]private[\\/]Provider\.(mjs|cjs)$/;

/** The no-op module that replaces S2's font loader. */
export const FONTS_STUB = fileURLToPath(
  new URL('../src/vendor/s2-fonts-stub.ts', import.meta.url)
);

export interface StubS2FontsPlugin {
  name: string;
  resolveId(source: string, importer: string | undefined): string | null;
  buildEnd(this: {error(message: string): never}, error?: Error): void;
}

/**
 * S2's Provider always renders an internal `Fonts` component that loads Adobe Clean from Typekit:
 * an @font-face stylesheet, a preload link and, for CJK locales, Typekit scripts. Beacon serves
 * its own fonts and makes no third-party calls, so S2's relative import of that module is
 * redirected to a no-op stub. (A `resolve.alias` can't do this: aliases don't apply to relative
 * imports inside node_modules.)
 *
 * If an S2 update renamed, moved or inlined the module, the redirect would silently stop
 * applying, so the build fails when S2's Provider was bundled but its Fonts import never was
 * redirected.
 *
 * Vite's plugins and the dependency optimiser (which pre-bundles S2 for `vite dev` without
 * running Vite plugins) each need their own instance.
 */
export function stubS2Fonts(): StubS2FontsPlugin {
  let providerBundled = false;
  let fontsStubbed = false;
  return {
    name: 'beacon:stub-s2-fonts',
    resolveId(source, importer) {
      if (!importer) return null;
      const importerPath = importer.split('?')[0] ?? importer;
      if (S2_PROVIDER_MODULE.test(importerPath)) providerBundled = true;
      if (!/^\.{1,2}\/.*Fonts\.(mjs|cjs)$/.test(source)) return null;
      if (!S2_FONTS_MODULE.test(path.resolve(path.dirname(importerPath), source))) return null;
      fontsStubbed = true;
      return FONTS_STUB;
    },
    buildEnd(error) {
      if (!error && providerBundled && !fontsStubbed) {
        this.error(
          "S2's Provider was bundled, but its Fonts module (Adobe's font loader) wasn't replaced " +
            'by src/vendor/s2-fonts-stub.ts. @react-spectrum/s2 has probably renamed, moved or ' +
            'inlined it: update the paths in plugins/stub-s2-fonts.ts.'
        );
      }
    }
  };
}
