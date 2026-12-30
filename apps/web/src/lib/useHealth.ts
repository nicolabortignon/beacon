import {ApiError, type Health} from '@beacon/api';
import {useQuery} from '@tanstack/react-query';
import {api} from './api';

export const healthQueryKey = ['health'] as const;

/** Identity of the running server (`GET /api/health`): name, version, commit and start time. */
export function useHealth() {
  return useQuery({
    queryKey: healthQueryKey,
    queryFn: async ({signal}): Promise<Health> => {
      const {data, error, response} = await api.GET('/api/health', {signal});
      if (!data) throw new ApiError(response.status, error);
      return data;
    },
    // The version only changes with a deploy, so there's no need to ask often.
    staleTime: 5 * 60 * 1000
  });
}
