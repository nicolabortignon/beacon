import {createApiClient} from '@beacon/api';

/** Client for the Beacon server, which serves this app and its API from the same origin. */
export const api = createApiClient({baseUrl: window.location.origin});
