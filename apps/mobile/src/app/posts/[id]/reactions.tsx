import { useLocalSearchParams } from 'expo-router';
import { ReactorsScreen } from '@/components/engagement/ReactorsScreen';

/** Who reacted to a post. `counts` comes from the summary that was pressed (see reactionCountsParam). */
export default function PostReactionsScreen() {
  const { id, counts } = useLocalSearchParams<{ id: string; counts?: string }>();
  return <ReactorsScreen target={{ kind: 'post', id }} countsParam={counts} />;
}
