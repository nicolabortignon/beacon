// Spectrum gap: S2 has no rich-text renderer, so a chat message's body (the ChatThread block's
// `renderBody` slot) is drawn by the app's Beacon Markdown renderer, as posts and comments draw theirs.
// Never HTML. Links open the system browser, mentions a profile, hashtags their feed.

import { parseBeaconMarkdown } from '@beacon/core';
import { useRouter } from 'expo-router';
import { memo, useCallback, useMemo } from 'react';
import { Alert, Linking } from 'react-native';
import { BeaconMarkdown } from '@/components/BeaconMarkdown';

/** Parsed once per body: rows already shown aren't parsed again when a message arrives. */
export const ChatBody = memo(function ChatBody({ body }: { body: string }) {
  const router = useRouter();
  const blocks = useMemo(() => parseBeaconMarkdown(body), [body]);
  const openLink = useCallback((href: string) => {
    Linking.openURL(href).catch(() => Alert.alert('Couldn’t open the link', href, undefined, { cancelable: true }));
  }, []);
  const openPerson = useCallback((userId: string) => router.push({ pathname: '/people/[id]', params: { id: userId } }), [router]);
  const openHashtag = useCallback((tag: string) => router.push({ pathname: '/hashtags/[tag]', params: { tag } }), [router]);
  return <BeaconMarkdown blocks={blocks} onPressLink={openLink} onPressMention={openPerson} onPressHashtag={openHashtag} />;
});
