import { describe, expect, it } from 'vitest';
import type { SetupStatus } from './accounts';
import {
  MAX_ORG_NAME_LENGTH,
  MIN_LOGO_SIDE,
  documentTitle,
  isLogoLargeEnough,
  orgBrand,
  orgLogo,
} from './organisation';

const logo = orgLogo('0192f1e4-7c3a-7d2e-9b10-3f6e8a1c2d4b');

describe('orgLogo', () => {
  it('names both squares by their size, as the server does', () => {
    expect(logo).toEqual({
      id: '0192f1e4-7c3a-7d2e-9b10-3f6e8a1c2d4b',
      small: '/api/v1/organisation/logo/0192f1e4-7c3a-7d2e-9b10-3f6e8a1c2d4b/96',
      large: '/api/v1/organisation/logo/0192f1e4-7c3a-7d2e-9b10-3f6e8a1c2d4b/192'
    });
  });
});

describe('orgBrand', () => {
  const status = (orgName: string | null, orgLogo: SetupStatus['orgLogo']): SetupStatus => ({
    needsSetup: orgName === null,
    orgName,
    orgLogo
  });

  it('is the organisation’s name and logo', () => {
    expect(orgBrand(status('Example Ltd', logo))).toEqual({ name: 'Example Ltd', logo });
  });

  it('falls back to Beacon without a name, and to no logo without one', () => {
    expect(orgBrand(status('Example Ltd', null))).toEqual({ name: 'Example Ltd', logo: null });
    expect(orgBrand(status(null, null))).toEqual({ name: 'Beacon', logo: null });
    expect(orgBrand(undefined)).toEqual({ name: 'Beacon', logo: null });
  });

  it('treats a blank name as none', () => {
    expect(orgBrand(status('   ', null)).name).toBe('Beacon');
  });
});

describe('documentTitle', () => {
  it('ends with the organisation’s name, or Beacon without one', () => {
    expect(documentTitle('Home', 'Example Ltd')).toBe('Home · Example Ltd');
    expect(documentTitle('Home', null)).toBe('Home · Beacon');
    expect(documentTitle('Home', undefined)).toBe('Home · Beacon');
    expect(documentTitle('Home', ' ')).toBe('Home · Beacon');
  });
});

describe('isLogoLargeEnough', () => {
  it('needs 96 pixels on the longest side, as the server does', () => {
    expect(MIN_LOGO_SIDE).toBe(96);
    expect(MAX_ORG_NAME_LENGTH).toBe(100);
    expect(isLogoLargeEnough(96, 10)).toBe(true);
    expect(isLogoLargeEnough(10, 400)).toBe(true);
    expect(isLogoLargeEnough(95, 95)).toBe(false);
  });

  it('leaves unknown sizes to the server', () => {
    expect(isLogoLargeEnough(null, null)).toBe(true);
  });
});
