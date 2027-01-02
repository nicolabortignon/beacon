import { describe, expect, it } from 'vitest';
import { DEFAULT_DEPLOYMENT_RANGE, DEPLOYMENT_RANGES, isDeploymentRange } from './deployment';

describe('deployment ranges', () => {
  it('knows the server’s ranges, shortest first, with 24 hours as the default', () => {
    expect(DEPLOYMENT_RANGES).toEqual(['1h', '24h', '7d', '30d', '90d']);
    expect(DEFAULT_DEPLOYMENT_RANGE).toBe('24h');
  });

  it('tells a range from anything else', () => {
    for (const range of DEPLOYMENT_RANGES) expect(isDeploymentRange(range)).toBe(true);
    for (const other of ['2w', '', '1H', 24, null, undefined]) {
      expect(isDeploymentRange(other)).toBe(false);
    }
  });
});
