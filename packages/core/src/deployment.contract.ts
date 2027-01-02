/**
 * Compile-time check that the deployment types (./deployment.ts) are exactly the server's
 * OpenAPI contract, as generated into @beacon/api. Nothing in this file exists at runtime.
 */

import type { components } from '@beacon/api';
import type * as Deployment from './deployment';

type Schemas = components['schemas'];

/** A plain object type, so an interface and the equivalent intersection compare as equal. */
type Flat<T> = { [K in keyof T]: T[K] };

/** True only when `A` and `B` are the same type: no field missing, extra, optional or wider. */
type Same<A, B> =
  (<T>() => T extends Flat<A> ? 1 : 2) extends <T>() => T extends Flat<B> ? 1 : 2 ? true : false;

type Expect<T extends true> = T;

export type DeploymentMatchesTheContract = [
  Expect<Same<Deployment.DeploymentRange, Schemas['DeploymentRange']>>,
  Expect<Same<Deployment.DeploymentScope, Schemas['DeploymentScope']>>,
  Expect<Same<Deployment.DeploymentRelease, Schemas['DeploymentRelease']>>,
  Expect<Same<Deployment.DeploymentServer, Schemas['DeploymentServer']>>,
  Expect<Same<Deployment.DeploymentDisk, Schemas['DeploymentDisk']>>,
  Expect<Same<Deployment.DeploymentActivity, Schemas['DeploymentActivity']>>,
  Expect<Same<Deployment.DeploymentPoint, Schemas['DeploymentPoint']>>,
  Expect<Same<Deployment.DeploymentSeries, Schemas['DeploymentSeries']>>,
  Expect<Same<Deployment.DeploymentStats, Schemas['DeploymentStats']>>,
];
