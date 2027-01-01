// The composer's link preview, as the plan describes it: the preview of the body's first link,
// asked for once typing pauses, shown as a card the person can remove. Removing it sends
// `linkPreview: false`; a different first link brings previews back. No card while the post has
// attachments or a poll. Editing starts from the post's own preview, and only sends `linkPreview`
// when the person changed it. Pure, so it can be unit-tested in Node.

import { extractBeaconMarkdown, type LinkPreview, type Post } from '@beacon/core';

/** The link whose preview the post gets: the first http(s) link outside code, as the server picks it. */
export function firstLink(source: string): string | null {
  return extractBeaconMarkdown(source).links[0] ?? null;
}

export interface LinkPreviewState {
  /** The first link as of the last pause in typing; null when there's none. */
  readonly link: string | null;
  /** The link whose preview the person removed. A different first link clears it. */
  readonly removedFor: string | null;
  /** Answers so far, by link: a preview, or null when the server has none. */
  readonly previews: Readonly<Record<string, LinkPreview | null>>;
  /** The link being asked about. */
  readonly loading: string | null;
  /** Editing: the post's first link and whether it had a preview when it opened. */
  readonly initial: { readonly link: string | null; readonly on: boolean } | null;
}

export const initialLinkPreviewState: LinkPreviewState = { link: null, removedFor: null, previews: {}, loading: null, initial: null };

export type LinkPreviewAction =
  /** Typing paused with this first link. */
  | { readonly type: 'settled'; readonly link: string | null }
  | { readonly type: 'loading'; readonly link: string }
  | { readonly type: 'loaded'; readonly link: string; readonly preview: LinkPreview | null }
  /** No answer: nothing is shown, and a later pause may ask again. */
  | { readonly type: 'failed'; readonly link: string }
  | { readonly type: 'removed' }
  /** Editing: the post as it was. */
  | { readonly type: 'post-loaded'; readonly post: Pick<Post, 'body' | 'linkPreview'> };

export function linkPreviewReducer(state: LinkPreviewState, action: LinkPreviewAction): LinkPreviewState {
  switch (action.type) {
    case 'settled': {
      if (action.link === state.link) return state;
      const removedFor = action.link !== null && action.link !== state.removedFor ? null : state.removedFor;
      return { ...state, link: action.link, removedFor };
    }
    case 'loading':
      return { ...state, loading: action.link };
    case 'loaded':
      return { ...state, loading: state.loading === action.link ? null : state.loading, previews: { ...state.previews, [action.link]: action.preview } };
    case 'failed':
      return state.loading === action.link ? { ...state, loading: null } : state;
    case 'removed':
      return state.link === null ? state : { ...state, removedFor: state.link };
    case 'post-loaded': {
      const link = firstLink(action.post.body);
      const on = action.post.linkPreview !== null;
      return {
        link,
        // A post without a preview may have it turned off; the app can't tell, so it leaves it that way.
        removedFor: on || link === null ? null : link,
        previews: link !== null && action.post.linkPreview !== null ? { [link]: action.post.linkPreview } : {},
        loading: null,
        initial: { link, on },
      };
    }
  }
}

export type LinkPreviewCard = { readonly kind: 'none' } | { readonly kind: 'loading'; readonly link: string } | { readonly kind: 'preview'; readonly preview: LinkPreview };

/** What the composer shows. `suppressed` while the post has attachments or a poll. */
export function linkPreviewCard(state: LinkPreviewState, suppressed: boolean): LinkPreviewCard {
  const { link } = state;
  if (suppressed || link === null || state.removedFor === link) return { kind: 'none' };
  if (state.loading === link) return { kind: 'loading', link };
  const preview = state.previews[link];
  return preview === undefined || preview === null ? { kind: 'none' } : { kind: 'preview', preview };
}

/** The link whose preview is wanted and not known yet, if any (whether or not it's being asked about). */
export function linkToFetch(state: LinkPreviewState, suppressed: boolean): string | null {
  const { link } = state;
  if (suppressed || link === null || state.removedFor === link || link in state.previews) return null;
  return link;
}

/**
 * The post's `linkPreview`, or undefined to leave it out: false when the person removed the preview
 * of the current first link (unless it was already off), true when editing turns a preview that was
 * off back on because the first link changed.
 */
export function linkPreviewField(state: LinkPreviewState): boolean | undefined {
  const { link, removedFor, initial } = state;
  const removed = link !== null && removedFor === link;
  if (initial === null) return removed ? false : undefined;
  if (initial.on) return removed ? false : undefined;
  return link !== null && link !== initial.link && !removed ? true : undefined;
}
