// A poll on a post. Before voting: the options as radio buttons, or checkboxes when several answers
// are allowed, and "Vote". After voting (or once it's closed, or for people who can't vote): a bar
// per option with its share and votes, the person's choices marked, "12 votes · closes in 2 days",
// and Change vote, Withdraw vote and Close poll as the poll's flags allow. An option's votes open its
// voters. Changes reach every screen showing the post through the app's event bus.

import type { Poll, Post } from '@beacon/core';
import { Button, InlineAlert, Text, useTheme } from '@beacon/ui-native';
import { useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Alert, Pressable, View } from 'react-native';
import { Icon } from '@/components/Icon';
import { endsSession, isProblem, type ApiResult } from '@/lib/api';
import { closePoll, votePoll, withdrawVote } from '@/lib/engagementApi';
import {
  canChangeVote,
  initialPollMode,
  isPollClosed,
  optionResultLabel,
  pollFailure,
  pollMeta,
  pollPercentages,
  selectionChanged,
  toggleOption,
  type PollMode,
} from '@/lib/engagement/polls';
import { appEvents } from '@/lib/events';
import { getPost } from '@/lib/groupsApi';
import type { ErrorMessage } from '@/lib/messages';
import { useApi } from '@/lib/session';
import { useNow } from '@/lib/useNow';

const announce = (message: string) => AccessibilityInfo.announceForAccessibilityWithOptions(message, { queue: true });

type Busy = 'vote' | 'withdraw' | 'close' | null;

export function PollView({ post, poll }: { post: Post; poll: Poll }) {
  const api = useApi();
  const router = useRouter();
  const theme = useTheme();
  const { colors, spacing, cornerRadius } = theme;
  // Often enough for "closes in 5 minutes" and for a poll that closes while it's on screen.
  const now = useNow(30_000);
  const [mode, setMode] = useState<PollMode>(() => initialPollMode(poll, now));
  const [selection, setSelection] = useState<readonly string[]>(poll.viewerVotes);
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<ErrorMessage | null>(null);
  const latest = useRef(post);
  useEffect(() => {
    latest.current = post;
  });

  const closed = isPollClosed(poll, now);
  const canVote = canChangeVote(poll, now);
  const voted = poll.viewerVotes.length > 0;
  // A poll that closed, or a vote the person can't change any more, shows the results.
  const shown: PollMode = canVote ? mode : 'results';

  const run = async (kind: Exclude<Busy, null>, call: () => Promise<ApiResult<Poll>>, done: (next: Poll) => void) => {
    setBusy(kind);
    setError(null);
    const result = await call();
    setBusy(null);
    if (result.ok) {
      appEvents.emit({ type: 'post-updated', post: { ...latest.current, poll: result.data } });
      done(result.data);
      return;
    }
    if (result.error.kind === 'aborted' || endsSession(result.error)) return;
    const message = pollFailure(result.error);
    setError(message);
    announce(`${message.title}. ${message.detail}`);
    // It closed meanwhile: show the poll as it is now.
    if (isProblem(result.error, 'poll_closed')) {
      const fresh = await getPost(api, post.id);
      if (fresh.ok) appEvents.emit({ type: 'post-updated', post: fresh.data });
    }
  };

  const vote = () =>
    run('vote', () => votePoll(api, post.id, selection), () => {
      setMode('results');
      announce(voted ? 'Vote changed.' : 'Vote saved.');
    });
  const withdraw = () =>
    run('withdraw', () => withdrawVote(api, post.id), () => {
      setSelection([]);
      setMode('vote');
      announce('Vote withdrawn.');
    });
  const close = () =>
    Alert.alert(
      'Close this poll?',
      'Nobody will be able to vote or change their vote once it’s closed.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Close poll', style: 'destructive', onPress: () => void run('close', () => closePoll(api, post.id), () => announce('Poll closed.')) },
      ],
      // Back closes it on Android, as Cancel does.
      { cancelable: true },
    );

  const meta = pollMeta(poll, now);
  const buttons = { flexDirection: 'row', flexWrap: 'wrap', gap: spacing[200] } as const;

  return (
    <View style={{ gap: spacing[200], padding: spacing[300], borderRadius: cornerRadius.large, borderCurve: 'continuous', backgroundColor: colors.backgroundLayer2 }}>
      {shown === 'vote' ? (
        <>
          <View
            accessibilityRole={poll.multipleChoice ? undefined : 'radiogroup'}
            accessibilityLabel={poll.multipleChoice ? undefined : 'Poll options'}
            style={{ gap: spacing[100] }}
          >
            {poll.options.map((option) => {
              const checked = selection.includes(option.id);
              return (
                <Pressable
                  key={option.id}
                  accessibilityRole={poll.multipleChoice ? 'checkbox' : 'radio'}
                  accessibilityLabel={option.text}
                  accessibilityState={{ checked, disabled: busy !== null }}
                  disabled={busy !== null}
                  onPress={() => setSelection((current) => toggleOption(poll, current, option.id))}
                  style={({ pressed }) => ({
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: spacing[300],
                    minHeight: theme.minTouchTarget,
                    paddingVertical: spacing[100],
                    paddingHorizontal: spacing[200],
                    borderRadius: cornerRadius.medium,
                    backgroundColor: pressed ? colors.gray[200] : colors.backgroundLayer1,
                  })}
                >
                  {poll.multipleChoice ? <Checkbox checked={checked} /> : <Radio checked={checked} />}
                  <Text variant="ui" style={{ flex: 1, color: colors.neutralContent }}>
                    {option.text}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <Text variant="meta">{`${poll.multipleChoice ? 'Choose one or more' : 'Choose one'} · ${meta}`}</Text>
          <View style={buttons}>
            <Button variant="primary" disabled={!selectionChanged(poll, selection) || (busy !== null && busy !== 'vote')} isPending={busy === 'vote'} onPress={vote}>
              {voted ? 'Save vote' : 'Vote'}
            </Button>
            {voted ? (
              <Button
                variant="secondary"
                disabled={busy !== null}
                onPress={() => {
                  setSelection(poll.viewerVotes);
                  setMode('results');
                }}
              >
                Cancel
              </Button>
            ) : (
              <Button variant="secondary" fillStyle="outline" disabled={busy !== null} onPress={() => setMode('results')} accessibilityHint="Shows the results without voting">
                See results
              </Button>
            )}
          </View>
        </>
      ) : (
        <>
          <Results poll={poll} onPressOption={(optionId, text) => router.push({ pathname: '/posts/[id]/voters', params: { id: post.id, optionId, option: text } })} />
          <Text variant="meta">{closed ? `Final results · ${meta}` : meta}</Text>
          {canVote || (poll.viewer.canClose && !closed) ? (
            <View style={buttons}>
              {canVote && voted ? (
                <>
                  <Button
                    variant="secondary"
                    disabled={busy !== null}
                    onPress={() => {
                      setSelection(poll.viewerVotes);
                      setMode('vote');
                    }}
                  >
                    Change vote
                  </Button>
                  <Button variant="secondary" fillStyle="outline" disabled={busy !== null && busy !== 'withdraw'} isPending={busy === 'withdraw'} onPress={withdraw}>
                    Withdraw vote
                  </Button>
                </>
              ) : null}
              {canVote && !voted ? (
                <Button variant="primary" disabled={busy !== null} onPress={() => setMode('vote')}>
                  Vote
                </Button>
              ) : null}
              {poll.viewer.canClose && !closed ? (
                <Button variant="secondary" fillStyle="outline" disabled={busy !== null && busy !== 'close'} isPending={busy === 'close'} onPress={close} accessibilityHint="Asks you to confirm first">
                  Close poll
                </Button>
              ) : null}
            </View>
          ) : null}
        </>
      )}
      {error !== null ? (
        <InlineAlert variant="negative" title={error.title} announce={false}>
          {error.detail}
        </InlineAlert>
      ) : null}
    </View>
  );
}

/** A bar per option with its share and votes; the person's choices are marked. */
function Results({ poll, onPressOption }: { poll: Poll; onPressOption: (optionId: string, text: string) => void }) {
  const theme = useTheme();
  const { colors, spacing, cornerRadius } = theme;
  const percents = pollPercentages(poll);
  return (
    <View style={{ gap: spacing[100] }}>
      {poll.options.map((option, index) => {
        const percent = percents[index] ?? 0;
        const mine = poll.viewerVotes.includes(option.id);
        const votes = option.voteCount === 1 ? '1 vote' : `${option.voteCount.toLocaleString('en-GB')} votes`;
        return (
          <Pressable
            key={option.id}
            accessibilityRole="button"
            accessibilityLabel={optionResultLabel(poll, option, percent)}
            accessibilityHint={option.voteCount > 0 ? 'Shows who voted for it' : undefined}
            accessibilityState={{ disabled: option.voteCount === 0 }}
            disabled={option.voteCount === 0}
            onPress={() => onPressOption(option.id, option.text)}
            style={({ pressed }) => ({
              gap: spacing[75],
              minHeight: theme.minTouchTarget,
              justifyContent: 'center',
              paddingVertical: spacing[100],
              paddingHorizontal: spacing[200],
              borderRadius: cornerRadius.medium,
              backgroundColor: pressed ? colors.gray[200] : colors.backgroundLayer1,
            })}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[100] }}>
              {mine ? <Icon name="checkmark" color={colors.neutralContent} size={16} /> : null}
              <Text variant="ui" style={[{ flex: 1, color: colors.neutralContent }, mine ? theme.textStyle('ui', 700) : null]}>
                {option.text}
              </Text>
              <Text variant="meta">{votes}</Text>
              <Text variant="metaStrong" style={{ minWidth: 36, textAlign: 'right', color: colors.neutralContent }}>
                {`${percent}%`}
              </Text>
            </View>
            <View style={{ height: 6, borderRadius: 3, backgroundColor: colors.gray[200], overflow: 'hidden' }}>
              <View style={{ width: `${percent}%`, height: 6, borderRadius: 3, backgroundColor: mine ? colors.neutralContent : colors.gray[500] }} />
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Spectrum 2's radio: selected, the ring fills in around a small dot. */
function Radio({ checked }: { checked: boolean }) {
  const theme = useTheme();
  const size = theme.controlSize.medium;
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        borderWidth: checked ? (size - theme.radioSelectionIndicator) / 2 : theme.borderWidth[200],
        borderColor: checked ? theme.colors.neutralContent : theme.colors.borderStrong,
      }}
    />
  );
}

/** Spectrum 2's checkbox: selected, a filled square with a tick. */
function Checkbox({ checked }: { checked: boolean }) {
  const theme = useTheme();
  const size = theme.controlSize.medium;
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: theme.cornerRadius.small,
        borderWidth: theme.borderWidth[200],
        borderColor: checked ? theme.colors.neutralContent : theme.colors.borderStrong,
        backgroundColor: checked ? theme.colors.neutralContent : 'transparent',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {checked ? <Icon name="checkmark" color={theme.colors.backgroundBase} size={size - 4} /> : null}
    </View>
  );
}
