// Runs the composer's link preview (state.ts): finds the first link once typing has paused for
// MEDIA_LIMITS.linkPreviewDebounceMs, asks the server for its preview (which also warms the
// server's cache for the post), and drops answers for a link that's no longer first. The app never
// contacts the linked site itself.

import { MEDIA_LIMITS, type Post } from '@beacon/core';
import { useCallback, useEffect, useMemo, useReducer } from 'react';
import type { ApiClient } from '../api';
import { requestLinkPreview } from '../mediaApi';
import { firstLink, initialLinkPreviewState, linkPreviewCard, linkPreviewField, linkPreviewReducer, linkToFetch, type LinkPreviewCard } from './state';

export interface ComposerLinkPreviewOptions {
  readonly api: ApiClient;
  /** The composer's text, serialised to Beacon Markdown. */
  readonly source: string;
  /** True while the post has attachments or a poll: no card, and nothing is asked. */
  readonly suppressed: boolean;
}

export interface ComposerLinkPreview {
  readonly card: LinkPreviewCard;
  /** The post's `linkPreview`, or undefined to leave it out. */
  readonly field: boolean | undefined;
  /** "Remove link preview". */
  remove(): void;
  /** Editing: the post as it was, so its preview shows straight away and its setting is kept. */
  loadPost(post: Pick<Post, 'body' | 'linkPreview' | 'attachments' | 'poll'>): void;
}

export function useComposerLinkPreview({ api, source, suppressed }: ComposerLinkPreviewOptions): ComposerLinkPreview {
  const [state, dispatch] = useReducer(linkPreviewReducer, initialLinkPreviewState);

  // The first link, once typing pauses: parsing waits for the pause too.
  useEffect(() => {
    const timer = setTimeout(() => dispatch({ type: 'settled', link: firstLink(source) }), MEDIA_LIMITS.linkPreviewDebounceMs);
    return () => clearTimeout(timer);
  }, [source]);

  // One request per wanted link; a link that stops being wanted (no longer first, removed, or the
  // post gained attachments) cancels its request.
  const wanted = linkToFetch(state, suppressed);
  useEffect(() => {
    if (wanted === null) return;
    const controller = new AbortController();
    let settled = false;
    dispatch({ type: 'loading', link: wanted });
    requestLinkPreview(api, wanted, controller.signal).then((result) => {
      settled = true;
      if (controller.signal.aborted) return;
      if (result.ok) dispatch({ type: 'loaded', link: wanted, preview: result.data.preview });
      else dispatch({ type: 'failed', link: wanted });
    });
    return () => {
      if (settled) return;
      controller.abort();
      dispatch({ type: 'failed', link: wanted });
    };
  }, [api, wanted]);

  const remove = useCallback(() => dispatch({ type: 'removed' }), []);
  const loadPost = useCallback((post: Pick<Post, 'body' | 'linkPreview' | 'attachments' | 'poll'>) => dispatch({ type: 'post-loaded', post }), []);
  const card = useMemo(() => linkPreviewCard(state, suppressed), [state, suppressed]);

  return { card, field: linkPreviewField(state, suppressed), remove, loadPost };
}
