// The reader's pending announcements against React and the network (announcements.ts). They're fetched
// when Home opens, when it comes back into view, when the app comes back from the background, whenever
// the store is invalidated (the realtime stream's `announcement.*` events, after each acknowledgement
// settles, after publishing, ending or unpublishing), and every minute while Home is on screen and the
// app in the foreground (every five while the stream is live).

import type { Announcement } from '@beacon/core';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import type { ApiClient, ApiError } from './api';
import { useLivePollInterval } from './live/context';
import {
  PENDING_ANNOUNCEMENTS_REFRESH_MS,
  announcementsStore,
  isGoneAnyway,
  type AnnouncementsSnapshot,
  type AnnouncementsStore,
} from './announcements';
import { acknowledgeAnnouncement, getPendingAnnouncements } from './announcementsApi';
import { listMyGroups } from './groupsApi';

/** The store's snapshot: pending announcements, those being acknowledged, and the company group. */
export function useAnnouncementsSnapshot(store: AnnouncementsStore = announcementsStore): AnnouncementsSnapshot {
  return useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
}

/**
 * Keeps the pending announcements up to date while Home is mounted. Mount it once, on Home: the tabs
 * stay mounted while signed in, and signing out removes them, taking the announcements with them.
 */
export function usePendingAnnouncementsUpdates(api: ApiClient, store: AnnouncementsStore = announcementsStore): void {
  const inFlight = useRef<AbortController | null>(null);
  const findingCompany = useRef<AbortController | null>(null);
  // Set once a lookup succeeded without finding the company group: looking again would find the same.
  const lookedUp = useRef(false);

  /**
   * Readers who may publish are offered "Make an announcement…" on their own posts in the company
   * group; if no announcement has named that group yet, it's looked up once (it comes first in their
   * groups). Failures are quiet: it's tried again after the next check. An answer without it isn't
   * asked for again while Home is mounted; an announcement naming it still teaches the store. Called
   * off when Home goes, so a late answer can't reach the next person's store.
   */
  const findCompanyGroup = useCallback(async () => {
    if (findingCompany.current !== null || lookedUp.current) return;
    const controller = new AbortController();
    findingCompany.current = controller;
    const result = await listMyGroups(api, controller.signal);
    if (findingCompany.current === controller) findingCompany.current = null;
    if (!result.ok) return;
    const company = result.data.items.find((group) => group.isCompany);
    if (company !== undefined) store.learnCompanyGroup(company.id);
    else lookedUp.current = true;
  }, [api, store]);

  /** One check at a time: a newer one cancels the older. Failures are quiet; the banners keep what they had. */
  const fetchPending = useCallback(async () => {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    const token = store.beginFetch();
    const result = await getPendingAnnouncements(api, controller.signal);
    if (inFlight.current === controller) inFlight.current = null;
    if (!result.ok) return;
    store.fetched(token, result.data);
    const { pending, companyGroupId } = store.snapshot();
    if (pending?.viewerCanPublish === true && companyGroupId === null) void findCompanyGroup();
  }, [api, store, findCompanyGroup]);

  useEffect(() => {
    void fetchPending();
    const stopListening = store.onInvalidate(() => void fetchPending());
    return () => {
      stopListening();
      inFlight.current?.abort();
      findingCompany.current?.abort();
      findingCompany.current = null;
    };
  }, [fetchPending, store]);

  // While Home is on screen: every minute, and back from the background (even by way of inactive),
  // but not after only being inactive, behind the app switcher or a system alert. Coming back to
  // Home checks too; its first focus doesn't, as opening it just did.
  const focusedBefore = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (focusedBefore.current) void fetchPending();
      focusedBefore.current = true;
      let wasInBackground = AppState.currentState === 'background';
      const subscription = AppState.addEventListener('change', (next) => {
        if (next === 'background') wasInBackground = true;
        else if (next === 'active' && wasInBackground) {
          wasInBackground = false;
          void fetchPending();
        }
      });
      return () => {
        subscription.remove();
      };
    }, [fetchPending]),
  );
  const pollMs = useLivePollInterval(PENDING_ANNOUNCEMENTS_REFRESH_MS);
  useFocusEffect(
    useCallback(() => {
      const timer = setInterval(() => {
        if (AppState.currentState === 'active') void fetchPending();
      }, pollMs);
      return () => clearInterval(timer);
    }, [fetchPending, pollMs]),
  );

  // The announcements were this person's.
  useEffect(() => () => store.clear(), [store]);
}

export type AcknowledgeOutcome =
  /** The server recorded it: screen readers hear `announcementDoneMessage`. */
  | { readonly kind: 'acknowledged' }
  /** It had ended, been unpublished or its post deleted: its banner left anyway. */
  | { readonly kind: 'gone' }
  /** It wasn't recorded: the banner stays, and the reader is told why. */
  | { readonly kind: 'failed'; readonly error: ApiError }
  /** Already being acknowledged: nothing more was sent. */
  | { readonly kind: 'busy' };

/**
 * Acknowledges (or dismisses) a pending announcement. Its banner shows progress meanwhile and leaves
 * once the server has recorded it, or at once if it has ended or gone, so screen readers never hear
 * "acknowledged" before a failure. If the server refuses, or can't be reached (at once while offline,
 * or after the client's time limit), the banner stays. Either way the pending list is checked again
 * once it settles, calling off any check still on its way, and the store ignores checks that began
 * before, so none can bring it back.
 */
export async function acknowledgePending(api: ApiClient, store: AnnouncementsStore, announcement: Announcement): Promise<AcknowledgeOutcome> {
  if (!store.beginAcknowledging(announcement.id)) return { kind: 'busy' };
  const result = await acknowledgeAnnouncement(api, announcement.id);
  let outcome: AcknowledgeOutcome;
  if (result.ok) outcome = { kind: 'acknowledged' };
  else if (isGoneAnyway(result.error)) outcome = { kind: 'gone' };
  else outcome = { kind: 'failed', error: result.error };
  if (outcome.kind === 'failed') store.acknowledgeFailed(announcement.id);
  else store.acknowledged(announcement.id);
  store.invalidate();
  return outcome;
}

export interface PendingAnnouncementsView {
  /** Newest published first. Empty before the first answer. */
  readonly items: readonly Announcement[];
  readonly acknowledgingIds: ReadonlySet<string>;
  readonly acknowledge: (announcement: Announcement) => Promise<AcknowledgeOutcome>;
}

const NONE: readonly Announcement[] = [];

/** The banners' data and the acknowledge action, for Home. */
export function usePendingAnnouncements(api: ApiClient, store: AnnouncementsStore = announcementsStore): PendingAnnouncementsView {
  const { pending, acknowledging } = useAnnouncementsSnapshot(store);
  const acknowledge = useCallback((announcement: Announcement) => acknowledgePending(api, store, announcement), [api, store]);
  return { items: pending?.items ?? NONE, acknowledgingIds: acknowledging, acknowledge };
}
