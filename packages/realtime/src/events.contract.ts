/**
 * Compile-time check that the realtime message types (./events.ts) are exactly the server's
 * OpenAPI schemas, as generated into @beacon/api. `npm run typecheck` fails here when the server's
 * events and this client drift apart: a type added, removed or renamed, or a field missing, extra,
 * optional or wider. Nothing in this file exists at runtime.
 */

import type { components } from '@beacon/api';
import type * as Events from './events';

type Schemas = components['schemas'];

/** A plain object type, so an interface and the equivalent intersection compare as equal. */
type Flat<T> = { [K in keyof T]: T[K] };

/** True only when `A` and `B` are the same type. */
type Same<A, B> =
  (<T>() => T extends Flat<A> ? 1 : 2) extends <T>() => T extends Flat<B> ? 1 : 2 ? true : false;

type Expect<T extends true> = T;

type ServerEvent = Schemas['RealtimeEvent'];
type ServerData<K> = Extract<ServerEvent, { type: K }>['data'];

/** For each message type: whether the server's data and this client's are the same. */
type EachDataMatches = {
  [K in Events.RealtimeMessageType]: Same<ServerData<K>, Events.RealtimeMessageMap[K]>;
};

export type RealtimeMatchesTheContract = [
  // The same message types, no more and no fewer.
  Expect<Same<ServerEvent['type'], Events.RealtimeMessageType>>,
  // Each type's data, field for field (`false` in the union names a mismatch).
  Expect<Same<EachDataMatches[Events.RealtimeMessageType], true>>,
  // The envelope: the event, its cursor and its time.
  Expect<Same<Schemas['RealtimeMessage'], Events.RealtimeMessage>>,
  Expect<Same<Schemas['ReactionCounts'], Events.ReactionCounts>>,
  Expect<Same<Schemas['PollOptionCount'], Events.PollOptionCount>>,
  Expect<Same<Schemas['GroupRole'], Events.GroupRole>>,
  Expect<Same<Schemas['AnnouncementEndReason'], Events.AnnouncementEndReason>>,
  Expect<Same<Schemas['NotificationKind'], Events.NotificationKind>>,
  Expect<Same<Schemas['PersonPhoto'], Events.PersonPhoto>>,
  Expect<Same<Schemas['UserSummary'], Events.UserSummary>>,
  Expect<Same<Schemas['ChatRole'], Events.ChatRole>>,
  Expect<Same<Schemas['ConversationMessage'], Events.ConversationMessage>>,
  Expect<Same<Schemas['ConversationMessageQuote'], Events.ConversationMessageQuote>>,
  Expect<Same<Schemas['QuoteState'], Events.QuoteState>>,
  Expect<Same<Schemas['ReactionSummary'], Events.ReactionSummary>>,
  Expect<Same<Schemas['ReactionType'], Events.ReactionType>>,
  Expect<Same<Schemas['Attachment'], Events.Attachment>>,
  Expect<Same<Schemas['AttachmentKind'], Events.AttachmentKind>>,
  Expect<Same<Schemas['MediaUrls'], Events.MediaUrls>>,
  Expect<Same<Schemas['PersonPresence'], Events.PersonPresence>>,
  Expect<Same<Schemas['MessageReceipt'], Events.MessageReceipt>>,
  // Every event type is listed in REALTIME_EVENT_TYPES.
  Expect<Same<(typeof Events.REALTIME_EVENT_TYPES)[number], Events.RealtimeEventType>>,
  // What clients send: the same types, each with the same data.
  Expect<Same<ClientMessage['type'], Events.RealtimeClientMessageType>>,
  Expect<Same<EachClientDataMatches[Events.RealtimeClientMessageType], true>>,
];

type ClientMessage = Schemas['RealtimeClientMessage'];
type ClientData<K> = Extract<ClientMessage, { type: K }>['data'];

/** For each client message type: whether the server's data and this client's are the same. */
type EachClientDataMatches = {
  [K in Events.RealtimeClientMessageType]: Same<ClientData<K>, Events.RealtimeClientMessageMap[K]>;
};
