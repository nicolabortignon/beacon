import type { Announcement } from '@beacon/core';
import { StatusLight } from '@beacon/ui-native';

/** Live or Ended, as on the web's report and list. */
export function AnnouncementStatus({ endedAt }: Pick<Announcement, 'endedAt'>) {
  return <StatusLight variant={endedAt === null ? 'positive' : 'neutral'}>{endedAt === null ? 'Live' : 'Ended'}</StatusLight>;
}
