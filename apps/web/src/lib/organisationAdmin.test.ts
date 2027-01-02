import {orgLogo} from '@beacon/core';
import {describe, expect, it} from 'vitest';
import {ORG_NAME} from '../test/fixtures';
import {ApiProblemError} from './http';
import {isLogoFileType, logoFailure, withOrganisation} from './organisationAdmin';

const logo = orgLogo('0192f1e4-7c3a-7d2e-9b10-3f6e8a1c2d4b');

describe('withOrganisation', () => {
  it('puts the new name and logo where everything reads them from', () => {
    const status = {needsSetup: false, orgName: ORG_NAME, orgLogo: null};
    expect(withOrganisation(status, {name: 'Northwind Group', logo})).toEqual({
      needsSetup: false,
      orgName: 'Northwind Group',
      orgLogo: logo
    });
    expect(withOrganisation(undefined, {name: 'Northwind', logo: null})).toEqual({
      needsSetup: false,
      orgName: 'Northwind',
      orgLogo: null
    });
  });
});

describe('isLogoFileType', () => {
  it('takes the image types Beacon decodes, never SVG', () => {
    for (const type of ['image/png', 'image/jpeg', 'image/gif', 'image/webp']) {
      expect(isLogoFileType(type)).toBe(true);
    }
    for (const type of ['image/svg+xml', 'application/pdf', 'image/heic', '']) {
      expect(isLogoFileType(type)).toBe(false);
    }
  });
});

describe('logoFailure', () => {
  it('says what the server said about the upload', () => {
    const refused = new ApiProblemError(422, {
      type: 'about:blank',
      title: 'validation_failed',
      status: 422,
      code: 'validation_failed',
      errors: [{field: 'uploadId', message: 'Choose a PNG, JPEG, GIF or WebP image.'}]
    });
    expect(logoFailure(refused)).toBe('Choose a PNG, JPEG, GIF or WebP image.');
  });

  it('says what went wrong with the upload itself', () => {
    expect(logoFailure(new ApiProblemError(413))).toBe('This file is too large to upload.');
    expect(logoFailure(new TypeError('Failed to fetch'))).toBe(
      'Beacon couldn’t be reached. Check your connection and try again.'
    );
  });
});
