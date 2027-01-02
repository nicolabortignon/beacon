// A profile's "Reports to" (Canopus): everyone above the person, from the top down to their direct
// manager. The profile carries the direct manager, which shows at once; the rest comes from the
// org chart's chain (GET /org-chart/{id}/chain). Pure, so it can be unit-tested in Node.

import { managersFromChain, type OrgChartPerson, type UserProfile, type UserSummary } from '@beacon/core';
import type { ApiError } from './api';

export type ChainState =
  | { readonly status: 'idle' }
  | { readonly status: 'loading' }
  | { readonly status: 'loaded'; readonly people: readonly OrgChartPerson[] }
  | { readonly status: 'failed'; readonly error: ApiError };

type ProfileLine = Pick<UserProfile, 'id' | 'status' | 'manager'>;

/** Whether the profile's chain is worth asking for: deactivated people's is a 404, and nobody is above someone without a manager. */
export function shouldLoadChain(profile: ProfileLine): boolean {
  return profile.manager !== null && profile.status === 'active';
}

/** The managers to list, top first: the chain once it's here, otherwise the direct manager alone. */
export function managersToShow(profile: ProfileLine, chain: ChainState): UserSummary[] {
  if (profile.manager === null) return [];
  const fromChain = chain.status === 'loaded' ? managersFromChain(chain.people, profile.id) : null;
  return fromChain !== null && fromChain.length > 0 ? fromChain : [profile.manager];
}

/** Why the rest of the line couldn't be loaded, or null when there's nothing to say: a 404 means the person left meanwhile. */
export function chainFailure(chain: ChainState): ApiError | null {
  if (chain.status !== 'failed') return null;
  return chain.error.kind === 'http' && chain.error.status === 404 ? null : chain.error;
}

/** Read out when a collapsed line opens, since the row that was pressed goes. */
export function revealedAnnouncement(count: number): string {
  return `Showing all ${count} managers.`;
}
