// The composer: a new post in a group (from the group, or from Home with a group picker), or an
// edit. The TextInput shows mentions as a styled @Name, never Markdown; the segments behind it are
// serialised to Beacon Markdown on send. A Markdown toolbar and mention and hashtag suggestions sit
// above the keyboard, and "who can see this" is stated before posting.

import type { GroupRef, GroupSummary, HashtagCount, Post, UserSummary } from '@beacon/core';
import { ActionButton, Avatar, Button, InlineAlert, ListItem, ProgressCircle, Text, Tray, useTheme } from '@beacon/ui-native';
import { Stack, useLocalSearchParams, usePreventRemove, useRouter } from 'expo-router';
import { useHeaderHeight } from 'expo-router/react-navigation';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type ComponentRef } from 'react';
import { AccessibilityInfo, Alert, KeyboardAvoidingView, Platform, Pressable, ScrollView, Text as NativeText, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ErrorNotice } from '@/components/ErrorNotice';
import { GroupAvatar } from '@/components/GroupAvatar';
import { HeaderButton } from '@/components/HeaderButton';
import { Icon, type IconName } from '@/components/Icon';
import { listUsers } from '@/lib/accountsApi';
import type { ApiError, ApiResult } from '@/lib/api';
import { activeToken, mentionLabel, segmentsFromSource, serializeSegments } from '@/lib/composer/segments';
import { composerReducer, initialComposerState } from '@/lib/composer/state';
import { composerStatus, postedDifferently, sendPost, type Attempt } from '@/lib/composer/submission';
import type { ToolbarFormat } from '@/lib/composer/toolbar';
import { appEvents } from '@/lib/events';
import { formFailure } from '@/lib/forms';
import { audienceLine, privacyLabel } from '@/lib/groups';
import { createPost, editPost, getGroup, getPost, listMyGroups, searchHashtags } from '@/lib/groupsApi';
import { newIdempotencyKey } from '@/lib/idempotency';
import type { ErrorMessage } from '@/lib/messages';
import { useApi, useSession } from '@/lib/session';

/** Readable column width on tablets, as in the other screens. */
const MAX_CONTENT_WIDTH = 520;
/** Suggestions wait for a short pause in typing. */
const SUGGESTION_DELAY_MS = 200;
const MAX_SUGGESTIONS = 4;

/** Where the post goes, and whether the person may post (or edit) there, as the server says. */
type Target =
  | { readonly kind: 'loading' }
  | { readonly kind: 'choose' }
  | { readonly kind: 'ready'; readonly group: GroupRef; readonly allowed: boolean; readonly notAllowed: string | null }
  | { readonly kind: 'error'; readonly error: ApiError };

type Suggestions =
  | { readonly kind: 'people'; readonly key: string; readonly items: readonly UserSummary[] }
  | { readonly kind: 'tags'; readonly key: string; readonly items: readonly HashtagCount[] };

const TOOLBAR: readonly { format: ToolbarFormat; icon: IconName; label: string }[] = [
  { format: 'bold', icon: 'bold', label: 'Bold' },
  { format: 'italic', icon: 'italic', label: 'Italic' },
  { format: 'list', icon: 'list', label: 'Bulleted list' },
  { format: 'quote', icon: 'quote', label: 'Quote' },
  { format: 'code', icon: 'code', label: 'Code' },
  { format: 'link', icon: 'link', label: 'Link' },
];

const PRIVACY_ICONS: Readonly<Record<GroupRef['privacy'], IconName>> = { open: 'globe', closed: 'lock', secret: 'hidden' };

const announce = (message: string) => AccessibilityInfo.announceForAccessibilityWithOptions(message, { queue: true });

export default function ComposeScreen() {
  const params = useLocalSearchParams<{ groupId?: string; postId?: string }>();
  const postId = typeof params.postId === 'string' && params.postId !== '' ? params.postId : null;
  const fixedGroupId = typeof params.groupId === 'string' && params.groupId !== '' ? params.groupId : null;
  const editing = postId !== null;
  const api = useApi();
  const router = useRouter();
  const { signedIn } = useSession();
  const theme = useTheme();
  const { colors, spacing } = theme;
  const insets = useSafeAreaInsets();
  const headerHeight = useHeaderHeight();
  const input = useRef<ComponentRef<typeof TextInput>>(null);

  const [model, dispatch] = useReducer(composerReducer, initialComposerState);
  const [target, setTarget] = useState<Target>({ kind: 'loading' });
  const [initialBody, setInitialBody] = useState('');
  // A send that may have created the post without saying so: retrying the same post reuses its key,
  // so the server returns that post instead of posting twice (submission.ts).
  const unclearAttempt = useRef<Attempt | null>(null);
  const [sending, setSending] = useState(false);
  const [done, setDone] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [alert, setAlert] = useState<ErrorMessage | null>(null);
  const [myGroups, setMyGroups] = useState<readonly GroupSummary[] | null>(null);
  const [choosing, setChoosing] = useState(false);

  const loadGroup = useCallback(
    async (groupId: string) => {
      setTarget({ kind: 'loading' });
      const result = await getGroup(api, groupId);
      if (!result.ok) {
        if (result.error.kind !== 'aborted') setTarget({ kind: 'error', error: result.error });
        return;
      }
      const group = result.data;
      const notAllowed = group.viewer.canPost
        ? null
        : group.archivedAt !== null
          ? 'This group is archived, so nobody can post in it.'
          : group.posting === 'admins'
            ? 'Only admins and moderators can post in this group.'
            : 'You can’t post in this group.';
      setTarget({ kind: 'ready', group: { id: group.id, name: group.name, privacy: group.privacy }, allowed: group.viewer.canPost, notAllowed });
    },
    [api],
  );

  const loadPost = useCallback(
    async (id: string) => {
      setTarget({ kind: 'loading' });
      const result = await getPost(api, id);
      if (!result.ok) {
        if (result.error.kind !== 'aborted') setTarget({ kind: 'error', error: result.error });
        return;
      }
      const post = result.data;
      setInitialBody(post.body);
      dispatch({ type: 'load', segments: segmentsFromSource(post.body) });
      setTarget({ kind: 'ready', group: post.group, allowed: post.viewer.canEdit, notAllowed: post.viewer.canEdit ? null : 'You can’t edit this post.' });
    },
    [api],
  );

  const loadMyGroups = useCallback(async () => {
    const result = await listMyGroups(api);
    // Archived groups take no posts.
    if (result.ok) setMyGroups(result.data.items.filter((group) => group.archivedAt === null));
    else if (result.error.kind !== 'aborted') setTarget({ kind: 'error', error: result.error });
  }, [api]);

  const start = useCallback(() => {
    if (postId !== null) loadPost(postId);
    else if (fixedGroupId !== null) loadGroup(fixedGroupId);
    else {
      setTarget({ kind: 'choose' });
      loadMyGroups();
    }
  }, [postId, fixedGroupId, loadPost, loadGroup, loadMyGroups]);

  useEffect(() => {
    start();
  }, [start]);

  // The composer moved the caret itself: give it to the input once the new text has reached it.
  useEffect(() => {
    if (model.forced === null) return;
    const { start: from, end: to } = model.forced.selection;
    const frame = requestAnimationFrame(() => input.current?.setSelection(from, to));
    return () => cancelAnimationFrame(frame);
  }, [model.forced]);

  // Serialised and checked only when the text changes, not on every caret move.
  const source = useMemo(() => serializeSegments(model.segments), [model.segments]);
  const ready = target.kind === 'ready';
  const allowed = target.kind === 'ready' && target.allowed;
  const { check, dirty, canSend } = useMemo(() => composerStatus(source, { editing, initialBody, allowed }), [source, editing, initialBody, allowed]);

  // Also while sending: the send may still fail, and the draft would be gone. Never holds the
  // screen once the session has ended: signing out must always leave it.
  usePreventRemove(dirty && !done && !leaving && signedIn, ({ repeat }) => {
    const discard = {
      text: sending ? 'Leave' : 'Discard',
      style: 'destructive' as const,
      onPress: () => {
        setLeaving(true);
        repeat();
      },
    };
    Alert.alert(
      sending ? 'Leave while sending?' : editing ? 'Discard your changes?' : 'Discard this post?',
      sending
        ? 'It’s still being sent. If sending fails, what you’ve written will be lost.'
        : editing
          ? 'Your changes to the post haven’t been saved.'
          : 'What you’ve written will be lost.',
      [{ text: sending ? 'Stay' : 'Keep writing', style: 'cancel' }, discard],
      // Back closes it on Android and keeps writing.
      { cancelable: true },
    );
  });

  // Close once sent, after the render that lifts the unsaved-changes guard.
  useEffect(() => {
    if (done) router.back();
  }, [done, router]);

  const send = async () => {
    if (!canSend || sending || target.kind !== 'ready') return;
    setSending(true);
    setAlert(null);
    const draft = { groupId: target.group.id, body: check.body };
    let result: ApiResult<Post>;
    if (editing && postId !== null) result = await editPost(api, postId, check.body);
    else {
      const outcome = await sendPost((groupId, body, key) => createPost(api, groupId, body, key), draft, unclearAttempt.current, newIdempotencyKey);
      unclearAttempt.current = outcome.unclear;
      result = outcome.result;
    }
    setSending(false);
    if (result.ok && !editing && postedDifferently(draft, result.data)) {
      // An earlier try was posted after all, and it isn't what's in the composer now: say so, and
      // keep the draft. Sending again posts it as a new post.
      appEvents.emit({ type: 'post-created', post: result.data });
      setAlert({
        title: 'An earlier version was posted',
        detail: `An earlier try reached ‘${result.data.group.name}’ after all, and it differs from what you’re sending now. Check it in the group before you send again.`,
      });
      return;
    }
    if (result.ok) {
      appEvents.emit(editing ? { type: 'post-updated', post: result.data } : { type: 'post-created', post: result.data });
      announce(editing ? 'Post saved.' : 'Posted.');
      setDone(true);
      return;
    }
    if (result.error.kind === 'aborted') return;
    const failure = formFailure(result.error, ['body'] as const);
    setAlert(failure.fieldErrors.body !== undefined ? { title: 'This post can’t be sent yet', detail: failure.fieldErrors.body } : failure.alert);
  };

  // Suggestions for the @ or # word at the caret.
  const token = activeToken(model.segments, model.selection);
  const tokenKind = token?.kind ?? null;
  const tokenQuery = token?.query ?? '';
  const tokenKey = token === null ? null : `${token.kind}:${token.start}:${token.query}`;
  const [suggestions, setSuggestions] = useState<Suggestions | null>(null);
  useEffect(() => {
    if (tokenKey === null || tokenKind === null || (tokenKind === 'mention' && tokenQuery === '')) {
      setSuggestions(null);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      if (tokenKind === 'mention') {
        const result = await listUsers(api, { q: tokenQuery, limit: MAX_SUGGESTIONS }, controller.signal);
        if (result.ok) setSuggestions({ kind: 'people', key: tokenKey, items: result.data.items.slice(0, MAX_SUGGESTIONS) });
      } else {
        const result = await searchHashtags(api, tokenQuery, controller.signal);
        if (result.ok) setSuggestions({ kind: 'tags', key: tokenKey, items: result.data.items.slice(0, MAX_SUGGESTIONS) });
      }
    }, SUGGESTION_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [api, tokenKey, tokenKind, tokenQuery]);
  const shownSuggestions = suggestions !== null && suggestions.key === tokenKey && suggestions.items.length > 0 ? suggestions : null;
  const suggestionCount = shownSuggestions?.items.length ?? 0;
  useEffect(() => {
    if (suggestionCount > 0) announce(suggestionCount === 1 ? '1 suggestion above the keyboard.' : `${suggestionCount} suggestions above the keyboard.`);
  }, [suggestionCount]);

  const mentionStyle = { color: colors.accentContent, fontFamily: theme.textStyle('bodySm', 500).fontFamily, fontWeight: theme.textStyle('bodySm', 500).fontWeight };
  const bodyStyle = theme.textStyle('bodySm');
  const column = { width: '100%', maxWidth: MAX_CONTENT_WIDTH, alignSelf: 'center' } as const;

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.backgroundBase }} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={Platform.OS === 'ios' ? headerHeight : 0}>
      <Stack.Screen
        options={{
          title: editing ? 'Edit post' : 'New post',
          headerLeft: () => <HeaderButton label="Cancel" onPress={() => router.back()} />,
          headerRight: () => (
            <HeaderButton
              label={editing ? 'Save' : 'Post'}
              primary
              disabled={!canSend}
              busy={sending}
              onPress={send}
              accessibilityHint={editing ? 'Saves your changes' : ready ? `Posts in ${target.group.name}` : undefined}
            />
          ),
        }}
      />
      <View style={[column, { flex: 1, paddingHorizontal: spacing[400], paddingTop: spacing[200], gap: spacing[200] }]}>
        {target.kind === 'loading' ? (
          <View style={{ alignItems: 'center', paddingVertical: spacing[400] }}>
            <ProgressCircle label={editing ? 'Loading the post' : 'Loading the group'} />
          </View>
        ) : target.kind === 'error' ? (
          <ErrorNotice error={target.error} onRetry={start} />
        ) : (
          <View style={{ gap: spacing[100] }}>
            {!editing && fixedGroupId === null ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={target.kind === 'ready' ? `Posting in ${target.group.name}` : 'Choose a group'}
                accessibilityHint="Opens a list of your groups"
                disabled={myGroups === null}
                onPress={() => setChoosing(true)}
                style={({ pressed }) => ({
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: spacing[200],
                  minHeight: theme.minTouchTarget,
                  paddingHorizontal: spacing[300],
                  borderRadius: theme.cornerRadius.large,
                  backgroundColor: pressed ? colors.gray[200] : colors.backgroundLayer1,
                })}
              >
                <Icon name="groups" color={colors.neutralContent} size={20} />
                <Text variant="ui" style={{ flex: 1, color: colors.neutralContent }} numberOfLines={1}>
                  {target.kind === 'ready' ? `Post in ${target.group.name}` : 'Choose a group'}
                </Text>
                {myGroups === null ? (
                  <ProgressCircle label="Loading your groups" />
                ) : target.kind === 'ready' ? (
                  <Text variant="metaStrong">Change</Text>
                ) : (
                  <Icon name="plus" color={colors.neutralContent} size={20} />
                )}
              </Pressable>
            ) : null}
            {target.kind === 'ready' ? (
              <View accessible style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[100] }}>
                <Icon name={PRIVACY_ICONS[target.group.privacy]} color={colors.neutralSubduedContent} size={16} />
                <Text variant="meta" style={{ flex: 1 }}>
                  {audienceLine(target.group)}
                </Text>
              </View>
            ) : null}
            {target.kind === 'ready' && target.notAllowed !== null ? (
              <InlineAlert variant="notice" title={target.notAllowed} />
            ) : null}
          </View>
        )}
        <TextInput
          ref={input}
          multiline
          autoFocus={editing || fixedGroupId !== null}
          editable={target.kind !== 'ready' || target.allowed}
          placeholder={editing ? 'Edit your post' : 'What would you like to share?'}
          placeholderTextColor={colors.detailText}
          selectionColor={colors.accentContent}
          keyboardAppearance={theme.colorScheme}
          accessibilityLabel={editing ? 'Post' : 'New post'}
          accessibilityHint="Type @ to mention someone and # for a hashtag. Formatting buttons are above the keyboard."
          onChangeText={(text) => dispatch({ type: 'text', text })}
          onSelectionChange={(event) => dispatch({ type: 'selection', selection: event.nativeEvent.selection })}
          textAlignVertical="top"
          style={[bodyStyle, { flex: 1, minHeight: 120, color: colors.bodyText, paddingVertical: spacing[200], writingDirection: 'auto' }]}
        >
          {model.segments.map((segment, index) =>
            segment.kind === 'text' ? (
              <NativeText key={index}>{segment.text}</NativeText>
            ) : (
              <NativeText key={index} style={mentionStyle}>
                {mentionLabel(segment.name)}
              </NativeText>
            ),
          )}
        </TextInput>
        {check.problem !== null || check.counter !== null ? (
          <Text variant="meta" tone={check.problem !== null ? 'negative' : 'default'} accessibilityLiveRegion="polite">
            {check.problem ?? check.counter}
          </Text>
        ) : null}
        {alert !== null ? (
          <InlineAlert variant="negative" title={alert.title}>
            {alert.detail}
          </InlineAlert>
        ) : null}
      </View>
      {shownSuggestions !== null ? (
        <View accessibilityLabel="Suggestions" style={[column, { borderTopWidth: 1, borderTopColor: colors.gray[200], backgroundColor: colors.backgroundLayer1 }]}>
          {shownSuggestions.kind === 'people'
            ? shownSuggestions.items.map((person) => (
                <ListItem
                  key={person.id}
                  title={person.displayName}
                  strong
                  leading={<Avatar name={person.displayName} size={32} />}
                  accessibilityLabel={`Mention ${person.displayName}`}
                  onPress={() => token !== null && dispatch({ type: 'mention', token, person })}
                />
              ))
            : shownSuggestions.items.map((tag) => (
                <ListItem
                  key={tag.tag}
                  title={`#${tag.tag}`}
                  meta={[tag.postCount === 1 ? '1 post' : `${tag.postCount.toLocaleString('en-GB')} posts`]}
                  accessibilityLabel={`Use hashtag ${tag.tag}, ${tag.postCount === 1 ? '1 post' : `${tag.postCount} posts`}`}
                  onPress={() => token !== null && dispatch({ type: 'hashtag', token, tag: tag.tag })}
                />
              ))}
        </View>
      ) : null}
      <View
        accessibilityRole="toolbar"
        accessibilityLabel="Formatting"
        style={{ borderTopWidth: 1, borderTopColor: colors.gray[200], backgroundColor: colors.backgroundLayer1, paddingBottom: insets.bottom > 0 ? 0 : spacing[50] }}
      >
        <ScrollView horizontal keyboardShouldPersistTaps="always" contentContainerStyle={[column, { paddingHorizontal: spacing[200], gap: spacing[50] }]}>
          {TOOLBAR.map(({ format, icon, label }) => (
            <ActionButton key={format} label={label} disabled={target.kind === 'ready' && !target.allowed} onPress={() => dispatch({ type: 'format', format })}>
              <Icon name={icon} color={colors.neutralContent} size={22} />
            </ActionButton>
          ))}
        </ScrollView>
      </View>
      <Tray visible={choosing} onClose={() => setChoosing(false)} bottomInset={insets.bottom} accessibilityLabel="Choose a group">
        <View style={{ paddingHorizontal: spacing[400], paddingVertical: spacing[200], gap: spacing[75] }}>
          <Text variant="titleSm" accessibilityRole="header">
            Post in
          </Text>
          <Text variant="meta">Your groups. Some only let admins and moderators post.</Text>
        </View>
        {(myGroups ?? []).map((group) => (
          <ListItem
            key={group.id}
            title={group.name}
            strong
            meta={[group.posting === 'admins' ? `${privacyLabel(group.privacy)} · admins and moderators post` : privacyLabel(group.privacy)]}
            leading={<GroupAvatar name={group.name} size={36} />}
            onPress={() => {
              setChoosing(false);
              loadGroup(group.id);
            }}
          />
        ))}
        {myGroups !== null && myGroups.length === 0 ? (
          <View style={{ padding: spacing[400], gap: spacing[200] }}>
            <Text tone="subdued">You’re not in any groups you can post in yet.</Text>
            <Button
              variant="secondary"
              onPress={() => {
                setChoosing(false);
                router.navigate('/groups');
              }}
            >
              Find groups
            </Button>
          </View>
        ) : null}
      </Tray>
    </KeyboardAvoidingView>
  );
}
