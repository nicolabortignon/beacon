import {readFileSync} from 'node:fs';
import optimizeLocales from '@react-aria/optimize-locales-plugin';
import react from '@vitejs/plugin-react';
import macros from 'unplugin-parcel-macros';
import {defineConfig} from 'vitest/config';
import {stubS2Fonts} from './plugins/stub-s2-fonts.ts';

// The release version, from the repository's VERSION file, which scripts/release.sh bumps.
const version = readFileSync(new URL('../../VERSION', import.meta.url), 'utf8').trim();
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  throw new Error(`The VERSION file should hold a version like 0.0.4, not "${version}"`);
}

export default defineConfig({
  define: {
    // The app's version, as a string (src/vite-env.d.ts).
    __BEACON_VERSION__: JSON.stringify(version)
  },
  plugins: [
    // The macro plugin must come first so `with {type: 'macro'}` imports are evaluated before
    // other plugins transform the module.
    macros.vite(),
    react(),
    // Replaces S2's Adobe font loader; see plugins/stub-s2-fonts.ts.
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
      // The optimiser doesn't run Vite plugins, so it needs its own copy of the stub.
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
            },
            // A group also takes the modules its own depend on. React is one of Lexical's, so it
            // gets a group of its own first: otherwise every page would load Lexical with it.
            {
              name: 'react',
              test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/,
              priority: 1
            },
            // The composer's editor, loaded only where someone writes a post.
            {
              name: 'lexical',
              test: /node_modules[\\/](?:lexical|@lexical)[\\/]/
            }
          ]
        }
      }
    }
  },
  server: {
    port: 5173,
    strictPort: true,
    // The dev browser (deploy/compose.dev.yaml, service `browser`) runs in Docker and reaches this
    // server as host.docker.internal (scripts/dev/screenshot.mjs), a name Vite otherwise refuses.
    allowedHosts: ['host.docker.internal'],
    proxy: {
      '/api': {target: 'http://127.0.0.1:8080', ws: true}
    }
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}', 'scripts/**/*.test.mjs', 'plugins/**/*.test.ts'],
    restoreMocks: true,
    unstubGlobals: true,
    // Tests leave CSS out, except a stylesheet imported as text (`?raw`), which they get as the
    // build does: app/frame.test.ts checks global.css's breakpoint.
    css: {include: [/\.css\?raw$/]},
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
