import { Button, InlineAlert } from '@beacon/ui-native';
import type { StyleProp, ViewStyle } from 'react-native';
import type { ApiError } from '@/lib/api';
import { apiErrorMessage } from '@/lib/messages';

/** A failed load, explained, with "Try again". */
export function ErrorNotice({ error, onRetry, style }: { error: ApiError; onRetry: () => void; style?: StyleProp<ViewStyle> }) {
  const message = apiErrorMessage(error);
  return (
    <InlineAlert
      variant="notice"
      title={message.title}
      style={style}
      action={
        <Button variant="secondary" onPress={onRetry}>
          Try again
        </Button>
      }
    >
      {message.detail}
    </InlineAlert>
  );
}
