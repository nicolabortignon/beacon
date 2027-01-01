// Runs the app's view reporter (views.ts) against React, React Native and the network. Lists of posts
// tell it what's on screen through FlatList viewability pairs; a post screen reports its post when it
// opens. While another screen covers a list, or the app is in the background, the list's posts stop
// counting; going to the background also sends what's waiting.

import { SEEN_LIMITS } from '@beacon/core';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useId, useMemo, useRef } from 'react';
import { AppState, type ListViewToken } from 'react-native';
import { reportPostViews } from '../engagementApi';
import { useApi, useSession } from '../session';
import { createViewReporter, viewReportOutcome, type ViewReportOutcome, type ViewedPost } from './views';

/** A FlatList viewability pair (React Native doesn't export the type). */
export interface ViewabilityPair {
  readonly viewabilityConfig: { readonly itemVisiblePercentThreshold?: number; readonly viewAreaCoveragePercentThreshold?: number };
  readonly onViewableItemsChanged: (info: { viewableItems: ListViewToken[]; changed: ListViewToken[] }) => void;
}

let send: (postIds: readonly string[]) => Promise<ViewReportOutcome> = async () => 'retry';

/** The app's one reporter, so each post is reported once per session whichever screen shows it. */
export const viewReporter = createViewReporter({ send: (postIds) => send(postIds) });

// One AppState subscription for the app, however many lists report views.
let watchers = 0;
let subscription: { remove(): void } | null = null;
function watchBackground(): () => void {
  if (watchers++ === 0) {
    subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') void viewReporter.flush();
    });
  }
  return () => {
    if (--watchers === 0) {
      subscription?.remove();
      subscription = null;
    }
  };
}

/** Points the reporter at the signed-in person and their server. */
function useViewReporter(): void {
  const api = useApi();
  const userId = useSession().user?.id ?? null;
  useEffect(() => {
    send = async (postIds) => viewReportOutcome(await reportPostViews(api, postIds));
    viewReporter.setViewer(api.authenticated ? userId : null, api.baseUrl);
  }, [api, userId]);
  useEffect(() => watchBackground(), []);
}

const HALF = SEEN_LIMITS.visibleFraction * 100;

/**
 * View reporting for one list of posts: pairs for its FlatList's `viewabilityConfigCallbackPairs`,
 * the same for the list's whole life. A post counts when at least half of it is on screen, or, for a
 * post taller than the screen, when it fills at least half of it. `postOf` picks the post out of a
 * row, or null for rows that aren't posts.
 */
export function usePostViewability<T>(postOf: (item: T) => ViewedPost | null): readonly ViewabilityPair[] {
  useViewReporter();
  const id = useId();
  const postOfRef = useRef(postOf);
  useEffect(() => {
    postOfRef.current = postOf;
  });

  // What each measure last said is on screen, and whether the list can be seen at all.
  const last = useRef(new Map<string, readonly ViewedPost[]>());
  const focused = useRef(true);
  const active = useRef(AppState.currentState === 'active');
  const apply = useCallback(() => {
    const showing = focused.current && active.current;
    for (const [source, posts] of last.current) {
      if (showing) viewReporter.visible(source, posts);
      else viewReporter.clear(source);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      apply();
      return () => {
        focused.current = false;
        apply();
      };
    }, [apply]),
  );

  useEffect(() => {
    const listener = AppState.addEventListener('change', (state) => {
      active.current = state === 'active';
      apply();
    });
    const sources = last.current;
    return () => {
      listener.remove();
      for (const source of sources.keys()) viewReporter.clear(source);
    };
  }, [apply]);

  return useMemo(() => {
    const pair = (source: string, viewabilityConfig: ViewabilityPair['viewabilityConfig']): ViewabilityPair => ({
      viewabilityConfig,
      onViewableItemsChanged: ({ viewableItems }) => {
        // The tokens aren't typed by row; they hold this list's rows.
        last.current.set(
          source,
          viewableItems.flatMap(({ item }) => {
            const post = postOfRef.current(item as T);
            return post === null ? [] : [post];
          }),
        );
        apply();
      },
    });
    return [pair(`${id}:half`, { itemVisiblePercentThreshold: HALF }), pair(`${id}:area`, { viewAreaCoveragePercentThreshold: HALF })];
  }, [id, apply]);
}

/** Reports a post as seen once its page has loaded it. */
export function useReportOpened(post: ViewedPost | null): void {
  useViewReporter();
  const id = post?.id ?? null;
  const authorId = post?.authorId ?? null;
  useEffect(() => {
    if (id !== null && authorId !== null) viewReporter.opened({ id, authorId });
  }, [id, authorId]);
}
