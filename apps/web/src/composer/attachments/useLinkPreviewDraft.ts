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
 * When editing, the post's own preview shows for the link it has. When that's null (turned off,
 * not fetched yet, or nothing usable) the editor shows none for that link and leaves the setting
 * alone; a new first link turns previews back on (`linkPreview: true`) unless it's removed too.
 */
export function useLinkPreviewDraft({
  isSuppressed,
  edit
}: {
  isSuppressed: boolean;
  /** The post being edited. */
  edit?: {body: string; linkPreview: LinkPreview | null};
}): LinkPreviewDraft {
  // The post as it was when editing began.
  const [{initialLink, initialPreview}] = useState(() => ({
    initialLink: edit ? firstLinkOf(edit.body) : null,
    initialPreview: edit?.linkPreview ?? null
  }));
  const isEdit = edit !== undefined;
  const [link, setLink] = useState<string | null>(initialLink);
  const [removedLink, setRemovedLink] = useState<string | null>(null);

  // A different first link brings previews back.
  useEffect(() => {
    setRemovedLink(removed => (removed !== null && removed !== link ? null : removed));
  }, [link]);

  const isRemoved = link !== null && removedLink === link;
  const isPostsOwn = isEdit && link !== null && link === initialLink;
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
      if (initialPreview) state = {status: 'ready', preview: initialPreview};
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
      if (!isEdit) return removed ? {linkPreview: false} : {};
      if (current === initialLink) return removed ? {linkPreview: false} : {};
      return {linkPreview: !removed};
    },
    [removedLink, isEdit, initialLink]
  );

  const reset = useCallback(() => {
    setLink(null);
    setRemovedLink(null);
  }, []);

  return {link, setLink, state, remove, field, reset};
}
