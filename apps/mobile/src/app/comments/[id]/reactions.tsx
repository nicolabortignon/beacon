import { useLocalSearchParams } from 'expo-router';
import { ReactorsScreen } from '@/components/engagement/ReactorsScreen';

/** Who reacted to a comment. `counts` comes from the summary that was pressed (see reactionCountsParam). */
export default function CommentReactionsScreen() {
  const { id, counts } = useLocalSearchParams<{ id: string; counts?: string }>();
  return <ReactorsScreen target={{ kind: 'comment', id }} countsParam={counts} />;
}
