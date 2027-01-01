// The composer's media in one piece: its attachments (attachments/useComposerAttachments.ts) and its
// link preview (linkPreview/useComposerLinkPreview.ts), with what the composer needs from them for
// its checks and its request. The plan keeps them apart: a post with a poll takes no attachments,
// and neither a poll nor attachments go with a link preview.

import type { Attachment, AttachmentInput, Post } from '@beacon/core';
import { useCallback, useMemo, useState } from 'react';
import type { ApiClient } from '../api';
import { attachmentsChanged } from '../attachments/state';
import { useComposerAttachments, type AttachmentDeps, type ComposerAttachments } from '../attachments/useComposerAttachments';
import { useComposerLinkPreview, type ComposerLinkPreview } from '../linkPreview/useComposerLinkPreview';

export interface ComposerMediaOptions {
  readonly api: ApiClient;
  /** The composer's text, serialised to Beacon Markdown. */
  readonly source: string;
  readonly editing: boolean;
  /** True while the composer has a poll (the engagement track's poll builder): no attachments, no link preview. */
  readonly pollActive: boolean;
  readonly deps: AttachmentDeps;
}

export interface ComposerMedia {
  readonly attachments: ComposerAttachments;
  readonly linkPreview: ComposerLinkPreview;
  /** False while there's a poll or the post already has 10 attachments. */
  readonly canAttach: boolean;
  /**
   * For the poll builder: false while the post has attachments (a post has a poll or attachments,
   * never both) and when editing (a poll can't be added to a post afterwards).
   */
  readonly canAddPoll: boolean;
  readonly linkPreviewSuppressed: boolean;
  /** For composerStatus: attachments done or on their way, any media at all, and edit changes. */
  readonly status: { readonly attachmentCount: number; readonly hasMedia: boolean; readonly otherChanges: boolean };
  /** Uploads the post waits for before it's sent. */
  readonly waitingFor: number;
  /** An upload failed: the person retries or removes it before posting. */
  readonly blocked: boolean;
  /** The media part of the draft. */
  readonly draft: { readonly attachments: AttachmentInput[]; readonly linkPreview: boolean | undefined };
  /** Editing: the attachment list differs from the post's. */
  readonly attachmentsChanged: boolean;
  /** Editing: the post as it was. */
  loadPost(post: Pick<Post, 'body' | 'attachments' | 'linkPreview' | 'linkPreviewOff' | 'poll'>): void;
}

export function useComposerMedia({ api, source, editing, pollActive, deps }: ComposerMediaOptions): ComposerMedia {
  const attachments = useComposerAttachments(api, deps);
  const { items, summary, inputs, remaining, load } = attachments;
  const linkPreviewSuppressed = pollActive || items.length > 0;
  const linkPreview = useComposerLinkPreview({ api, source, suppressed: linkPreviewSuppressed });
  const [initial, setInitial] = useState<readonly Attachment[] | null>(null);

  const { loadPost: loadLinkPreview } = linkPreview;
  const loadPost = useCallback(
    (post: Pick<Post, 'body' | 'attachments' | 'linkPreview' | 'linkPreviewOff' | 'poll'>) => {
      setInitial(post.attachments);
      load(post.attachments);
      loadLinkPreview(post);
    },
    [load, loadLinkPreview],
  );

  const changed = useMemo(() => editing && initial !== null && attachmentsChanged(initial, items), [editing, initial, items]);
  const status = useMemo(
    () => ({ attachmentCount: summary.done + summary.pending, hasMedia: summary.total > 0, otherChanges: changed || (editing && linkPreview.field !== undefined) }),
    [summary, changed, editing, linkPreview.field],
  );
  const draft = useMemo(() => ({ attachments: inputs, linkPreview: linkPreview.field }), [inputs, linkPreview.field]);

  return {
    attachments,
    linkPreview,
    canAttach: !pollActive && remaining > 0,
    canAddPoll: !editing && items.length === 0,
    linkPreviewSuppressed,
    status,
    waitingFor: summary.pending,
    blocked: summary.failed > 0,
    draft,
    attachmentsChanged: changed,
    loadPost,
  };
}
