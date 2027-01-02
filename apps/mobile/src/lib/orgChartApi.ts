// Typed calls for the org chart (Markab), compiled against the server's OpenAPI contract as
// generated into @beacon/api (./contract.ts). Every answer is parsed before screens see it: a
// malformed answer becomes an `invalid-response` error instead of a crash while rendering.

import type { OrgChartPage, OrgChartPerson } from '@beacon/core';
import { parsePersonPhoto } from './accountsApi';
import { isRecord, type ApiClient, type ApiResult } from './api';
import { contractPath, type QueryParams, type ResponseJson } from './contract';
import { nullableText, parseEvery, parseList, wholeNumber } from './parsing';

/** People asked for at a time, at the top and under a person (the server allows up to 200). */
export const ORG_CHART_PAGE_SIZE = 100;

type LevelQuery = QueryParams<'/org-chart', 'get'>;

export interface OrgChartLevelQuery {
  /** Null for the first page. */
  readonly cursor?: LevelQuery['cursor'] | null;
  readonly limit?: LevelQuery['limit'];
}

/** `GET /org-chart`: the top of the chart (people without an active manager), managers first. */
export function getOrgChartTop(
  api: ApiClient,
  query: OrgChartLevelQuery,
  signal?: AbortSignal,
): Promise<ApiResult<ResponseJson<'/org-chart', 'get'>>> {
  return api.request('GET', contractPath('/org-chart'), {
    query: { cursor: query.cursor, limit: query.limit ?? ORG_CHART_PAGE_SIZE },
    signal,
    parse: parseOrgChartPage,
  });
}

/** `GET /org-chart/{id}/reports`: a person's active direct reports, by name. */
export function getOrgChartReports(
  api: ApiClient,
  id: string,
  query: OrgChartLevelQuery,
  signal?: AbortSignal,
): Promise<ApiResult<ResponseJson<'/org-chart/{id}/reports', 'get'>>> {
  return api.request('GET', contractPath('/org-chart/{id}/reports', { id }), {
    query: { cursor: query.cursor, limit: query.limit ?? ORG_CHART_PAGE_SIZE },
    signal,
    parse: parseOrgChartPage,
  });
}

/** `GET /org-chart/{id}/chain`: the person's managers from the top down, and the person last. */
export function getOrgChartChain(
  api: ApiClient,
  id: string,
  signal?: AbortSignal,
): Promise<ApiResult<ResponseJson<'/org-chart/{id}/chain', 'get'>>> {
  return api.request('GET', contractPath('/org-chart/{id}/chain', { id }), {
    signal,
    parse: (data) => {
      // All or nothing, and never empty: a chain with someone missing would show the wrong line.
      const people = isRecord(data) ? parseEvery(data.people, parseOrgChartPerson) : undefined;
      return people === undefined || people.length === 0 ? undefined : { people };
    },
  });
}

/** A person in the chart; job fields a server leaves out read as null. */
export function parseOrgChartPerson(data: unknown): OrgChartPerson | undefined {
  if (!isRecord(data) || typeof data.id !== 'string' || typeof data.displayName !== 'string') return undefined;
  const jobTitle = nullableText(data.jobTitle);
  const department = nullableText(data.department);
  const reportCount = wholeNumber(data.reportCount);
  if (jobTitle === undefined || department === undefined || reportCount === undefined) return undefined;
  return { id: data.id, displayName: data.displayName, jobTitle, department, photo: parsePersonPhoto(data.photo), reportCount };
}

/** A level's page: malformed people are dropped, so one bad record doesn't hide the rest. */
function parseOrgChartPage(data: unknown): OrgChartPage | undefined {
  if (!isRecord(data)) return undefined;
  const items = parseList(data.items, parseOrgChartPerson);
  const nextCursor = nullableText(data.nextCursor);
  return items === undefined || nextCursor === undefined ? undefined : { items, nextCursor };
}
