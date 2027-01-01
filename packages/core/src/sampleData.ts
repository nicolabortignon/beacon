/**
 * Beacon sample data (v0.0.4): an owner adds a made-up organisation to try Beacon out, and
 * removes it again exactly. Request and response shapes shared by the web and mobile apps.
 *
 * Mirrors the contract in docs/plans/2027-01-01-sample-data.md. sampleData.contract.ts checks
 * that these are exactly the types generated from the server's OpenAPI contract (@beacon/api).
 * The endpoints answer 404 unless the server runs with `BEACON_SAMPLE_DATA=on`, and 403 to
 * anyone but owners.
 */

/** How many sample people to add. */
export type SampleDataSize = 50 | 300 | 3000;

/** The sizes on offer, smallest first. */
export const SAMPLE_DATA_SIZES: readonly SampleDataSize[] = [50, 300, 3000];

export type SampleDataState = 'none' | 'adding' | 'ready' | 'removing' | 'failed';

/** What adding sample data is doing. */
export type SampleDataStep = 'people' | 'groups' | 'posts' | 'engagement' | 'views' | 'finishing';

/** How much sample data there is, by kind. */
export interface SampleDataCounts {
  people: number;
  groups: number;
  posts: number;
  polls: number;
  /** Comments and replies. */
  comments: number;
  /** Reactions to posts and comments. */
  reactions: number;
  votes: number;
  views: number;
  /** Chat conversations, one-to-one and group. */
  conversations: number;
  /** Chat messages. */
  messages: number;
}

/** `GET`, `POST` and `DELETE /admin/sample-data` */
export interface SampleDataStatus {
  state: SampleDataState;
  /** The size asked for: while adding, once ready, and when adding failed. */
  people: SampleDataSize | null;
  /** 0 to 100 while adding or removing. */
  progress: number | null;
  /** While adding. */
  step: SampleDataStep | null;
  /** Once ready: what was added. */
  counts: SampleDataCounts | null;
  /** When the last run failed: what happened, for people. */
  message: string | null;
  startedAt: string | null;
  /** Ready and failed. */
  finishedAt: string | null;
  /** Nothing is running and there's no sample data. */
  canAdd: boolean;
  /** Nothing is running, and there's sample data or a failed run. */
  canRemove: boolean;
}

/** `POST /admin/sample-data` */
export interface AddSampleDataRequest {
  people: SampleDataSize;
}
