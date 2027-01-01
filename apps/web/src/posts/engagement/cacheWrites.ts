import type {Query, QueryClient, QueryFilters, QueryState} from '@tanstack/react-query';

type FetchMeta = QueryState['fetchMeta'];

// Each query client's writes, one after another, so they land in the order they were asked for.
const queues = new WeakMap<QueryClient, Promise<void>>();

/** A fetch to start again once cancelled: a further page, or a first load (nothing to revert to). */
function isToRestart(query: Query): boolean {
  return query.state.data === undefined || query.state.fetchMeta?.fetchMore !== undefined;
}

/**
 * Writes to the query cache where a fetch already on its way would overwrite the write when it
 * lands, e.g. the comments' regular refresh landing just after a comment is shown. Fetches of
 * `filters` are cancelled first: each puts back the data it started from straight away, and the
 * write waits for their promises to settle, so nothing of theirs comes after it. Then `write`
 * runs. A cancelled first load or further page, whether fetching or waiting for the network,
 * starts again after it, from the data as written, so a feed that was loading more carries on; a
 * cancelled refetch doesn't, since the write is newer, unless `redoRefetches` says to: for writes
 * that don't know everything the refetch would have brought (a realtime event's count, while the
 * refetch may carry a new comment), which then ask again once written. Writes land in the order
 * they were asked for.
 */
export function writeOverFetches(
  queryClient: QueryClient,
  filters: readonly QueryFilters[],
  write: () => void,
  {redoRefetches = false}: {redoRefetches?: boolean} = {}
): Promise<void> {
  const run = async () => {
    const restarts = new Map<Query, FetchMeta>();
    const redos = new Set<Query>();
    for (const filter of filters) {
      for (const query of queryClient.getQueryCache().findAll(filter)) {
        // Fetching, or paused until the browser is back online.
        if (query.state.fetchStatus === 'idle') continue;
        if (isToRestart(query)) restarts.set(query, query.state.fetchMeta);
        else if (redoRefetches) redos.add(query);
      }
    }
    await Promise.all(filters.map(filter => queryClient.cancelQueries(filter)));
    write();
    for (const [query, meta] of restarts) {
      query.fetch(undefined, meta ? {meta} : undefined).catch(() => {});
    }
    for (const query of redos) {
      void queryClient.invalidateQueries({queryKey: query.queryKey, exact: true});
    }
  };
  const done = (queues.get(queryClient) ?? Promise.resolve()).then(run);
  queues.set(
    queryClient,
    done.catch(() => {})
  );
  return done;
}
