import type { Announcement } from '@beacon/core';
import { Badge } from '@beacon/ui-native';

/** Live or Ended, as on the web's report and list. */
export function AnnouncementStatus({ endedAt }: Pick<Announcement, 'endedAt'>) {
  return <Badge variant={endedAt === null ? 'positive' : 'neutral'}>{endedAt === null ? 'Live' : 'Ended'}</Badge>;
}
