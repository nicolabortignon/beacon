import type {Organisation, SetupStatus} from '@beacon/core';
import {api, contractData} from './api';
import {problemOf} from './http';
import {uploadFailure} from './mediaApi';

// Admin › Organisation (Fomalhaut part 3): the organisation's name and logo. Everything else in
// the app reads them from `GET /setup` (setupStatusQuery), so a change is written into that
// query's data as soon as the server confirms it.

/** The image types Beacon decodes, and so the only ones offered for a logo. SVG isn't one. */
export const LOGO_FILE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;

/** What the page says about a file that can't be a logo by its type. */
export const CHOOSE_AN_IMAGE = 'Choose a PNG, JPEG, GIF or WebP image.';

/** What the page says about an image smaller than a logo's squares. */
export const TOO_SMALL =
  'This image is too small for a logo. Use one at least 96 pixels wide or tall.';

export const organisationAdminApi = {
  rename: (name: string): Promise<Organisation> =>
    contractData(api.PATCH('/api/v1/admin/organisation', {body: {name}})),
  setLogo: (uploadId: string): Promise<Organisation> =>
    contractData(api.PUT('/api/v1/admin/organisation/logo', {body: {uploadId}})),
  removeLogo: (): Promise<Organisation> =>
    contractData(api.DELETE('/api/v1/admin/organisation/logo'))
};

/** `status` with `organisation`'s name and logo, for the query everything reads them from. */
export function withOrganisation(
  status: SetupStatus | undefined,
  organisation: Organisation
): SetupStatus {
  return {
    needsSetup: status?.needsSetup ?? false,
    orgName: organisation.name,
    orgLogo: organisation.logo
  };
}

/** Whether a file's type is one a logo can be made from. */
export function isLogoFileType(type: string): boolean {
  return (LOGO_FILE_TYPES as readonly string[]).includes(type);
}

/** Why a logo wasn't set, for the reader: the server's words about the upload, if it had any. */
export function logoFailure(error: unknown): string {
  const onUpload = problemOf(error)?.fieldErrors.uploadId;
  return onUpload ?? uploadFailure(error).message;
}
