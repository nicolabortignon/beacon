// The body of a post's screen once the post has loaded: the post, then its comments ("View earlier
// comments" above, replies under each comment on request), and the comment bar docked at the
// bottom, above the keyboard. A long press on a comment opens an action sheet (React, Reply, Copy
// text, Edit, Delete, as its viewer flags allow, and Report on others' comments). People who can't
// comment see why instead of the bar, except while editing a comment of theirs, which authors who
// left an open group can still do. Opened from a link to a comment (a notification), it loads the
// thread until that comment is there, scrolls to it and moves screen readers to it, unless the
// reader has started scrolling, typing or pressing things first.

import type { Comment, Post, ReactionType } from '@beacon/core';
import { MAX_CONTENT_WIDTH, ProgressCircle, Text, useShowToast, useTheme, useToastBottomInset } from '@beacon/ui-native';
import * as Clipboard from 'expo-clipboard';
import { useIsFocused } from 'expo-router';
import { useHeaderHeight } from 'expo-router/react-navigation';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type ComponentRef } from 'react';
import { Alert, FlatList, KeyboardAvoidingView, Platform, TextInput, View, type LayoutChangeEvent } from 'react-native';
import { ErrorNotice } from '@/components/ErrorNotice';
import { CommentBar } from '@/components/engagement/CommentBar';
import { CommentRow, EarlierCommentsRow, PendingCommentRow, RepliesControlRow } from '@/components/engagement/CommentRows';
import { CommentsClosedNotice } from '@/components/engagement/CommentsClosedNotice';
import { PostScreenContext } from '@/components/engagement/PostScreenContext';
import { ReactionPicker } from '@/components/engagement/ReactionPicker';
import { useActionSheet } from '@/components/ActionSheetHost';
import { useReportSheet } from '@/components/moderation/ReportSheet';
import { PostCard } from '@/components/PostCard';
import { serializeSegments } from '@/lib/composer/segments';
import type { BodyRejection } from '@/lib/composer/submission';
import type { CommentTarget } from '@/lib/engagement/commentTarget';
import {
  COMMENT_ACTION_HINTS,
  COMMENT_ACTION_LABELS,
  PENDING_ACTION_LABELS,
  commentActions,
  commentCopyText,
  discardPendingMessage,
  pendingActions,
  pendingFailedAnnouncement,
  pendingSheetTitle,
  replacePendingMessage,
  type CommentAction,
  type PendingAction,
} from '@/lib/engagement/commentActions';
import { commentBarReducer, commentBarVisible, initialCommentBar, type NewComment } from '@/lib/engagement/commentDraft';
import { REACTION_LABELS } from '@/lib/engagement/reactions';
import type { PendingComment, ThreadRow } from '@/lib/engagement/thread';
import { useCommentReveal } from '@/lib/engagement/useCommentReveal';
import { useCommentThread } from '@/lib/engagement/useCommentThread';
import type { ReactionControls } from '@/lib/engagement/useReaction';
import { useReportOpened } from '@/lib/engagement/useViewReporting';
import { appEvents } from '@/lib/events';
import { announce } from '@/lib/feedback';
import { mayReport } from '@/lib/reports';
import { useApi, useSession } from '@/lib/session';
import { systemConfirmsCopy, useShowFailure } from '@/lib/toast';
import { useKeyboardHeight } from '@/lib/useKeyboardVisible';

interface PickerRequest {
  readonly subject: string;
  readonly current: ReactionType | null;
  readonly choose: (reaction: ReactionType | null) => void;
}

export interface PostThreadProps {
  post: Post;
  now: number;
  onPressMore: (post: Post) => void;
  /** Loads the post again; pull to refresh also reloads the comments. */
  onReloadPost: () => void;
  reloadingPost: boolean;
  /** Opened with a post's Comment button: the comment bar gets the caret. */
  focusComment: boolean;
  /** Opened from a link to a comment: shown once it has loaded. */
  target?: CommentTarget | null;
}

export function PostThread({ post, now, onPressMore, onReloadPost, reloadingPost, focusComment, target = null }: PostThreadProps) {
  const api = useApi();
  const { user } = useSession();
  const { colors, spacing } = useTheme();
  const headerHeight = useHeaderHeight();
  const showSheet = useActionSheet();
  const openReport = useReportSheet();
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const list = useRef<FlatList<ThreadRow>>(null);
  const showToast = useShowToast();
  const showFailure = useShowFailure();

  // While the screen is on show, its toasts sit above the comment bar (or the notice in its place),
  // and on iOS above the keyboard the bar rides on: Android makes room for the keyboard itself.
  const [dockedHeight, setDockedHeight] = useState<number | null>(null);
  const keyboardHeight = useKeyboardHeight();
  const focused = useIsFocused();
  useToastBottomInset(focused && dockedHeight !== null ? dockedHeight + keyboardHeight : null);
  const measureDocked = useCallback((event: LayoutChangeEvent) => setDockedHeight(event.nativeEvent.layout.height), []);

  // Opening the post's page counts as seeing it.
  useReportOpened({ id: post.id, authorId: post.author.id });

  const self = useMemo(
    () => (user === null ? null : { id: user.id, displayName: user.displayName, jobTitle: user.jobTitle, department: user.department, photo: user.photo }),
    [user],
  );
  const selfId = user?.id ?? null;
  const { canComment } = post.viewer;
  const latestPost = useRef(post);
  useEffect(() => {
    latestPost.current = post;
  });
  // The post's comment count follows the comments sent and deleted here, on every screen showing it;
  // only the count, so other screens keep the rest of their copy.
  const onCountChange = useCallback((delta: number) => {
    const current = latestPost.current;
    appEvents.emit({ type: 'post-patched', postId: current.id, patch: { commentCount: Math.max(0, current.commentCount + delta) } });
  }, []);
  const thread = useCommentThread({ api, postId: post.id, self, onCountChange });
  const { send: sendComment, retrySend, discard, update, saveEdit, remove, showReplies, moreReplies, hideReplies, loadOlder, retry, refresh: refreshComments } = thread;

  // A link's comment: scrolled to once it's in the list, then screen readers move to it. Whatever the
  // reader does first (scrolling, the comment bar, the thread's buttons, refreshing) wins.
  const reveal = useCommentReveal(thread, target, list);
  const { focusKey, tookFocus, takeOver } = reveal;

  const [bar, dispatchBar] = useReducer(commentBarReducer, initialCommentBar);
  const latestBar = useRef(bar);
  useEffect(() => {
    latestBar.current = bar;
  });
  const [restoredRejection, setRestoredRejection] = useState<BodyRejection | null>(null);

  const focusBar = useCallback(() => input.current?.focus(), []);
  const screen = useMemo(() => ({ postId: post.id, focusCommentBar: focusBar }), [post.id, focusBar]);

  // One reaction picker for all the comments, mounted the first time it's wanted.
  const [picker, setPicker] = useState<PickerRequest | null>(null);
  const [pickerVisible, setPickerVisible] = useState(false);
  const pick = useCallback((comment: Comment, reaction: ReactionControls) => {
    setPicker({
      subject: `Comment by ${comment.author.displayName}`,
      current: reaction.shown.viewerReaction,
      choose: (next) => {
        reaction.choose(next);
        announce(next === null ? 'Reaction removed.' : `Reacted with ${REACTION_LABELS[next]}.`);
      },
    });
    setPickerVisible(true);
  }, []);

  const reply = useCallback(
    (comment: Comment) => {
      dispatchBar({ type: 'reply', comment, selfId });
      focusBar();
    },
    [selfId, focusBar],
  );

  const copy = useCallback(
    (text: string) => {
      Clipboard.setStringAsync(text).then(
        // Android 13 and later show what was copied themselves.
        () => (systemConfirmsCopy(Platform.OS, Platform.Version) ? announce('Copied.') : showToast('positive', 'Copied.')),
        () => showToast('negative', 'Couldn’t copy the text'),
      );
    },
    [showToast],
  );

  const confirmDelete = useCallback(
    (comment: Comment) => {
      const reply = comment.parentId !== null;
      const deleteComment = async () => {
        const result = await remove(comment);
        if (result.ok) showToast('positive', reply ? 'Reply deleted.' : 'Comment deleted.');
        else showFailure(reply ? 'The reply wasn’t deleted' : 'The comment wasn’t deleted', result.error, deleteComment);
      };
      Alert.alert(
        'Delete this comment?',
        comment.parentId === null && comment.replyCount > 0
          ? 'Its replies will be deleted too, for everyone. This can’t be undone.'
          : 'It will be removed for everyone, and this can’t be undone.',
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Delete', style: 'destructive', onPress: deleteComment },
        ],
        // Back closes it on Android, as Cancel does.
        { cancelable: true },
      );
    },
    [remove, showToast, showFailure],
  );

  const openActions = useCallback(
    (comment: Comment, reaction: ReactionControls) => {
      const run = (action: CommentAction) => {
        switch (action) {
          case 'react':
            pick(comment, reaction);
            return;
          case 'reply':
            reply(comment);
            return;
          case 'copy':
            copy(commentCopyText(comment.body));
            return;
          case 'edit':
            dispatchBar({ type: 'edit', comment });
            focusBar();
            return;
          case 'report':
            openReport({ kind: 'comment', id: comment.id });
            return;
          case 'delete':
            confirmDelete(comment);
            return;
        }
      };
      showSheet({
        title: `Comment by ${comment.author.displayName}`,
        actions: commentActions(comment, { mayReport: mayReport({ authorId: comment.author.id }, selfId) }).map((action) => ({
          key: action,
          label: COMMENT_ACTION_LABELS[action],
          destructive: action === 'delete',
          accessibilityHint: COMMENT_ACTION_HINTS[action],
          onPress: () => run(action),
        })),
      });
    },
    [pick, reply, copy, focusBar, confirmDelete, showSheet, openReport, selfId],
  );

  /**
   * A comment that wasn't sent goes back in the bar, asking first if something else is being written.
   * Its last try goes with it when that may have created it, so sending it unchanged can't post it twice.
   */
  const editPending = useCallback(
    (pending: PendingComment) => {
      const restore = () => {
        dispatchBar({ type: 'restore', segments: pending.segments, replyTo: pending.replyTo, unclear: pending.unclear });
        setRestoredRejection(pending.failure?.rejected ?? null);
        discard(pending.localId);
        focusBar();
      };
      if (serializeSegments(latestBar.current.composer.segments).trim() === '') {
        restore();
        return;
      }
      Alert.alert(
        'Replace what you’re writing?',
        replacePendingMessage(pending),
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Replace', style: 'destructive', onPress: restore },
        ],
        { cancelable: true },
      );
    },
    [discard, focusBar],
  );

  const openPendingActions = useCallback(
    (pending: PendingComment) => {
      const run = (action: PendingAction) => {
        switch (action) {
          case 'retry':
            retrySend(pending.localId);
            return;
          case 'edit':
            editPending(pending);
            return;
          case 'copy':
            copy(commentCopyText(pending.draft.body));
            return;
          case 'discard':
            Alert.alert(
              'Discard this comment?',
              discardPendingMessage(pending),
              [
                { text: 'Cancel', style: 'cancel' },
                { text: 'Discard', style: 'destructive', onPress: () => discard(pending.localId) },
              ],
              { cancelable: true },
            );
            return;
        }
      };
      showSheet({
        title: pendingSheetTitle(pending),
        actions: pendingActions(pending, { canComment }).map((action) => ({
          key: action,
          label: PENDING_ACTION_LABELS[action],
          destructive: action === 'discard',
          onPress: () => run(action),
        })),
      });
    },
    [retrySend, editPending, copy, discard, showSheet, canComment],
  );
  const copyPending = useCallback((pending: PendingComment) => copy(commentCopyText(pending.draft.body)), [copy]);

  // Screen readers hear what became of a comment being sent.
  const statuses = useRef(new Map<string, PendingComment['status']>());
  useEffect(() => {
    const byId = new Map(thread.state.pending.map((pending) => [pending.localId, pending] as const));
    for (const [localId, status] of statuses.current) {
      if (status !== 'sending') continue;
      const pending = byId.get(localId);
      if (pending === undefined) announce('Comment sent.');
      else if (pending.status === 'failed') announce(pendingFailedAnnouncement(pending));
    }
    statuses.current = new Map(thread.state.pending.map((pending) => [pending.localId, pending.status] as const));
  }, [thread.state.pending]);

  const send = useCallback(
    (comment: NewComment) => {
      sendComment(comment);
      setRestoredRejection(null);
      // A new comment goes at the end of the list; a reply goes under the comment it answers.
      if (comment.replyTo === null) requestAnimationFrame(() => list.current?.scrollToEnd({ animated: true }));
    },
    [sendComment],
  );

  // Rows render again when the time moves on, or when one takes focus.
  const rowsExtra = useMemo(() => ({ now, focusKey }), [now, focusKey]);

  const renderRow = ({ item }: { item: ThreadRow }) => {
    switch (item.kind) {
      case 'earlier':
        return (
          <EarlierCommentsRow
            status={item.status}
            onPress={() => {
              takeOver();
              if (item.status === 'error') retry();
              else loadOlder();
            }}
          />
        );
      case 'comment':
        return (
          <CommentRow
            comment={item.comment}
            replyTo={item.replyTo}
            now={now}
            onReply={reply}
            onActions={openActions}
            onPickReaction={pick}
            onChanged={update}
            takeFocus={item.key === focusKey}
            onTookFocus={tookFocus}
          />
        );
      case 'pending':
        return (
          <PendingCommentRow
            pending={item.pending}
            canComment={canComment}
            onRetry={(pending) => retrySend(pending.localId)}
            onEdit={editPending}
            onCopy={copyPending}
            onActions={openPendingActions}
          />
        );
      case 'replies':
        return (
          <RepliesControlRow
            control={item.control}
            onShow={() => {
              takeOver();
              showReplies(item.parentId);
            }}
            onMore={() => {
              takeOver();
              moreReplies(item.parentId);
            }}
            onHide={() => {
              takeOver();
              hideReplies(item.parentId);
            }}
          />
        );
    }
  };

  const { state } = thread;
  const header = (
    <View style={{ gap: spacing[400], paddingBottom: spacing[100] }}>
      <PostCard post={post} showGroup now={now} onPressMore={onPressMore} />
      <View style={{ gap: spacing[100] }}>
        <Text variant="titleSm" accessibilityRole="header">
          Comments
        </Text>
        {!state.loaded && state.status === 'loading' ? (
          <View style={{ paddingVertical: spacing[300], alignItems: 'center' }}>
            <ProgressCircle label="Loading comments" size="S" />
          </View>
        ) : !state.loaded && state.status === 'error' && state.error !== null ? (
          <ErrorNotice error={state.error} onRetry={retry} />
        ) : state.loaded && state.comments.length === 0 && state.pending.length === 0 ? (
          <Text tone="subdued">{canComment ? 'No comments yet. Start the conversation.' : 'No comments yet.'}</Text>
        ) : null}
        {state.loaded && state.status === 'error' && state.request === 'refresh' && state.error !== null ? <ErrorNotice error={state.error} onRetry={retry} /> : null}
      </View>
    </View>
  );

  return (
    <PostScreenContext.Provider value={screen}>
      <KeyboardAvoidingView
        style={{ flex: 1, backgroundColor: colors.backgroundBase }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={Platform.OS === 'ios' ? headerHeight : 0}
      >
        <FlatList<ThreadRow>
          ref={list}
          data={thread.rows}
          extraData={rowsExtra}
          keyExtractor={(row) => row.key}
          renderItem={renderRow}
          onScrollToIndexFailed={reveal.scrollFailed}
          onScrollBeginDrag={takeOver}
          ListHeaderComponent={header}
          refreshing={reloadingPost || (state.request === 'refresh' && state.status === 'loading')}
          onRefresh={() => {
            takeOver();
            onReloadPost();
            refreshComments();
          }}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
          style={{ flex: 1 }}
          contentContainerStyle={{
            paddingTop: spacing[300],
            paddingBottom: spacing[500],
            paddingHorizontal: spacing[400],
            width: '100%',
            maxWidth: MAX_CONTENT_WIDTH + 2 * spacing[400],
            alignSelf: 'center',
          }}
        />
        <View onLayout={measureDocked}>
          {commentBarVisible(canComment, bar) ? (
            <CommentBar
              bar={bar}
              dispatch={dispatchBar}
              inputRef={input}
              onSend={send}
              onSaveEdit={saveEdit}
              // Someone who can't comment gets the bar only to edit, so it's new then: it takes the caret itself.
              autoFocus={focusComment || bar.mode.kind === 'edit'}
              onFocus={takeOver}
              rejected={restoredRejection}
            />
          ) : (
            <CommentsClosedNotice post={post} />
          )}
        </View>
        {picker !== null ? (
          <ReactionPicker visible={pickerVisible} current={picker.current} onChoose={picker.choose} onClose={() => setPickerVisible(false)} subject={picker.subject} />
        ) : null}
      </KeyboardAvoidingView>
    </PostScreenContext.Provider>
  );
}
