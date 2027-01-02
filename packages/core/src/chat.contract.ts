/**
 * Compile-time check that the shared chat types (./chat.ts) are exactly the server's OpenAPI
 * contract, as generated into @beacon/api. The web and mobile apps compile against the shared
 * types, so `npm run typecheck` fails here when the contract and the apps drift apart. Nothing in
 * this file exists at runtime.
 */

import type { components } from '@beacon/api';
import type * as Accounts from './accounts';
import type * as Chat from './chat';

type Schemas = components['schemas'];

/** A plain object type, so an interface and the equivalent intersection compare as equal. */
type Flat<T> = { [K in keyof T]: T[K] };

/** True only when `A` and `B` are the same type: no field missing, extra, optional or wider. */
type Same<A, B> =
  (<T>() => T extends Flat<A> ? 1 : 2) extends <T>() => T extends Flat<B> ? 1 : 2 ? true : false;

type Expect<T extends true> = T;

export type ChatMatchesTheContract = [
  Expect<Same<Chat.ConversationKind, Schemas['ConversationKind']>>,
  Expect<Same<Chat.ChatRole, Schemas['ChatRole']>>,
  Expect<Same<Chat.ChatHistory, Schemas['ChatHistory']>>,
  Expect<Same<Chat.ConversationMember, Schemas['ConversationMember']>>,
  Expect<Same<Chat.QuoteState, Schemas['QuoteState']>>,
  Expect<Same<Chat.ConversationMessageQuote, Schemas['ConversationMessageQuote']>>,
  Expect<Same<Chat.ConversationMessage, Schemas['ConversationMessage']>>,
  Expect<Same<Chat.ConversationMessagePreview, Schemas['ConversationMessagePreview']>>,
  Expect<Same<Chat.ConversationViewer, Schemas['ConversationViewer']>>,
  Expect<Same<Chat.Conversation, Schemas['Conversation']>>,
  Expect<Same<Chat.ConversationsPage, Schemas['ConversationsPage']>>,
  Expect<Same<Accounts.Page<Chat.Conversation>, Schemas['ConversationsPage']>>,
  Expect<Same<Chat.ConversationMessagesPage, Schemas['ConversationMessagesPage']>>,
  Expect<Same<Chat.ConversationMembers, Schemas['ConversationMembers']>>,
  Expect<Same<Chat.CreateConversationRequest, Schemas['CreateConversationRequest']>>,
  Expect<Same<Chat.StartDirectConversationRequest, Schemas['StartDirectConversationRequest']>>,
  Expect<Same<Chat.UpdateConversationRequest, Schemas['UpdateConversationRequest']>>,
  Expect<Same<Chat.AddConversationMembersRequest, Schemas['AddConversationMembersRequest']>>,
  Expect<Same<Chat.ChangeConversationRoleRequest, Schemas['ChangeConversationRoleRequest']>>,
  Expect<Same<Chat.SendMessageRequest, Schemas['SendMessageRequest']>>,
  Expect<Same<Chat.EditMessageRequest, Schemas['EditMessageRequest']>>,
  Expect<Same<(typeof Chat.QUOTE_STATES)[number], Schemas['QuoteState']>>,
  Expect<Same<Chat.MarkConversationReadRequest, Schemas['MarkConversationReadRequest']>>,
  Expect<Same<Chat.MessageReceipt, Schemas['MessageReceipt']>>,
  Expect<Same<Chat.ConversationSeenBy, Schemas['ConversationSeenBy']>>,
];
