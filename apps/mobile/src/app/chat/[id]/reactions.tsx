import { useLocalSearchParams } from 'expo-router';
import { ReactorsScreen } from '@/components/engagement/ReactorsScreen';

/**
 * Who reacted to a chat message (Bellatrix), from a long press on one of its reaction chips. `counts`
 * comes from the chips that were pressed (see reactionCountsParam).
 */
export default function MessageReactionsScreen() {
  const { id, message, counts } = useLocalSearchParams<{ id: string; message: string; counts?: string }>();
  return <ReactorsScreen target={{ kind: 'message', conversationId: id, id: message }} countsParam={counts} />;
}
