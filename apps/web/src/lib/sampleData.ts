import type {AddSampleDataRequest, SampleDataStatus} from '@beacon/core';
import {queryOptions} from '@tanstack/react-query';
import {api, contractData} from './api';

/** How often the status is asked for while sample data is being added or removed. */
export const SAMPLE_DATA_POLL_MS = 1000;

/**
 * Beacon's sample data API, for owners: a made-up organisation added and removed in the
 * background. Every call answers with the status; a 404 from any of them means sample data is
 * turned off on this server.
 */
export const sampleDataApi = {
  status: (signal?: AbortSignal): Promise<SampleDataStatus> =>
    contractData(api.GET('/api/v1/admin/sample-data', {signal})),
  /** Starts adding sample data; the answer's state is `adding`. */
  add: (body: AddSampleDataRequest): Promise<SampleDataStatus> =>
    contractData(api.POST('/api/v1/admin/sample-data', {body})),
  /** Starts removing sample data (or clears a failed run); the answer's state is `removing`. */
  remove: (): Promise<SampleDataStatus> =>
    contractData(api.DELETE('/api/v1/admin/sample-data'))
};

/** Whether sample data is being added or removed, so its status keeps changing. */
export function isSampleDataRunning(status: SampleDataStatus | undefined): boolean {
  return status?.state === 'adding' || status?.state === 'removing';
}

/** The sample data status, asked for every second while it's being added or removed. */
export const sampleDataQuery = queryOptions({
  queryKey: ['admin', 'sample-data'],
  queryFn: ({signal}) => sampleDataApi.status(signal),
  refetchInterval: query => (isSampleDataRunning(query.state.data) ? SAMPLE_DATA_POLL_MS : false)
});
