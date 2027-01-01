import {queryOptions} from '@tanstack/react-query';
import {api, contractData} from '../lib/api';

/** People a level of the org chart loads at a time. */
export const ORG_CHART_PAGE_SIZE = 100;

/** Beacon's org chart API (Markab), typed from the server's OpenAPI contract (@beacon/api). */
export const orgChartApi = {
  /** `GET /org-chart`: the top of the chart. */
  top: (cursor: string | null, signal?: AbortSignal) =>
    contractData(
      api.GET('/api/v1/org-chart', {
        params: {query: {cursor: cursor ?? undefined, limit: ORG_CHART_PAGE_SIZE}},
        signal
      })
    ),
  /** `GET /org-chart/{id}/reports`: a person's direct reports. */
  reports: (id: string, cursor: string | null, signal?: AbortSignal) =>
    contractData(
      api.GET('/api/v1/org-chart/{id}/reports', {
        params: {path: {id}, query: {cursor: cursor ?? undefined, limit: ORG_CHART_PAGE_SIZE}},
        signal
      })
    ),
  /** `GET /org-chart/{id}/chain`: from the top down to a person. */
  chain: (id: string, signal?: AbortSignal) =>
    contractData(api.GET('/api/v1/org-chart/{id}/chain', {params: {path: {id}}, signal}))
};

/** One page of a level: the top (`managerId` null) or a manager's reports. */
export function orgChartLevelQuery(managerId: string | null, cursor: string | null) {
  return queryOptions({
    queryKey: ['org-chart', 'level', managerId, cursor],
    queryFn: ({signal}) =>
      managerId === null
        ? orgChartApi.top(cursor, signal)
        : orgChartApi.reports(managerId, cursor, signal)
  });
}

/** Where a person sits: their chain from the top. */
export function orgChartChainQuery(id: string) {
  return queryOptions({
    queryKey: ['org-chart', 'chain', id],
    queryFn: ({signal}) => orgChartApi.chain(id, signal)
  });
}
