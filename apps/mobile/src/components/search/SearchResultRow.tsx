import type { SearchResult } from '@beacon/core';
import { Text, useTheme } from '@beacon/ui-native';
import { useRouter } from 'expo-router';
import { Pressable, View } from 'react-native';
import { GroupAvatar } from '@/components/GroupAvatar';
import { PersonAvatar } from '@/components/PersonAvatar';
import { groupMeta } from '@/lib/groups';
import { jobLine } from '@/lib/profile';
import { resultAccessibilityLabel, resultHint, resultRoute, resultTitle, writtenMeta } from '@/lib/search';
import { HighlightedText } from './HighlightedText';

/**
 * One search result: a person, group, post or comment, with its matches highlighted. One
 * accessible element that reads everything it shows and opens where the result leads.
 */
export function SearchResultRow({ result, now }: { result: SearchResult; now: number }) {
  const router = useRouter();
  const theme = useTheme();
  const { colors, spacing } = theme;

  let leading;
  let title;
  let meta: string | null;
  let snippet = null;
  switch (result.type) {
    case 'person':
      leading = <PersonAvatar person={result.person} size={44} />;
      title = <HighlightedText text={result.name} variant="titleSm" />;
      meta = jobLine(result.person);
      break;
    case 'group':
      leading = <GroupAvatar name={result.group.name} />;
      title = <HighlightedText text={result.name} variant="titleSm" />;
      meta = groupMeta(result.group, now);
      snippet = result.description;
      break;
    case 'post':
      leading = <PersonAvatar person={result.post.author} size={44} />;
      title = <Text variant="titleSm">{resultTitle(result)}</Text>;
      meta = writtenMeta(result.post.group.name, result.post.createdAt, result.post.editedAt, now);
      snippet = result.snippet;
      break;
    case 'comment':
      leading = <PersonAvatar person={result.comment.author} size={44} />;
      title = <Text variant="titleSm">{resultTitle(result)}</Text>;
      meta = writtenMeta(result.comment.group.name, result.comment.createdAt, result.comment.editedAt, now);
      snippet = result.snippet;
      break;
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={resultAccessibilityLabel(result, now)}
      accessibilityHint={resultHint(result)}
      onPress={() => router.push(resultRoute(result))}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: spacing[300],
        minHeight: theme.minTouchTarget,
        paddingVertical: spacing[200],
        paddingHorizontal: spacing[300],
        borderRadius: theme.cornerRadius.large,
        borderCurve: 'continuous',
        backgroundColor: pressed ? colors.gray[200] : 'transparent',
      })}
    >
      {leading}
      <View style={{ flex: 1, gap: spacing[50] }}>
        {title}
        {meta !== null && meta !== '' ? <Text variant="meta">{meta}</Text> : null}
        {snippet !== null ? <HighlightedText text={snippet} numberOfLines={4} /> : null}
      </View>
    </Pressable>
  );
}
