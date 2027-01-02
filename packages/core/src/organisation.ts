/**
 * How the organisation appears (Fomalhaut part 3): its name and logo. `GET /setup` gives both to
 * anyone, signed in or not; owners and admins change them from Admin › Organisation.
 *
 * organisation.contract.ts checks these against the server's OpenAPI contract (@beacon/api).
 */

import type { SetupStatus } from './accounts';

/** Where the logo is served, without a session, while it's the logo. */
export const LOGO_PATH = '/api/v1/organisation/logo';

/** The shortest an image's longest side may be to become a logo, as the server checks. */
export const MIN_LOGO_SIDE = 96;

/** The longest the organisation's name may be, in characters, as the server checks. */
export const MAX_ORG_NAME_LENGTH = 100;

/** The organisation's logo: transparent squares, served without a session while it's the logo. */
export interface OrgLogo {
  /** The logo's media ID: a new one each time the logo changes. */
  id: string;
  /** The 96 × 96 square: a header's 32 px mark, up to 3×. */
  small: string;
  /** The 192 × 192 square: larger places, such as the sign-in screen. */
  large: string;
}

/** `PATCH /admin/organisation`, `PUT` and `DELETE /admin/organisation/logo`. */
export interface Organisation {
  name: string;
  /** `null` without a logo: show Beacon's wordmark instead. */
  logo: OrgLogo | null;
}

/** `PATCH /admin/organisation`: the name, checked as setup checks it. */
export interface UpdateOrganisationRequest {
  name: string;
}

/** `PUT /admin/organisation/logo`: one of the caller's uploads that no post has. */
export interface SetOrganisationLogoRequest {
  uploadId: string;
}

/** The logo whose media is `id`, with the paths the server gives. */
export function orgLogo(id: string): OrgLogo {
  return { id, small: `${LOGO_PATH}/${id}/96`, large: `${LOGO_PATH}/${id}/192` };
}

/** What the header and the sign-in screens show. */
export interface OrgBrand {
  /** The organisation's name, or "Beacon" before there is one. */
  name: string;
  /** The logo, or `null`: show Beacon's wordmark instead. */
  logo: OrgLogo | null;
}

/** The brand `GET /setup` describes, falling back to Beacon's name and wordmark. */
export function orgBrand(status: SetupStatus | undefined): OrgBrand {
  const name = status?.orgName?.trim();
  return { name: name || 'Beacon', logo: status?.orgLogo ?? null };
}

/** A page's document title: "Home · Example Ltd", or "Home · Beacon" without a name. */
export function documentTitle(page: string, orgName: string | null | undefined): string {
  return `${page} · ${orgName?.trim() || 'Beacon'}`;
}

/**
 * Whether an uploaded image can be a logo by its size: its longest side at least
 * {@link MIN_LOGO_SIDE}. Unknown sizes are left to the server.
 */
export function isLogoLargeEnough(width: number | null, height: number | null): boolean {
  if (width === null && height === null) return true;
  return Math.max(width ?? 0, height ?? 0) >= MIN_LOGO_SIDE;
}
