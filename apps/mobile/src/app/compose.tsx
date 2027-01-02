// The composer: a new post in a group (from the group, or from Home with a group picker), or an
// edit. The TextInput shows mentions as a styled @Name, never Markdown; the segments behind it are
// serialised to Beacon Markdown on send. A Markdown toolbar and mention and hashtag suggestions sit
// above the keyboard, and "who can see this" is stated before posting. A new post can carry a poll
// (components/engagement/PollBuilder.tsx) or photos and files (components/composer/), never both.

import type { GroupRef, HashtagCount, Post, UserSummary } from '@beacon/core';
import { ActionButton, ActionSheet, Button, InlineAlert, ListItem, MAX_CONTENT_WIDTH, ProgressCircle, Text, Tray, useShowToast, useTheme } from '@beacon/ui-native';
import { Stack, useLocalSearchParams, usePreventRemove, useRouter } from 'expo-router';
import { useHeaderHeight } from 'expo-router/react-navigation';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type ComponentRef } from 'react';
import { AccessibilityInfo, Alert, FlatList, KeyboardAvoidingView, Platform, Pressable, ScrollView, Text as NativeText, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AttachButton } from '@/components/composer/AttachButton';
import { ComposerAttachments } from '@/components/composer/ComposerAttachments';
import { ComposerLinkPreview } from '@/components/composer/ComposerLinkPreview';
import { ErrorNotice } from '@/components/ErrorNotice';
import { AddPollButton, PollBuilder } from '@/components/engagement/PollBuilder';
import { GroupAvatar } from '@/components/GroupAvatar';
import { HeaderButton } from '@/components/HeaderButton';
import { Icon, type IconName } from '@/components/Icon';
import { PersonAvatar } from '@/components/PersonAvatar';
import { listUsers } from '@/lib/accountsApi';
import type { ApiResult } from '@/lib/api';
import { nativeAttachmentDeps } from '@/lib/attachments/native';
import { activeToken, canMention, displayText, mentionLabel, segmentsFromSource, serializeSegments } from '@/lib/composer/segments';
import { composerReducer, initialComposerState } from '@/lib/composer/state';
import {
  changedSinceUnclear,
  composerStatus,
  createRequest,
  earlierTryWarning,
  editRequest,
  mayHaveBeenCreated,
  postedDifferently,
  sendFailure,
  sendPost,
  type Attempt,
  type BodyRejection,
  type Draft,
} from '@/lib/composer/submission';
import { useComposerMedia } from '@/lib/composer/useComposerMedia';
import { useComposerTarget } from '@/lib/composer/useComposerTarget';
import { useUploadWait } from '@/lib/composer/useUploadWait';
import { checkPoll, newPollDraft, pollDraftHasContent, pollDraftReducer, pollToSend, type PollDraft, type SentPoll } from '@/lib/engagement/pollBuilder';
import { textStyleAt, type TextStyle, type ToolbarFormat } from '@/lib/composer/toolbar';
import { appEvents } from '@/lib/events';
import { focusForScreenReader } from '@/lib/feedback';
import { audienceLine, privacyLabel } from '@/lib/groups';
import { createPost, editPost, searchHashtags } from '@/lib/groupsApi';
import { newIdempotencyKey } from '@/lib/idempotency';
import type { ErrorMessage } from '@/lib/messages';
import { useApi, useSession } from '@/lib/session';
import { useNow } from '@/lib/useNow';

/** Suggestions wait for a short pause in typing. */
const SUGGESTION_DELAY_MS = 200;
const MAX_SUGGESTIONS = 4;

type Suggestions =
  | { readonly kind: 'people'; readonly key: string; readonly items: readonly UserSummary[] }
  | { readonly kind: 'tags'; readonly key: string; readonly items: readonly HashtagCount[] };

const TOOLBAR: readonly { format: ToolbarFormat; icon: IconName; label: string }[] = [
  { format: 'bold', icon: 'bold', label: 'Bold' },
  { format: 'italic', icon: 'italic', label: 'Italic' },
  { format: 'list', icon: 'list', label: 'Bulleted list' },
  { format: 'numbered', icon: 'listNumbered', label: 'Numbered list' },
  { format: 'quote', icon: 'quote', label: 'Quote' },
  { format: 'code', icon: 'code', label: 'Code' },
  { format: 'link', icon: 'link', label: 'Link' },
];

/** The Text style menu, as the web editor's picker offers it: smaller headings would be too many. */
const TEXT_STYLES: readonly { style: TextStyle; label: string }[] = [
  { style: 'paragraph', label: 'Paragraph' },
  { style: 'h1', label: 'Heading 1' },
  { style: 'h2', label: 'Heading 2' },
  { style: 'h3', label: 'Heading 3' },
];

const PRIVACY_ICONS: Readonly<Record<GroupRef['privacy'], IconName>> = { open: 'globe', closed: 'lock', secret: 'hidden' };

const announce = (message: string) => AccessibilityInfo.announceForAccessibilityWithOptions(message, { queue: true });

/**
 * Long enough for the composer to close: its confirmation shows after that, on the screen underneath,
 * as on iOS a full-screen modal covers the app's toasts.
 */
const CLOSED_MS = 500;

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
  const showToast = useShowToast();
  const insets = useSafeAreaInsets();
  const headerHeight = useHeaderHeight();
  const input = useRef<ComponentRef<typeof TextInput>>(null);

  const [model, dispatch] = useReducer(composerReducer, initialComposerState);
  const [initialBody, setInitialBody] = useState('');
  // A send that may have created the post without saying so: retrying the same post reuses its key,
  // so the server returns that post instead of posting twice (submission.ts).
  const unclearAttempt = useRef<Attempt | null>(null);
  const [sending, setSending] = useState(false);
  const [done, setDone] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [alert, setAlert] = useState<ErrorMessage | null>(null);
  // The last body the server refused, shown under the text like the composer's own checks.
  const [rejected, setRejected] = useState<BodyRejection | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [choosingStyle, setChoosingStyle] = useState(false);
  // A poll created with the post; new posts only. While there is one, the post takes no attachments
  // and shows no link preview: it joins pollActive below.
  const [poll, setPoll] = useState<PollDraft | null>(null);
  const sentPoll = useRef<SentPoll | null>(null);
  const now = useNow();
  // Send checks the poll against the time then: `now` can be a minute old, and a chosen closing time
  // may have become too soon meanwhile. A failed check shows from then on.
  const [sendTime, setSendTime] = useState(0);
  const pollNow = Math.max(now, sendTime);
  // Editing a poll post: it can't gain attachments.
  const [postHasPoll, setPostHasPoll] = useState(false);

  // The selected lines' style, for the Text style button and its menu.
  const currentStyle = useMemo(() => textStyleAt(displayText(model.segments), model.selection), [model.segments, model.selection]);

  // Serialised and checked only when the text changes, not on every caret move.
  const source = useMemo(() => serializeSegments(model.segments), [model.segments]);
  // Photos, files and the link preview. A poll means neither: the poll builder's state joins pollActive.
  const media = useComposerMedia({ api, source, editing, pollActive: postHasPoll || poll !== null, deps: nativeAttachmentDeps });
  const { loadPost: loadMedia } = media;

  // Where the post goes, and whether the person may post (or edit) there, as the server says.
  const onPostLoaded = useCallback(
    (post: Post) => {
      setInitialBody(post.body);
      dispatch({ type: 'load', segments: segmentsFromSource(post.body) });
      setPostHasPoll(post.poll !== null);
      loadMedia(post);
    },
    [loadMedia],
  );
  const { target, myGroups, start, chooseGroup } = useComposerTarget({ api, postId, groupId: fixedGroupId, onPostLoaded });

  // The composer moved the caret itself: give it to the input once the new text has reached it.
  useEffect(() => {
    if (model.forced === null) return;
    const { start: from, end: to } = model.forced.selection;
    const frame = requestAnimationFrame(() => input.current?.setSelection(from, to));
    return () => cancelAnimationFrame(frame);
  }, [model.forced]);

  const allowed = target.kind === 'ready' && target.allowed;
  const status = useMemo(
    () => composerStatus(source, { editing, initialBody, allowed, rejected, ...media.status }),
    [source, editing, initialBody, allowed, rejected, media.status],
  );
  const { check } = status;
  const pollValid = poll === null || checkPoll(poll, pollNow).valid;
  const dirty = status.dirty || (poll !== null && pollDraftHasContent(poll));
  // An upload that failed holds the post back until it's retried or removed.
  const canSend = status.canSend && pollValid && !media.blocked;
  // The latest send, for the header and for the wait for uploads.
  const sendLatest = useRef<() => void>(() => undefined);
  // Post pressed while attachments upload: the post waits, and goes by itself once they have.
  const uploadWait = useUploadWait({ uploadsLeft: media.waitingFor, uploadFailed: media.blocked, send: () => sendLatest.current(), announce });
  const waitingForUploads = uploadWait.waiting;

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

  const send = () => {
    if (!canSend || sending || target.kind !== 'ready') {
      uploadWait.stop();
      return;
    }
    // Posting waits for uploads: it goes by itself once the last one has finished.
    if (!uploadWait.readyToSend()) return;
    const at = Date.now();
    if (poll !== null) {
      const pollCheck = checkPoll(poll, at);
      if (!pollCheck.valid) {
        setSendTime(at);
        announce(pollCheck.closingProblem ?? pollCheck.hint ?? 'Check the poll before posting.');
        return;
      }
      // While the poll is as it was for an earlier try, the same poll goes again, so a retry is the same post.
      sentPoll.current = pollToSend(poll, sentPoll.current, at);
    }
    const draft: Draft = {
      groupId: target.group.id,
      groupName: target.group.name,
      body: check.body,
      ...media.draft,
      poll: poll === null ? undefined : sentPoll.current?.input,
    };
    // A changed draft after a send that may have been posted gets a new key, so both could end up
    // live: the person decides.
    const earlier = editing ? null : changedSinceUnclear(unclearAttempt.current, draft);
    if (earlier === null) {
      submit(draft);
      return;
    }
    Alert.alert(
      'Send this version?',
      `${earlierTryWarning(earlier)} If it was, both will be posted.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Send', onPress: () => submit(draft) },
      ],
      { cancelable: true },
    );
  };

  const submit = async (draft: Draft) => {
    setSending(true);
    setAlert(null);
    // Leaving while it sends mustn't delete uploads the post may be using.
    media.attachments.keepUploads(true);
    let result: ApiResult<Post>;
    if (editing && postId !== null) {
      const update = editRequest({ body: draft.body, initialBody, attachments: draft.attachments ?? [], attachmentsChanged: media.attachmentsChanged, linkPreview: draft.linkPreview });
      result = await editPost(api, postId, update);
    } else {
      const outcome = await sendPost((groupId, _body, key, sent) => createPost(api, groupId, createRequest(sent), key), draft, unclearAttempt.current, newIdempotencyKey);
      unclearAttempt.current = outcome.unclear;
      result = outcome.result;
    }
    if (!result.ok && !mayHaveBeenCreated(result.error)) media.attachments.keepUploads(false);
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
      const confirmation = editing ? 'Post updated.' : `Posted in ${result.data.group.name}.`;
      setTimeout(() => showToast('positive', confirmation), CLOSED_MS);
      setDone(true);
      return;
    }
    if (result.error.kind === 'aborted') return;
    const failure = sendFailure(result.error, draft.body);
    if (failure.rejected !== null) {
      setRejected(failure.rejected);
      announce(failure.rejected.message);
    }
    setAlert(failure.alert);
  };

  // The header changes only when what it shows does, not on every keystroke; it calls the latest send.
  useEffect(() => {
    sendLatest.current = send;
  });
  const sendHint = editing ? 'Saves your changes' : target.kind === 'ready' ? `Posts in ${target.group.name}` : undefined;
  const screenOptions = useMemo(
    () => ({
      title: editing ? 'Edit post' : 'New post',
      headerLeft: () => <HeaderButton label="Cancel" onPress={() => router.back()} />,
      headerRight: () => (
        <HeaderButton
          label={editing ? 'Save' : 'Post'}
          primary
          disabled={!canSend}
          busy={sending || waitingForUploads}
          onPress={() => sendLatest.current()}
          accessibilityHint={sendHint}
        />
      ),
    }),
    [editing, router, canSend, sending, waitingForUploads, sendHint],
  );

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
        if (result.ok) setSuggestions({ kind: 'people', key: tokenKey, items: result.data.items.filter(canMention).slice(0, MAX_SUGGESTIONS) });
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
      <Stack.Screen options={screenOptions} />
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
                <Text variant="ui" style={{ flex: 1, color: colors.neutralContent }}>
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
          placeholder={editing ? 'Edit your post' : poll !== null ? 'Ask a question' : 'What would you like to share?'}
          placeholderTextColor={colors.detailText}
          selectionColor={colors.accentContent}
          keyboardAppearance={theme.colorScheme}
          accessibilityLabel={editing ? 'Post' : poll !== null ? 'Poll question' : 'New post'}
          accessibilityHint="Type @ to mention someone and # for a hashtag. Formatting buttons are above the keyboard."
          onChangeText={(text) => dispatch({ type: 'text', text })}
          onSelectionChange={(event) => dispatch({ type: 'selection', selection: event.nativeEvent.selection })}
          textAlignVertical="top"
          style={[bodyStyle, { flex: 1, minHeight: poll !== null ? 72 : 120, color: colors.bodyText, paddingVertical: spacing[200], writingDirection: 'auto' }]}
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
        {poll !== null ? (
          // Shrinks and scrolls when the keyboard leaves little room.
          <ScrollView style={{ flexGrow: 0, flexShrink: 1 }} keyboardShouldPersistTaps="handled">
            <PollBuilder
              draft={poll}
              now={pollNow}
              onChange={(action) => setPoll((current) => (current === null ? null : pollDraftReducer(current, action)))}
              onRemove={() => setPoll(null)}
            />
          </ScrollView>
        ) : null}
        <ComposerAttachments attachments={media.attachments} disabled={sending} onEmptied={() => focusForScreenReader(input.current)} />
        <ComposerLinkPreview linkPreview={media.linkPreview} />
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
        // Not a grouping element for screen readers: the count is announced, and each row says what it does.
        <View style={[column, { borderTopWidth: theme.borderWidth[100], borderTopColor: colors.gray[200], backgroundColor: colors.backgroundLayer1 }]}>
          {shownSuggestions.kind === 'people'
            ? shownSuggestions.items.map((person) => (
                <ListItem
                  key={person.id}
                  title={person.displayName}
                  strong
                  leading={<PersonAvatar person={person} size={32} />}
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
        style={{ borderTopWidth: theme.borderWidth[100], borderTopColor: colors.gray[200], backgroundColor: colors.backgroundLayer1, paddingBottom: insets.bottom > 0 ? 0 : spacing[50] }}
      >
        <ScrollView horizontal keyboardShouldPersistTaps="always" contentContainerStyle={[column, { paddingHorizontal: spacing[200], gap: spacing[50] }]}>
          <AttachButton attachments={media.attachments} canAttach={media.canAttach} disabled={(target.kind === 'ready' && !target.allowed) || sending} />
          <ActionButton
            label="Text style"
            accessibilityValue={{ text: TEXT_STYLES.find(({ style }) => style === currentStyle)?.label ?? 'Mixed' }}
            accessibilityHint="Opens a list of text styles"
            disabled={target.kind === 'ready' && !target.allowed}
            onPress={() => setChoosingStyle(true)}
          >
            <Icon name="heading" color={colors.neutralContent} size={22} />
          </ActionButton>
          {TOOLBAR.map(({ format, icon, label }) => (
            <ActionButton key={format} label={label} disabled={target.kind === 'ready' && !target.allowed} onPress={() => dispatch({ type: 'format', format })}>
              <Icon name={icon} color={colors.neutralContent} size={22} />
            </ActionButton>
          ))}
          {!editing && poll === null ? (
            <AddPollButton onPress={() => setPoll(newPollDraft())} disabledReason={media.canAddPoll ? null : 'A post with photos or files can’t have a poll.'} />
          ) : null}
        </ScrollView>
      </View>
      <ActionSheet
        visible={choosingStyle}
        title="Text style"
        actions={TEXT_STYLES.map(({ style, label }) => ({
          key: style,
          label,
          isSelected: style === currentStyle,
          onPress: () => dispatch({ type: 'format', format: style }),
        }))}
        onClose={() => setChoosingStyle(false)}
        // Back to writing, with the keyboard, where the caret was.
        onDismiss={() => input.current?.focus()}
        bottomInset={insets.bottom}
      />
      <Tray visible={choosing} onClose={() => setChoosing(false)} bottomInset={insets.bottom} accessibilityLabel="Choose a group" scrollable={false}>
        {/* Up to 500 groups: a list that renders only what's on screen. */}
        <FlatList
          data={myGroups ?? []}
          keyExtractor={(group) => group.id}
          renderItem={({ item: group }) => (
            <ListItem
              title={group.name}
              strong
              meta={[group.posting === 'admins' ? `${privacyLabel(group.privacy)} · admins and moderators post` : privacyLabel(group.privacy)]}
              leading={<GroupAvatar name={group.name} size={36} />}
              onPress={() => {
                setChoosing(false);
                chooseGroup(group.id);
              }}
            />
          )}
          ListHeaderComponent={
            <View style={{ paddingHorizontal: spacing[400], paddingVertical: spacing[200], gap: spacing[75] }}>
              <Text variant="titleSm" accessibilityRole="header">
                Post in
              </Text>
              <Text variant="meta">Your groups. Some only let admins and moderators post.</Text>
            </View>
          }
          ListEmptyComponent={
            myGroups !== null ? (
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
            ) : undefined
          }
          keyboardShouldPersistTaps="handled"
          style={{ flexGrow: 0, flexShrink: 1 }}
        />
      </Tray>
    </KeyboardAvoidingView>
  );
}
