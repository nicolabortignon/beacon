import {describe, expect, it} from 'vitest';
import versionFile from '../../../../VERSION?raw';
import {appVersion} from './version';

describe('appVersion', () => {
  it("is the repository's VERSION file, which the release script bumps", () => {
    expect(appVersion).toBe(versionFile.trim());
    expect(appVersion).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
