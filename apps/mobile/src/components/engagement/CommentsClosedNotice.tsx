// In place of the comment bar when the person can't comment: "Only members of {group} can comment",
// with a link to the group. The server decides (`viewer.canComment`); the one other reason it says
// no is an archived group, so the group is looked up to say which, with neutral words until then.

import type { Post } from '@beacon/core';
import { Button, MAX_CONTENT_WIDTH, Text, useTheme } from '@beacon/ui-native';
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { commentsClosedMessage } from '@/lib/engagement/commentDraft';
import { getGroup } from '@/lib/groupsApi';
import { useApi } from '@/lib/session';

export function CommentsClosedNotice({ post }: { post: Post }) {
  const api = useApi();
  const router = useRouter();
  const { colors, spacing } = useTheme();
  const insets = useSafeAreaInsets();
  // Unknown until the group has loaded.
  const [archived, setArchived] = useState<boolean | null>(null);
  const groupId = post.group.id;
  useEffect(() => {
    const controller = new AbortController();
    getGroup(api, groupId, controller.signal).then((result) => {
      if (result.ok) setArchived(result.data.archivedAt !== null);
    });
    return () => controller.abort();
  }, [api, groupId]);

  return (
    <View
      style={{
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: colors.gray[300],
        backgroundColor: colors.backgroundLayer1,
        paddingTop: spacing[200],
        paddingBottom: insets.bottom + spacing[200],
        paddingHorizontal: spacing[400],
      }}
    >
      <View style={{ width: '100%', maxWidth: MAX_CONTENT_WIDTH, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: spacing[300] }}>
        <Text tone="subdued" style={{ flex: 1 }}>
          {commentsClosedMessage(post.group.name, archived)}
        </Text>
        <Button variant="secondary" onPress={() => router.push({ pathname: '/groups/[id]', params: { id: groupId } })} accessibilityHint={`Opens ${post.group.name}`}>
          View group
        </Button>
      </View>
    </View>
  );
}
