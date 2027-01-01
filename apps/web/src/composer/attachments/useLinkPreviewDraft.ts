import {extractBeaconMarkdown, type LinkPreview} from '@beacon/core';
import {useQuery} from '@tanstack/react-query';
import {useCallback, useEffect, useState} from 'react';
import {fetchLinkPreview} from '../../lib/mediaApi';

/** The first http(s) link of a body, whose preview a post gets, or null. */
export function firstLinkOf(body: string): string | null {
  if (body.trim() === '') return null;
  return extractBeaconMarkdown(body).links[0] ?? null;
}

export type LinkPreviewState =
  | {status: 'none'}
  | {status: 'loading'}
  | {status: 'ready'; preview: LinkPreview};

export interface LinkPreviewDraft {
  /** The body's first link, as of when typing last stopped. */
  link: string | null;
  setLink: (link: string | null) => void;
  /** Nothing, a skeleton while Beacon fetches it, or the preview. */
  state: LinkPreviewState;
  /** Turns the preview of the current first link off. */
  remove: () => void;
  /** The `linkPreview` field a post with `body` needs, if any. */
  field: (body: string) => {linkPreview?: boolean};
  reset: () => void;
}

/**
 * The link preview of a post being written: Beacon fetches it (`POST /link-previews`) for the
 * body's first link, and the author can turn it off, which a different first link undoes. None
 * shows while the post has attachments or a poll (`isSuppressed`).
 *
 * When editing, the author's setting (`linkPreviewOff`) is where it starts. A preview that's on
 * shows the post's own preview for the link it has, or asks for one when the post has none to show
 * (not fetched yet, or kept away by attachments). A preview that's off stays off for that link,
 * as if it had been removed; a new first link turns previews back on (`linkPreview: true`) unless
 * it's removed too.
 */
export function useLinkPreviewDraft({
  isSuppressed,
  edit
}: {
  isSuppressed: boolean;
  /** The post being edited. */
  edit?: {body: string; linkPreview: LinkPreview | null; linkPreviewOff: boolean};
}): LinkPreviewDraft {
  // The post as it was when editing began.
  const [{initialLink, initialPreview, initiallyOff}] = useState(() => ({
    initialLink: edit ? firstLinkOf(edit.body) : null,
    initialPreview: edit?.linkPreview ?? null,
    initiallyOff: edit?.linkPreviewOff ?? false
  }));
  const [link, setLink] = useState<string | null>(initialLink);
  // A preview the author turned off starts as removed for the post's own link.
  const [removedLink, setRemovedLink] = useState<string | null>(() =>
    initiallyOff ? initialLink : null
  );

  // A different first link brings previews back.
  useEffect(() => {
    setRemovedLink(removed => (removed !== null && removed !== link ? null : removed));
  }, [link]);

  const isRemoved = link !== null && removedLink === link;
  // The post's own preview, for the link it has, needs no asking.
  const isPostsOwn = initialPreview !== null && link === initialLink;
  const query = useQuery({
    queryKey: ['link-preview', link],
    queryFn: ({signal}) => fetchLinkPreview(link!, signal),
    enabled: link !== null && !isRemoved && !isSuppressed && !isPostsOwn,
    staleTime: 10 * 60_000,
    retry: false,
    refetchOnWindowFocus: false
  });

  let state: LinkPreviewState = {status: 'none'};
  if (link !== null && !isRemoved && !isSuppressed) {
    if (isPostsOwn) {
      state = {status: 'ready', preview: initialPreview};
    } else if (query.data) {
      state = {status: 'ready', preview: query.data};
    } else if (query.fetchStatus === 'fetching') {
      state = {status: 'loading'};
    }
  }

  const remove = useCallback(() => setRemovedLink(link), [link]);

  const field = useCallback(
    (body: string): {linkPreview?: boolean} => {
      const current = firstLinkOf(body);
      if (current === null) return {};
      const removed = removedLink === current;
      // A new post, or one whose preview was on: only a removal needs saying.
      if (!initiallyOff) return removed ? {linkPreview: false} : {};
      // One whose preview was off: a new first link that isn't removed turns it back on.
      return !removed && current !== initialLink ? {linkPreview: true} : {};
    },
    [removedLink, initiallyOff, initialLink]
  );

  const reset = useCallback(() => {
    setLink(null);
    setRemovedLink(null);
  }, []);

  return {link, setLink, state, remove, field, reset};
}
