// A post card's footer: the reaction summary (opening "Who reacted"), "N comments" (opening the
// post) and "Seen by N" (the list, for those the server allows), then the React and Comment buttons.
// The reaction summary and the "Seen by" link carry the faces of the last few people on the list
// they open (Canopus slice 5), decorative, so their labels don't change; "Seen by" as text has none.
// A tap on React toggles Like; a long press opens the reaction picker with a haptic tap, and screen
// reader users reach the picker through the button's actions. Changes reach every screen showing the
// post through the app's event bus.

import type { Post } from '@beacon/core';
import { AvatarGroup, Text, useTheme } from '@beacon/ui-native';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, Text as NativeText, View } from 'react-native';
import { EngagementIcon } from '@/components/engagement/EngagementIcon';
import { usePostScreen } from '@/components/engagement/PostScreenContext';
import { ReactionPicker } from '@/components/engagement/ReactionPicker';
import { ReactionSummaryButton } from '@/components/engagement/ReactionSummaryButton';
import { usePhotoSource } from '@/components/PersonAvatar';
import { FACE_SIZE, faceAvatars, postFooter } from '@/lib/engagement/footer';
import { REACTION_LABELS, reactionButton, reactionCountsParam } from '@/lib/engagement/reactions';
import { useReaction } from '@/lib/engagement/useReaction';
import { appEvents } from '@/lib/events';
import { announce, hapticTap } from '@/lib/feedback';
import { useApi } from '@/lib/session';
import { useShowFailure } from '@/lib/toast';

const count = (value: number, one: string, many: string) => (value === 1 ? `1 ${one}` : `${value.toLocaleString('en-GB')} ${many}`);

export function PostEngagement({ post }: { post: Post }) {
  const api = useApi();
  const router = useRouter();
  const theme = useTheme();
  const { colors, spacing, cornerRadius } = theme;
  const screen = usePostScreen(post.id);
  const [picking, setPicking] = useState(false);
  // The picker's tray is mounted the first time it's wanted, not in every card of a feed.
  const [pickerMounted, setPickerMounted] = useState(false);
  const showFailure = useShowFailure();
  const photoSource = usePhotoSource();

  const reaction = useReaction({
    api,
    target: { kind: 'post', id: post.id },
    summary: post.reactions,
    // Only the reactions: other screens keep the rest of their copy of the post, which may be fresher.
    // A post's answers bring its faces (`recent`); a summary without them keeps the ones it had.
    onConfirmed: (reactions) =>
      appEvents.emit({ type: 'post-patched', postId: post.id, patch: { reactions: { ...post.reactions, ...reactions } } }),
    onFailed: (error) => showFailure('Your reaction wasn’t saved', error),
  });
  const summary = reaction.shown;
  const button = reactionButton(summary);
  const parts = postFooter(post, summary, { onPostScreen: screen !== null });
  const subject = `Post by ${post.author.displayName}`;

  const openPicker = (byTouch: boolean) => {
    if (byTouch) hapticTap('open');
    setPickerMounted(true);
    setPicking(true);
  };
  const tap = () => {
    reaction.tap();
    announce(summary.viewerReaction === null ? 'Reacted with Like.' : 'Reaction removed.');
  };
  const choose = (next: typeof summary.viewerReaction) => {
    reaction.choose(next);
    announce(next === null ? 'Reaction removed.' : `Reacted with ${REACTION_LABELS[next]}.`);
  };
  const comment = () => {
    if (screen !== null) screen.focusCommentBar();
    else router.push({ pathname: '/posts/[id]', params: { id: post.id, comment: '1' } });
  };

  const commentCount = count(post.commentCount, 'comment', 'comments');
  const seen = `Seen by ${post.seenCount.toLocaleString('en-GB')}`;
  const linkStyle = ({ pressed }: { pressed: boolean }) => ({
    minHeight: theme.minTouchTarget,
    justifyContent: 'center' as const,
    paddingHorizontal: spacing[100],
    marginHorizontal: -spacing[100],
    borderRadius: cornerRadius.medium,
    backgroundColor: pressed ? colors.gray[200] : 'transparent',
  });
  const actionStyle = ({ pressed }: { pressed: boolean }) => ({
    flex: 1,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    gap: spacing[100],
    minHeight: theme.minTouchTarget,
    borderRadius: cornerRadius.medium,
    backgroundColor: pressed ? colors.gray[200] : 'transparent',
  });

  return (
    <View>
      {parts.summary ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: spacing[300] }}>
          {summary.total > 0 ? (
            <ReactionSummaryButton
              summary={summary}
              people={parts.reactionFaces}
              onPress={() => router.push({ pathname: '/posts/[id]/reactions', params: { id: post.id, counts: reactionCountsParam(summary) } })}
            />
          ) : null}
          <View style={{ flexDirection: 'row', alignItems: 'center', columnGap: spacing[300], marginLeft: 'auto' }}>
            {parts.comments === 'text' ? <Text variant="meta">{commentCount}</Text> : null}
            {parts.comments === 'link' ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={commentCount}
                accessibilityHint="Opens the post and its comments"
                onPress={() => router.push({ pathname: '/posts/[id]', params: { id: post.id } })}
                style={linkStyle}
              >
                <Text variant="meta">{commentCount}</Text>
              </Pressable>
            ) : null}
            {parts.seenBy === 'text' ? <Text variant="meta">{seen}</Text> : null}
            {parts.seenBy === 'link' ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={seen}
                accessibilityHint="Shows who has seen the post"
                onPress={() => router.push({ pathname: '/posts/[id]/seen-by', params: { id: post.id } })}
                style={(state) => [linkStyle(state), { flexDirection: 'row', alignItems: 'center', gap: spacing[75] }]}
              >
                {parts.seenFaces.length > 0 ? (
                  <AvatarGroup people={faceAvatars(parts.seenFaces, photoSource)} size={FACE_SIZE} background="layer1" decorative />
                ) : null}
                <Text variant="meta">{seen}</Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      ) : null}
      {parts.react || parts.comment ? (
        <View
          style={{
            flexDirection: 'row',
            gap: spacing[100],
            borderTopWidth: StyleSheet.hairlineWidth,
            borderTopColor: colors.gray[300],
            paddingTop: spacing[75],
            marginTop: parts.summary ? 0 : spacing[100],
          }}
        >
          {parts.react ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={button.label}
              accessibilityHint={button.hint}
              accessibilityState={{ selected: button.selected }}
              accessibilityActions={[{ name: 'longpress', label: 'Choose a reaction' }]}
              onAccessibilityAction={(event) => {
                if (event.nativeEvent.actionName === 'longpress') openPicker(false);
              }}
              onPress={tap}
              onLongPress={() => openPicker(true)}
              style={actionStyle}
            >
              {button.selected ? (
                <NativeText style={{ fontSize: 18, lineHeight: 22 }}>{button.emoji}</NativeText>
              ) : (
                <EngagementIcon name="like" color={colors.neutralContent} />
              )}
              <NativeText style={[theme.textStyle('ui', button.selected ? 700 : 500), { color: colors.neutralContent }]}>{button.label}</NativeText>
            </Pressable>
          ) : null}
          {parts.comment ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Comment"
              accessibilityHint={screen !== null ? 'Moves to the comment bar' : 'Opens the post to comment'}
              onPress={comment}
              style={actionStyle}
            >
              <EngagementIcon name="comment" color={colors.neutralContent} />
              <NativeText style={[theme.textStyle('ui', 500), { color: colors.neutralContent }]}>Comment</NativeText>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {parts.react && pickerMounted ? <ReactionPicker visible={picking} current={summary.viewerReaction} onChoose={choose} onClose={() => setPicking(false)} subject={subject} /> : null}
    </View>
  );
}
