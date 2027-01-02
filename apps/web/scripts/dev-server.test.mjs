// @vitest-environment node
import {readFileSync} from 'node:fs';
import {describe, expect, it} from 'vitest';
import config from '../vite.config.ts';

const rootPackage = JSON.parse(
  readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')
);

describe('the dev server', () => {
  it('gets the arguments given to `npm run dev:web --`', () => {
    // Without a `--` of its own, the inner `npm run` takes `--host` and `--port` as its own
    // settings, and Vite gets the port number as its root folder.
    expect(rootPackage.scripts['dev:web']).toMatch(/ --$/);
  });

  it('answers the dev browser, which reaches it as host.docker.internal', () => {
    expect(config.server?.allowedHosts).toContain('host.docker.internal');
  });
});
