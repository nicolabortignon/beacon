import path from 'node:path';
import {fileURLToPath} from 'node:url';
import optimizeLocales from '@react-aria/optimize-locales-plugin';
import react from '@vitejs/plugin-react';
import macros from 'unplugin-parcel-macros';
import {defineConfig} from 'vitest/config';

const S2_FONTS_MODULE = /@react-spectrum[\\/]s2[\\/]dist[\\/]private[\\/]Fonts\.(mjs|cjs)$/;
const FONTS_STUB = fileURLToPath(new URL('./src/vendor/s2-fonts-stub.ts', import.meta.url));

/**
 * S2's Provider always renders an internal `Fonts` component that loads Adobe Clean from Typekit:
 * an @font-face stylesheet, a preload link and, for CJK locales, Typekit scripts. Beacon serves
 * its own fonts and makes no third-party calls, so S2's relative import of that module is
 * redirected to a no-op stub. A `resolve.alias` can't do this, because aliases don't apply to
 * relative imports inside node_modules.
 *
 * The same resolver runs in Vite's pipeline (build, and unbundled modules in dev) and in the
 * dependency optimiser, which pre-bundles S2 for `vite dev` without running Vite plugins.
 */
function stubS2Fonts() {
  return {
    name: 'beacon:stub-s2-fonts',
    resolveId(source: string, importer: string | undefined) {
      if (!importer || !/^\.{1,2}\/.*Fonts\.(mjs|cjs)$/.test(source)) return null;
      const target = path.resolve(path.dirname(importer.split('?')[0] ?? importer), source);
      return S2_FONTS_MODULE.test(target) ? FONTS_STUB : null;
    }
  };
}

export default defineConfig({
  plugins: [
    // The macro plugin must come first so `with {type: 'macro'}` imports are evaluated before
    // other plugins transform the module.
    macros.vite(),
    react(),
    {...stubS2Fonts(), enforce: 'pre'},
    // Beacon is in British English (the S2 Provider's locale), so the other languages S2 and
    // React Aria ship are dropped. Their English strings exist only as en-US, which they also use
    // for en-GB, so en-US is kept too.
    optimizeLocales.vite({locales: ['en-GB', 'en-US']})
  ],
  optimizeDeps: {
    // The style macro runs at build time, in Node; browsers never load it. Without this, the
    // dependency scan tries to resolve it for the browser, fails, and skips pre-bundling.
    exclude: ['@react-spectrum/s2/style'],
    rolldownOptions: {
      plugins: [stubS2Fonts()]
    }
  },
  build: {
    target: ['es2022'],
    cssMinify: 'lightningcss',
    rolldownOptions: {
      output: {
        // S2 and the style macro emit atomic CSS that overlaps heavily between components, so one
        // shared stylesheet is smaller than per-route CSS chunks.
        codeSplitting: {
          groups: [
            {
              name: 's2-styles',
              test: /macro-(.*)\.css$|@react-spectrum[\\/]s2[\\/].*\.css$/
            }
          ]
        }
      }
    }
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {target: 'http://127.0.0.1:8080', ws: true}
    }
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}', 'scripts/**/*.test.mjs'],
    restoreMocks: true,
    unstubGlobals: true,
    // The macro plugin keeps the CSS it generates in memory while transforming a file. A module
    // restored from Vitest's on-disk cache skips that transform, so its macro-*.css import can't
    // be resolved.
    fsModuleCache: false,
    server: {
      deps: {
        // S2's modules import CSS. Inlining sends them through Vite, which handles the CSS and
        // applies the font loader stub, instead of Node loading them directly.
        inline: ['@react-spectrum/s2']
      }
    }
  }
});
