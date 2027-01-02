import type { OrgChartPerson, UserProfile } from '@beacon/core';
import { describe, expect, it } from 'vitest';
import type { ApiError } from './api';
import { chainFailure, managersToShow, revealedAnnouncement, shouldLoadChain, type ChainState } from './reportingLine';

const person = (id: string, displayName = id): OrgChartPerson => ({ id, displayName, jobTitle: null, department: null, photo: null, reportCount: 1 });
const summary = ({ id, displayName, jobTitle, department, photo }: OrgChartPerson) => ({ id, displayName, jobTitle, department, photo });
const theo = { id: 'theo', status: 'active', manager: summary(person('priya')) } satisfies Pick<UserProfile, 'id' | 'status' | 'manager'>;
const httpError = (status: number): ApiError => ({ kind: 'http', status, code: null, title: null, detail: null, fieldErrors: [], retryAfterSeconds: null });

describe('shouldLoadChain', () => {
  it('loads the chain of an active person with a manager', () => {
    expect(shouldLoadChain(theo)).toBe(true);
  });

  it('skips people without a manager, and deactivated people, whose chain is a 404', () => {
    expect(shouldLoadChain({ ...theo, manager: null })).toBe(false);
    expect(shouldLoadChain({ ...theo, status: 'deactivated' })).toBe(false);
  });
});

describe('managersToShow', () => {
  it('is the direct manager until the chain arrives, or when it fails', () => {
    for (const chain of [{ status: 'idle' }, { status: 'loading' }, { status: 'failed', error: httpError(502) }] as ChainState[]) {
      expect(managersToShow(theo, chain).map((m) => m.id)).toEqual(['priya']);
    }
  });

  it('is the chain without the person once it arrives, top first', () => {
    const chain: ChainState = { status: 'loaded', people: [person('maya'), person('priya'), person('theo')] };
    expect(managersToShow(theo, chain).map((m) => m.id)).toEqual(['maya', 'priya']);
  });

  it('keeps the direct manager when the chain does not end with the person', () => {
    const chain: ChainState = { status: 'loaded', people: [person('maya'), person('priya')] };
    expect(managersToShow(theo, chain).map((m) => m.id)).toEqual(['priya']);
  });

  it('is nobody without a manager', () => {
    expect(managersToShow({ ...theo, manager: null }, { status: 'idle' })).toEqual([]);
  });
});

describe('chainFailure', () => {
  it('is the error of a failed chain, except a 404 (the person left meanwhile)', () => {
    expect(chainFailure({ status: 'failed', error: httpError(502) })).toEqual(httpError(502));
    expect(chainFailure({ status: 'failed', error: httpError(404) })).toBeNull();
    expect(chainFailure({ status: 'loading' })).toBeNull();
  });
});

describe('revealedAnnouncement', () => {
  it('says how many managers now show', () => {
    expect(revealedAnnouncement(6)).toBe('Showing all 6 managers.');
  });
});
