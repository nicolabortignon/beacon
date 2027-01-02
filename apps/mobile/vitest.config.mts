// Vitest for the app. Tests resolve `@/` imports as Metro and TypeScript do (tsconfig.json's paths),
// so a component test can load the component, with React Native itself replaced by stand-ins
// (src/test/nativeStubs.tsx).

import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const from = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@\/assets\//, replacement: from('./assets/') },
      { find: /^@\//, replacement: from('./src/') },
    ],
  },
});
