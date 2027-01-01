/**
 * Compile-time check that the shared sample-data types (./sampleData.ts) are exactly the server's
 * OpenAPI contract, as generated into @beacon/api. The web and mobile apps compile against the
 * shared types, so `npm run typecheck` fails here when the contract and the apps drift apart.
 * Nothing in this file exists at runtime.
 */

import type { components } from '@beacon/api';
import type * as SampleData from './sampleData';

type Schemas = components['schemas'];

/** A plain object type, so an interface and the equivalent intersection compare as equal. */
type Flat<T> = { [K in keyof T]: T[K] };

/** True only when `A` and `B` are the same type: no field missing, extra, optional or wider. */
type Same<A, B> =
  (<T>() => T extends Flat<A> ? 1 : 2) extends <T>() => T extends Flat<B> ? 1 : 2 ? true : false;

type Expect<T extends true> = T;

export type SampleDataMatchesTheContract = [
  Expect<Same<SampleData.SampleDataSize, Schemas['SampleDataSize']>>,
  Expect<Same<SampleData.SampleDataState, Schemas['SampleDataState']>>,
  Expect<Same<SampleData.SampleDataStep, Schemas['SampleDataStep']>>,
  Expect<Same<SampleData.SampleDataCounts, Schemas['SampleDataCounts']>>,
  Expect<Same<SampleData.SampleDataStatus, Schemas['SampleDataStatus']>>,
  Expect<Same<SampleData.AddSampleDataRequest, Schemas['AddSampleDataRequest']>>,
];
