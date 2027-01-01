// The server's OpenAPI contract, as generated into @beacon/api, for the app's own API client: paths
// that must exist in the contract, and request and response bodies typed from it. A call written
// with these stops compiling when the contract changes under it. Types only, apart from the path
// helper, so nothing here adds to the bundle.

import type { paths } from '@beacon/api';

/** Every path the contract defines under `/api/v1`, as the client writes it: without the prefix. */
export type ContractPath = { [P in keyof paths]: P extends `/api/v1${infer Rest}` ? Rest : never }[keyof paths];

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

type Operation<P extends ContractPath, M extends Method> = NonNullable<paths[`/api/v1${P}`][M]>;

/** The JSON body of a response in the contract: `ResponseJson<'/users', 'get'>` (status 200 unless given). */
export type ResponseJson<P extends ContractPath, M extends Method, S extends number = 200> =
  Operation<P, M> extends { responses: { [K in S]: { content: { 'application/json': infer Body } } } } ? Body : never;

/** The JSON body a request in the contract sends. */
export type RequestJson<P extends ContractPath, M extends Method> =
  Operation<P, M> extends { requestBody?: { content: { 'application/json': infer Body } } } ? Body : never;

/** The query parameters a request in the contract takes. */
export type QueryParams<P extends ContractPath, M extends Method> =
  Operation<P, M> extends { parameters: { query?: infer Query } } ? NonNullable<Query> : never;

/** The names in a path's `{…}` placeholders. */
type ParamNames<P extends string> = P extends `${string}{${infer Name}}${infer Rest}` ? Name | ParamNames<Rest> : never;

export type PathParams<P extends ContractPath> = { readonly [Name in ParamNames<P>]: string };

/**
 * A path from the contract, with its parameters filled in and percent-encoded:
 * `contractPath('/users/{id}', { id })`. A path the contract doesn't have, or a missing
 * parameter, doesn't compile.
 */
export function contractPath<P extends ContractPath>(path: P, ...params: [ParamNames<P>] extends [never] ? [] : [PathParams<P>]): string {
  const values: Readonly<Record<string, string>> = params[0] ?? {};
  return path.replace(/\{([^}]+)\}/g, (_, name: string) => encodeURIComponent(values[name] ?? ''));
}
