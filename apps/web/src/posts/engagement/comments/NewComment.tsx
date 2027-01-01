import {serializeMention} from '@beacon/core';
import {useQueryClient} from '@tanstack/react-query';
import {type Ref, useEffect, useImperativeHandle, useRef, useState} from 'react';
import {userSummaryOf} from '../../../lib/people';
import {newIdempotencyKey} from '../../../lib/posts';
import {useCurrentUser} from '../../../lib/session';
import {toast} from '../../../lib/toast';
import {announce} from '../../../ui/announce';
import type {CommentEditorHandle} from './CommentEditor';
import {LazyCommentEditor} from './LazyCommentEditor';
import {commentRefusal, sendComment} from './sendComment';
import {
  dropUnsentComment,
  keptUnsentComment,
  openComposer,
  returnUnsentComment,
  type UnsentComment
} from './unsentComments';

export interface NewCommentProps {
  postId: string;
  /** The thread's top-level comment, for a reply. */
  parentId: string | null;
  /** Someone to mention at the start: the person a reply answers. */
  initialMention?: {name: string; userId: string} | null;
  autoFocus?: boolean;
  handleRef?: Ref<CommentEditorHandle>;
}

// Said when the composer has closed by the time its comment comes back unsent.
const KEPT_FOR_LATER = {
  comment: 'Its text will be back when you next open the post’s comments.',
  reply: 'Its text will be back when you next reply in that thread.'
};

/**
 * Writing a comment, or a reply in a thread. Sending empties the editor and shows the comment at
 * once; if the server refuses it, the comment goes, its text comes back to the editor, and the
 * reason shows under it. If the editor has closed by then, a toast says so and the text waits
 * for it to open again. Each comment goes with an Idempotency-Key; sending the same text again
 * after a failure that may have posted it reuses that key, so it can't be posted twice.
 */
export function NewComment({postId, parentId, initialMention, autoFocus, handleRef}: NewCommentProps) {
  const queryClient = useQueryClient();
  const me = useCurrentUser();
  const editor = useRef<CommentEditorHandle>(null);
  const userId = me?.id;
  // A comment of theirs that came back unsent while this composer was closed.
  const [kept] = useState(() => keptUnsentComment(queryClient, postId, parentId, userId));
  const [initialBody, setInitialBody] = useState(kept?.body);
  const [error, setError] = useState<string | null>(kept?.error ?? null);
  // The last attempt that failed but may have reached the server, with its key.
  const uncertain = useRef<{body: string; key: string} | null>(
    kept?.idempotencyKey ? {body: kept.body, key: kept.idempotencyKey} : null
  );
  useImperativeHandle(
    handleRef,
    () => ({
      focus: () => editor.current?.focus(),
      addMention: (name, userId) => editor.current?.addMention(name, userId),
      restore: body => editor.current?.restore(body)
    }),
    []
  );

  useEffect(() => {
    if (kept) dropUnsentComment(queryClient, postId, parentId);
    if (!userId) return;
    return openComposer(queryClient, postId, parentId, {
      userId,
      receive: comment => {
        if (comment.idempotencyKey) {
          uncertain.current = {body: comment.body, key: comment.idempotencyKey};
        }
        if (editor.current) editor.current.restore(comment.body);
        // The editor is still loading: it starts with the text.
        else setInitialBody(previous => (previous ? `${comment.body}\n\n${previous}` : comment.body));
        setError(comment.error);
      }
    });
  }, [queryClient, postId, parentId, kept, userId]);

  const what = parentId === null ? 'comment' : 'reply';
  // Kept text that mentions the person already needn't mention them again.
  const mention =
    initialMention &&
    initialBody?.includes(serializeMention(initialMention.name, initialMention.userId))
      ? null
      : initialMention;

  function submit(body: string) {
    if (!me) return;
    setError(null);
    // The key of an earlier try with this text that may have been posted: it goes again with it.
    const reused = uncertain.current?.body === body ? uncertain.current.key : null;
    const key = reused ?? newIdempotencyKey();
    uncertain.current = null;
    void sendComment(queryClient, {
      postId,
      parentId,
      author: userSummaryOf(me),
      body,
      idempotencyKey: key
    }).then(result => {
      if (result.ok) {
        announce(parentId === null ? 'Comment posted.' : 'Reply posted.');
        return;
      }
      // Unclear while any try with the key may have been posted: this one, or an earlier one (a
      // refusal since only says this try wasn't).
      const unclear =
        result.mayHaveBeenPosted || (reused !== null && result.idempotencyKey === reused);
      const unsent: UnsentComment = {
        body,
        error: `Your ${what} wasn’t posted. ${commentRefusal(result.error)}`,
        idempotencyKey: unclear ? result.idempotencyKey : null,
        userId: me.id
      };
      // Dropped when they're no longer the one signed in: then nothing is said, to anyone.
      if (returnUnsentComment(queryClient, postId, parentId, unsent) === 'kept') {
        toast('negative', `${unsent.error} ${KEPT_FOR_LATER[what]}`);
      }
    });
  }

  return (
    <LazyCommentEditor
      handleRef={editor}
      label={parentId === null ? 'Write a comment' : 'Write a reply'}
      placeholder={parentId === null ? 'Write a comment…' : 'Write a reply…'}
      submitLabel={parentId === null ? 'Comment' : 'Reply'}
      initialBody={initialBody}
      initialMention={mention}
      autoFocus={autoFocus}
      clearOnSubmit
      onSubmit={submit}
      error={error}
    />
  );
}
