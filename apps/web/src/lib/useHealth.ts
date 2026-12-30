import type {Health} from '@beacon/api';
import {useQuery} from '@tanstack/react-query';
import {api} from './api';

export const healthQueryKey = ['health'] as const;

/** Identity of the running server (`GET /api/health`): name, version, commit and start time. */
export function useHealth() {
  return useQuery({
    queryKey: healthQueryKey,
    queryFn: async ({signal}): Promise<Health> => {
      const {data, response} = await api.GET('/api/health', {signal});
      if (!data) throw new Error(`GET /api/health answered HTTP ${response.status}`);
      return data;
    },
    // The version only changes with a deploy, so there's no need to ask often.
    staleTime: 5 * 60 * 1000
  });
}
