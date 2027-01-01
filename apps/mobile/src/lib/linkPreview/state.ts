// The composer's link preview, as the plan describes it: the preview of the body's first link,
// asked for once typing pauses, shown as a card the person can remove. Removing it sends
// `linkPreview: false`; a different first link brings previews back. No card while the post has
// attachments or a poll. Editing starts from the post's own setting, and sends `linkPreview` when
// what the person sees would otherwise differ from what the saved post gets. Pure, so it can be
// unit-tested in Node.

import { extractBeaconMarkdown, type LinkPreview, type Post } from '@beacon/core';

/** The link whose preview the post gets: the first http(s) link outside code, as the server picks it. */
export function firstLink(source: string): string | null {
  return extractBeaconMarkdown(source).links[0] ?? null;
}

/**
 * Whether a post's preview was on when the composer opened it. `unknown` when the post can't say:
 * one with attachments or a poll has no preview either way.
 */
export type PreviewSetting = 'on' | 'off' | 'unknown';

/**
 * A post's setting, read from the post. Posts don't carry it yet, so a preview means on, none means
 * off (it may also be a site with nothing to show), and none on a post with attachments or a poll
 * can't tell. Once posts say whether their preview is off, this reads that instead.
 */
export function previewSettingOf(post: Pick<Post, 'linkPreview' | 'attachments' | 'poll'>): PreviewSetting {
  if (post.linkPreview !== null) return 'on';
  return post.attachments.length > 0 || post.poll !== null ? 'unknown' : 'off';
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
  /** Editing: the post's first link and its setting when it opened. */
  readonly initial: { readonly link: string | null; readonly setting: PreviewSetting } | null;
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
  | { readonly type: 'post-loaded'; readonly post: Pick<Post, 'body' | 'linkPreview' | 'attachments' | 'poll'> };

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
      const setting = previewSettingOf(action.post);
      return {
        link,
        // Off stays off, as if the person had removed it; a different first link brings it back.
        removedFor: setting === 'off' && link !== null ? link : null,
        previews: link !== null && action.post.linkPreview !== null ? { [link]: action.post.linkPreview } : {},
        loading: null,
        initial: { link, setting },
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
 * The post's `linkPreview`, or undefined to leave it out. A new post, or one whose preview was on,
 * sends false once the person removes the card. One whose preview was off (or couldn't say) sends
 * true for a new first link the person hasn't removed, as the plan resets a removal then, whether
 * or not its preview has arrived, and whenever a card is showing; one that couldn't say also sends
 * false once the card is removed.
 */
export function linkPreviewField(state: LinkPreviewState, suppressed: boolean): boolean | undefined {
  const { link, initial } = state;
  const removed = link !== null && state.removedFor === link;
  if (initial === null || initial.setting === 'on') return removed ? false : undefined;
  if (removed) return initial.setting === 'unknown' ? false : undefined;
  if (link === null) return undefined;
  return link !== initial.link || linkPreviewCard(state, suppressed).kind !== 'none' ? true : undefined;
}
