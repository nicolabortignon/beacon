/**
 * Compile-time check that the shared media types (./media.ts) are exactly the server's OpenAPI
 * contract, as generated into @beacon/api: uploads, media variants and link previews. The web and
 * mobile apps compile against the shared types, so `npm run typecheck` fails here when the
 * contract and the apps drift apart. The attachment and link-preview types a post carries are
 * checked with posts, in ./groups.contract.ts. Nothing in this file exists at runtime.
 */

import type { components, paths } from '@beacon/api';
import type * as Media from './media';

type Schemas = components['schemas'];

/** A plain object type, so an interface and the equivalent intersection compare as equal. */
type Flat<T> = { [K in keyof T]: T[K] };

/** True only when `A` and `B` are the same type: no field missing, extra, optional or wider. */
type Same<A, B> =
  (<T>() => T extends Flat<A> ? 1 : 2) extends <T>() => T extends Flat<B> ? 1 : 2 ? true : false;

type Expect<T extends true> = T;

type Json<T> = T extends { content: { 'application/json': infer Body } } ? Body : never;

type CreateUpload = paths['/api/v1/uploads']['post'];
type GetMedia = paths['/api/v1/media/{id}/{variant}']['get'];
type PreviewLink = paths['/api/v1/link-previews']['post'];

export type MediaMatchesTheContract = [
  Expect<Same<Media.Upload, Json<CreateUpload['responses'][201]>>>,
  Expect<Same<Media.MediaVariant, GetMedia['parameters']['path']['variant']>>,
  Expect<Same<Media.LinkPreviewRequest, Schemas['LinkPreviewRequest']>>,
  Expect<Same<Media.LinkPreviewResponse, Schemas['LinkPreviewResponse']>>,
  Expect<Same<Media.LinkPreviewRequest, Json<NonNullable<PreviewLink['requestBody']>>>>,
  Expect<Same<Media.LinkPreviewResponse, Json<PreviewLink['responses'][200]>>>,
];
