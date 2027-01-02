// The rows of a post's comments: a comment (or a reply, indented), a comment being sent or that
// wasn't sent, a thread's "View N replies", and "View earlier comments". A long press on a comment
// opens its actions; screen readers find them in the actions of the comment's first element, the
// author's link, which also says who wrote it, whether it's a reply and to whom, and when. A
// comment a moderator removed shows its tombstone instead, with nothing to do (Eltanin).

import { parseBeaconMarkdown, type Comment } from '@beacon/core';
import { Avatar, Button, ProgressCircle, Text, useShowToast, useTheme } from '@beacon/ui-native';
import { useRouter } from 'expo-router';
import { memo, useCallback, useEffect, useMemo, useRef, type ComponentRef, type ReactNode, type Ref } from 'react';
import { AccessibilityInfo, Linking, Pressable, Text as NativeText, View } from 'react-native';
import { BeaconMarkdown } from '@/components/BeaconMarkdown';
import { EngagementIcon } from '@/components/engagement/EngagementIcon';
import { ReactionSummaryButton } from '@/components/engagement/ReactionSummaryButton';
import { commentAuthorLabel, pendingActions, pendingSpokenState, pendingStatus } from '@/lib/engagement/commentActions';
import { reactionButton, reactionCountsParam } from '@/lib/engagement/reactions';
import { REMOVED_COMMENT_TEXT, removedCommentLabel } from '@/lib/engagement/removedComment';
import type { PendingComment, RepliesControl } from '@/lib/engagement/thread';
import { useReaction, type ReactionControls } from '@/lib/engagement/useReaction';
import { hapticTap } from '@/lib/feedback';
import { apiErrorMessage } from '@/lib/messages';
import { useApi } from '@/lib/session';
import { formatDateTime, formatTimeAgo, parseTime } from '@/lib/time';
import { useShowFailure } from '@/lib/toast';

const AVATAR = 36;
const REPLY_AVATAR = 28;

/** Where a reply's avatar starts: under the text of the comment it answers. */
function useIndent(reply: boolean): number {
  const { spacing } = useTheme();
  return reply ? AVATAR + spacing[200] : 0;
}

/** The author's avatar as a link to their profile, a touch target tall, carrying the comment's actions for screen readers. */
function AuthorLink({
  name,
  id,
  label,
  size,
  onPress,
  onActions,
  ref,
}: {
  name: string;
  /** The author's account ID, for their avatar's colour; none while it's unknown. */
  id: string | undefined;
  label: string;
  size: number;
  onPress: () => void;
  onActions?: () => void;
  ref?: Ref<ComponentRef<typeof View>>;
}) {
  const theme = useTheme();
  const slop = Math.max(0, (theme.minTouchTarget - size) / 2);
  return (
    <Pressable
      ref={ref}
      accessibilityRole="link"
      accessibilityLabel={label}
      accessibilityHint="Opens their profile"
      accessibilityActions={onActions === undefined ? undefined : [{ name: 'longpress', label: 'Comment actions' }]}
      onAccessibilityAction={(event) => {
        if (event.nativeEvent.actionName === 'longpress') onActions?.();
      }}
      onPress={onPress}
      onLongPress={onActions}
      hitSlop={slop}
      style={{ borderRadius: size / 2 }}
    >
      <Avatar name={name} id={id} size={size} />
    </Pressable>
  );
}

/** The grey bubble holding the author's name and the text. */
function Bubble({ name, children, faded = false, onLongPress }: { name: string; children: ReactNode; faded?: boolean; onLongPress?: () => void }) {
  const { colors, spacing, cornerRadius } = useTheme();
  return (
    // Not an element for screen readers: the author's link before it says who wrote it, and the text
    // inside is read as it is, with its links and mentions.
    <Pressable
      accessible={false}
      onLongPress={onLongPress}
      delayLongPress={400}
      style={({ pressed }) => ({
        alignSelf: 'flex-start',
        maxWidth: '100%',
        gap: spacing[50],
        paddingHorizontal: spacing[300],
        paddingVertical: spacing[200],
        borderRadius: cornerRadius.extraLarge,
        borderCurve: 'continuous',
        backgroundColor: pressed && onLongPress !== undefined ? colors.gray[200] : colors.backgroundLayer1,
        opacity: faded ? 0.6 : 1,
      })}
    >
      <Text variant="titleSm" accessibilityElementsHidden importantForAccessibility="no">
        {name}
      </Text>
      {children}
    </Pressable>
  );
}

function useLinkHandlers() {
  const router = useRouter();
  const showToast = useShowToast();
  return {
    openLink: useCallback(
      (href: string) => {
        Linking.openURL(href).catch(() => showToast('negative', 'Couldn’t open the link'));
      },
      [showToast],
    ),
    openPerson: useCallback((userId: string) => router.push({ pathname: '/people/[id]', params: { id: userId } }), [router]),
    openHashtag: useCallback((tag: string) => router.push({ pathname: '/hashtags/[tag]', params: { tag } }), [router]),
  };
}

/** The Like, Reply and reactions line under a comment; each a touch target tall. */
function InlineAction({ label, hint, selected, emoji, onPress, onLongPress }: { label: string; hint?: string; selected?: boolean; emoji?: string; onPress: () => void; onLongPress?: () => void }) {
  const theme = useTheme();
  const { colors, spacing, cornerRadius } = theme;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={selected === undefined ? undefined : { selected }}
      accessibilityActions={onLongPress === undefined ? undefined : [{ name: 'longpress', label: 'Choose a reaction' }]}
      onAccessibilityAction={(event) => {
        if (event.nativeEvent.actionName === 'longpress') onLongPress?.();
      }}
      onPress={onPress}
      onLongPress={
        onLongPress === undefined
          ? undefined
          : () => {
              hapticTap('open');
              onLongPress();
            }
      }
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing[75],
        minHeight: theme.minTouchTarget,
        minWidth: theme.minTouchTarget,
        justifyContent: 'center',
        paddingHorizontal: spacing[100],
        borderRadius: cornerRadius.medium,
        backgroundColor: pressed ? colors.gray[200] : 'transparent',
      })}
    >
      {emoji !== undefined ? <NativeText style={{ fontSize: 14, lineHeight: 18 }}>{emoji}</NativeText> : null}
      <Text variant="metaStrong" style={{ color: selected === true ? colors.neutralContent : colors.detailText }}>
        {label}
      </Text>
    </Pressable>
  );
}

export interface CommentRowProps {
  comment: Comment;
  /** For a reply, the author of the comment it's under. */
  replyTo: string | null;
  now: number;
  onReply: (comment: Comment) => void;
  onActions: (comment: Comment, reaction: ReactionControls) => void;
  onPickReaction: (comment: Comment, reaction: ReactionControls) => void;
  /** Its reactions changed on the server. */
  onChanged: (comment: Comment) => void;
  /**
   * The comment a link pointed to (a notification): screen readers move to it once the list has
   * scrolled it into view, then `onTookFocus` is called.
   */
  takeFocus?: boolean;
  onTookFocus?: () => void;
}

/** How long the list takes to scroll a comment into view before screen readers move to it. */
const FOCUS_AFTER_SCROLL_MS = 500;

/** A comment or reply, or in its place the tombstone of one a moderator removed. */
export const CommentRow = memo(function CommentRow(props: CommentRowProps) {
  if (props.comment.removedByModerator) {
    return <RemovedCommentRow comment={props.comment} replyTo={props.replyTo} now={props.now} takeFocus={props.takeFocus} onTookFocus={props.onTookFocus} />;
  }
  return <LiveCommentRow {...props} />;
});

/**
 * A comment a moderator removed, in its place (Eltanin): the author's avatar and name, "Removed by
 * a moderator" in a dashed outline with no fill (as chat's tombstones), and when it was written;
 * no actions, reactions or Reply. One element for screen readers: "Ada Lovelace, 5 minutes ago:
 * Removed by a moderator". Its replies stay under it, as rows of their own.
 */
const RemovedCommentRow = memo(function RemovedCommentRow({
  comment,
  replyTo,
  now,
  takeFocus = false,
  onTookFocus,
}: Pick<CommentRowProps, 'comment' | 'replyTo' | 'now' | 'takeFocus' | 'onTookFocus'>) {
  const { colors, spacing, cornerRadius } = useTheme();
  const reply = comment.parentId !== null;
  const indent = useIndent(reply);
  const created = parseTime(comment.createdAt);
  const time = created === null ? '' : formatTimeAgo(created, now);
  const label = removedCommentLabel({
    author: comment.author.displayName,
    replyTo,
    when: created === null ? null : `${formatTimeAgo(created, now)}, ${formatDateTime(created)}`,
  });
  const row = useRef<ComponentRef<typeof View>>(null);
  useEffect(() => {
    if (!takeFocus) return;
    const timer = setTimeout(() => {
      if (row.current !== null) AccessibilityInfo.sendAccessibilityEvent(row.current, 'focus');
      onTookFocus?.();
    }, FOCUS_AFTER_SCROLL_MS);
    return () => clearTimeout(timer);
  }, [takeFocus, onTookFocus]);
  return (
    <View ref={row} accessible accessibilityLabel={label} style={{ flexDirection: 'row', gap: spacing[200], paddingLeft: indent, paddingTop: spacing[200] }}>
      <Avatar name={comment.author.displayName} id={comment.author.id} size={reply ? REPLY_AVATAR : AVATAR} />
      <View style={{ flex: 1 }}>
        <View
          style={{
            alignSelf: 'flex-start',
            maxWidth: '100%',
            gap: spacing[50],
            paddingHorizontal: spacing[300] - 1,
            paddingVertical: spacing[200] - 1,
            borderWidth: 1,
            borderStyle: 'dashed',
            borderColor: colors.gray[400],
            borderRadius: cornerRadius.extraLarge,
            borderCurve: 'continuous',
          }}
        >
          <Text variant="titleSm">{comment.author.displayName}</Text>
          <Text variant="meta" style={{ color: colors.neutralSubduedContent }}>
            {REMOVED_COMMENT_TEXT}
          </Text>
        </View>
        {time !== '' ? (
          <Text variant="meta" style={{ paddingLeft: spacing[200], paddingTop: spacing[100] }}>
            {time}
          </Text>
        ) : null}
      </View>
    </View>
  );
});

const LiveCommentRow = memo(function LiveCommentRow({ comment, replyTo, now, onReply, onActions, onPickReaction, onChanged, takeFocus = false, onTookFocus }: CommentRowProps) {
  const api = useApi();
  const router = useRouter();
  const { spacing } = useTheme();
  const links = useLinkHandlers();
  const showFailure = useShowFailure();
  const latest = useRef(comment);
  useEffect(() => {
    latest.current = comment;
  });
  const reaction = useReaction({
    api,
    target: { kind: 'comment', id: comment.id },
    summary: comment.reactions,
    onConfirmed: (reactions) => onChanged({ ...latest.current, reactions }),
    onFailed: (error) => showFailure('Your reaction wasn’t saved', error),
  });
  const reply = comment.parentId !== null;
  const indent = useIndent(reply);
  const blocks = useMemo(() => parseBeaconMarkdown(comment.body), [comment.body]);
  const created = parseTime(comment.createdAt);
  const edited = comment.editedAt !== null;
  const time = [created === null ? null : formatTimeAgo(created, now), edited ? 'edited' : null].filter((part) => part !== null).join(' · ');
  const spoken = commentAuthorLabel({
    author: comment.author.displayName,
    replyTo,
    when: created === null ? null : `${formatTimeAgo(created, now)}, ${formatDateTime(created)}`,
    edited,
  });
  const button = reactionButton(reaction.shown);
  const actions = () => {
    hapticTap('open');
    onActions(comment, reaction);
  };

  // The author's link comes first and says who wrote it, and when: screen readers start there.
  const authorLink = useRef<ComponentRef<typeof View>>(null);
  useEffect(() => {
    if (!takeFocus) return;
    const timer = setTimeout(() => {
      if (authorLink.current !== null) AccessibilityInfo.sendAccessibilityEvent(authorLink.current, 'focus');
      onTookFocus?.();
    }, FOCUS_AFTER_SCROLL_MS);
    return () => clearTimeout(timer);
  }, [takeFocus, onTookFocus]);

  return (
    <View style={{ flexDirection: 'row', gap: spacing[200], paddingLeft: indent, paddingTop: spacing[200] }}>
      <AuthorLink
        ref={authorLink}
        name={comment.author.displayName}
        id={comment.author.id}
        label={spoken}
        size={reply ? REPLY_AVATAR : AVATAR}
        onPress={() => router.push({ pathname: '/people/[id]', params: { id: comment.author.id } })}
        onActions={actions}
      />
      <View style={{ flex: 1 }}>
        <Bubble name={comment.author.displayName} onLongPress={actions}>
          <BeaconMarkdown blocks={blocks} onPressLink={links.openLink} onPressMention={links.openPerson} onPressHashtag={links.openHashtag} />
        </Bubble>
        <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: spacing[100], paddingLeft: spacing[200] }}>
          {time !== '' ? (
            <Text variant="meta" accessibilityElementsHidden importantForAccessibility="no" style={{ marginRight: spacing[100] }}>
              {time}
            </Text>
          ) : null}
          {comment.viewer.canReact ? (
            <InlineAction
              label={button.label}
              hint={button.hint}
              selected={button.selected}
              emoji={button.selected ? button.emoji : undefined}
              onPress={reaction.tap}
              onLongPress={() => onPickReaction(comment, reaction)}
            />
          ) : null}
          {comment.viewer.canReply ? <InlineAction label="Reply" hint="Replies in this comment’s thread" onPress={() => onReply(comment)} /> : null}
          {reaction.shown.total > 0 ? (
            <View style={{ marginLeft: 'auto', paddingRight: spacing[100] }}>
              <ReactionSummaryButton
                compact
                summary={reaction.shown}
                onPress={() => router.push({ pathname: '/comments/[id]/reactions', params: { id: comment.id, counts: reactionCountsParam(reaction.shown) } })}
              />
            </View>
          ) : null}
        </View>
      </View>
    </View>
  );
});

export interface PendingCommentRowProps {
  pending: PendingComment;
  /** Whether the person can still comment: if not, the comment can only be copied or discarded. */
  canComment: boolean;
  onRetry: (pending: PendingComment) => void;
  onEdit: (pending: PendingComment) => void;
  onCopy: (pending: PendingComment) => void;
  onActions: (pending: PendingComment) => void;
}

/**
 * A comment being sent (faded, "Sending…"), or that wasn't sent: why, with Try again and Edit, or Copy
 * text for someone who can't comment any more. One whose last try may have created it says so.
 */
export const PendingCommentRow = memo(function PendingCommentRow({ pending, canComment, onRetry, onEdit, onCopy, onActions }: PendingCommentRowProps) {
  const router = useRouter();
  const { spacing } = useTheme();
  const links = useLinkHandlers();
  const reply = pending.draft.parentId !== null;
  const indent = useIndent(reply);
  const blocks = useMemo(() => parseBeaconMarkdown(pending.draft.body), [pending.draft.body]);
  const failed = pending.status === 'failed';
  const offered = pendingActions(pending, { canComment });
  // Where a comment's time would be, what's happening to it: "sending", "not sent".
  const label = commentAuthorLabel({ author: pending.author.displayName, replyTo: pending.replyTo?.author.displayName ?? null, when: pendingSpokenState(pending), edited: false });
  const actions = () => {
    hapticTap('open');
    onActions(pending);
  };
  return (
    <View style={{ flexDirection: 'row', gap: spacing[200], paddingLeft: indent, paddingTop: spacing[200] }}>
      <AuthorLink
        name={pending.author.displayName}
        id={pending.author.id === '' ? undefined : pending.author.id}
        label={label}
        size={reply ? REPLY_AVATAR : AVATAR}
        onPress={() => {
          if (pending.author.id !== '') router.push({ pathname: '/people/[id]', params: { id: pending.author.id } });
        }}
        onActions={actions}
      />
      <View style={{ flex: 1, gap: spacing[75] }}>
        <Bubble name={pending.author.displayName} faded={!failed} onLongPress={actions}>
          <BeaconMarkdown blocks={blocks} onPressLink={links.openLink} onPressMention={links.openPerson} onPressHashtag={links.openHashtag} />
        </Bubble>
        <Text variant="meta" tone={failed ? 'negative' : 'default'} accessibilityLiveRegion="polite" style={{ paddingLeft: spacing[200] }}>
          {pendingStatus(pending)}
        </Text>
        {failed ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[200], paddingLeft: spacing[200] }}>
            {offered.includes('retry') ? (
              <Button variant="secondary" onPress={() => onRetry(pending)}>
                Try again
              </Button>
            ) : null}
            {offered.includes('edit') ? (
              <Button variant="secondary" fillStyle="outline" onPress={() => onEdit(pending)} accessibilityHint="Puts the comment back in the comment bar">
                Edit
              </Button>
            ) : (
              <Button variant="secondary" fillStyle="outline" onPress={() => onCopy(pending)} accessibilityHint="Copies the comment’s text">
                Copy text
              </Button>
            )}
          </View>
        ) : null}
      </View>
    </View>
  );
});

/** "View 3 replies", "View more replies" and "Hide replies", or replies loading or failing to load. */
export function RepliesControlRow({ control, onShow, onMore, onHide }: { control: RepliesControl; onShow: () => void; onMore: () => void; onHide: () => void }) {
  const theme = useTheme();
  const { colors, spacing, cornerRadius } = theme;
  const indent = useIndent(true);
  const link = (label: string, onPress: () => void, icon = false) => (
    <Pressable
      key={label}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing[100],
        minHeight: theme.minTouchTarget,
        paddingHorizontal: spacing[100],
        borderRadius: cornerRadius.medium,
        backgroundColor: pressed ? colors.gray[200] : 'transparent',
      })}
    >
      {icon ? <EngagementIcon name="reply" color={colors.neutralSubduedContent} size={16} /> : null}
      <Text variant="metaStrong" style={{ color: colors.neutralContent }}>
        {label}
      </Text>
    </Pressable>
  );
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: spacing[100], paddingLeft: indent }}>
      {control.kind === 'show' ? link(control.label, onShow, true) : null}
      {control.kind === 'more' ? [link(control.label, onMore, true), link('Hide replies', onHide)] : null}
      {control.kind === 'hide' ? link(control.label, onHide) : null}
      {control.kind === 'loading' ? (
        <View style={{ minHeight: theme.minTouchTarget, justifyContent: 'center', paddingHorizontal: spacing[100] }}>
          <ProgressCircle label="Loading replies" size="S" />
        </View>
      ) : null}
      {control.kind === 'error' ? (
        <>
          <Text variant="meta" tone="negative">
            {control.error === null ? 'Couldn’t load the replies.' : `Couldn’t load the replies. ${apiErrorMessage(control.error).title}.`}
          </Text>
          {link('Try again', onMore)}
        </>
      ) : null}
    </View>
  );
}

/** "View earlier comments" above the comments, or earlier comments loading or failing to load. */
export function EarlierCommentsRow({ status, onPress }: { status: 'idle' | 'loading' | 'error'; onPress: () => void }) {
  const theme = useTheme();
  const { colors, spacing, cornerRadius } = theme;
  if (status === 'loading') {
    return (
      <View style={{ minHeight: theme.minTouchTarget, justifyContent: 'center', alignItems: 'flex-start', paddingHorizontal: spacing[100] }}>
        <ProgressCircle label="Loading earlier comments" size="S" />
      </View>
    );
  }
  const label = status === 'error' ? 'Couldn’t load earlier comments. Try again' : 'View earlier comments';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => ({
        alignSelf: 'flex-start',
        minHeight: theme.minTouchTarget,
        justifyContent: 'center',
        paddingHorizontal: spacing[100],
        borderRadius: cornerRadius.medium,
        backgroundColor: pressed ? colors.gray[200] : 'transparent',
      })}
    >
      <Text variant="metaStrong" tone={status === 'error' ? 'negative' : 'default'} style={status === 'error' ? undefined : { color: colors.neutralContent }}>
        {label}
      </Text>
    </Pressable>
  );
}
