import {useQueryClient} from '@tanstack/react-query';
import {type Ref, useImperativeHandle, useRef, useState} from 'react';
import {userSummaryOf} from '../../../lib/people';
import {newIdempotencyKey} from '../../../lib/posts';
import {useCurrentUser} from '../../../lib/session';
import type {CommentEditorHandle} from './CommentEditor';
import {LazyCommentEditor} from './LazyCommentEditor';
import {commentRefusal, sendComment} from './sendComment';

export interface NewCommentProps {
  postId: string;
  /** The thread's top-level comment, for a reply. */
  parentId: string | null;
  /** Someone to mention at the start: the person a reply answers. */
  initialMention?: {name: string; userId: string} | null;
  autoFocus?: boolean;
  handleRef?: Ref<CommentEditorHandle>;
}

/**
 * Writing a comment, or a reply in a thread. Sending empties the editor and shows the comment at
 * once; if the server refuses it, the comment goes, its text comes back to the editor, and the
 * reason shows under it. Each comment goes with an Idempotency-Key; sending the same text again
 * after a failure that may have posted it reuses that key, so it can't be posted twice.
 */
export function NewComment({postId, parentId, initialMention, autoFocus, handleRef}: NewCommentProps) {
  const queryClient = useQueryClient();
  const me = useCurrentUser();
  const editor = useRef<CommentEditorHandle>(null);
  const [error, setError] = useState<string | null>(null);
  // The last attempt that failed but may have reached the server, with its key.
  const uncertain = useRef<{body: string; key: string} | null>(null);
  useImperativeHandle(
    handleRef,
    () => ({
      focus: () => editor.current?.focus(),
      addMention: (name, userId) => editor.current?.addMention(name, userId),
      restore: body => editor.current?.restore(body)
    }),
    []
  );

  const what = parentId === null ? 'comment' : 'reply';

  function submit(body: string) {
    if (!me) return;
    setError(null);
    const key = uncertain.current?.body === body ? uncertain.current.key : newIdempotencyKey();
    uncertain.current = null;
    void sendComment(queryClient, {
      postId,
      parentId,
      author: userSummaryOf(me),
      body,
      idempotencyKey: key
    }).then(result => {
      if (result.ok) return;
      if (result.mayHaveBeenPosted) uncertain.current = {body, key};
      editor.current?.restore(body);
      setError(`Your ${what} wasn’t posted. ${commentRefusal(result.error)}`);
    });
  }

  return (
    <LazyCommentEditor
      handleRef={editor}
      label={parentId === null ? 'Write a comment' : 'Write a reply'}
      placeholder={parentId === null ? 'Write a comment…' : 'Write a reply…'}
      submitLabel={parentId === null ? 'Comment' : 'Reply'}
      initialMention={initialMention}
      autoFocus={autoFocus}
      clearOnSubmit
      onSubmit={submit}
      error={error}
    />
  );
}
