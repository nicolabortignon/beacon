import createClient, {type Client} from 'openapi-fetch';
import type {paths} from './generated/schema';

export type {components, paths} from './generated/schema';

/** Body of `GET /api/health`: liveness plus the identity of the running build. */
export type Health = paths['/api/health']['get']['responses'][200]['content']['application/json'];

export type ApiClient = Client<paths>;

/** A response from the Beacon API with an error status (4xx or 5xx). */
export class ApiError extends Error {
  override readonly name = 'ApiError';
  readonly status: number;
  /** The parsed error body, if the server sent one. */
  readonly body: unknown;

  constructor(status: number, body?: unknown) {
    super(`The Beacon API answered HTTP ${status}`);
    this.status = status;
    this.body = body;
  }
}

export interface ApiClientOptions {
  /**
   * Origin of the Beacon server, e.g. `https://beacon.example.com`. API paths already start with
   * `/api`. Use an absolute URL: requests are built with `new Request()`, which can't resolve
   * relative URLs outside a browser.
   */
  baseUrl: string;
  /** Fetch implementation. Defaults to the global `fetch`, looked up on every request. */
  fetch?: (request: Request) => Promise<Response>;
}

/** Creates a client whose paths, parameters and bodies are typed from Beacon's OpenAPI document. */
export function createApiClient({baseUrl, fetch}: ApiClientOptions): ApiClient {
  return createClient<paths>({
    baseUrl,
    fetch: fetch ?? (request => globalThis.fetch(request))
  });
}
