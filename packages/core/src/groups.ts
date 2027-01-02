/**
 * Beacon groups, posts and feeds API (v0.0.3, with v0.0.4's post changes): request and response
 * shapes shared by the web and mobile apps.
 *
 * Mirrors the contracts in docs/plans/2026-12-31-v0.0.3-groups-posts.md and
 * docs/plans/2026-12-31-v0.0.4-engagement-media.md. ./groups.contract.ts checks at compile time
 * that these are exactly the server's OpenAPI contract, as generated into @beacon/api. All
 * timestamps are RFC 3339 strings; all IDs are UUIDv7 strings.
 */

import type { Page, UserSummary } from './accounts';
import type { Poll, PollInput, PostReactionSummary } from './engagement';
import type { Attachment, AttachmentInput, LinkPreview } from './media';

export type GroupPrivacy = 'open' | 'closed' | 'secret';
/** Who may post: every member, or only group admins and moderators. */
export type GroupPosting = 'members' | 'admins';
export type GroupRole = 'admin' | 'moderator' | 'member';

export interface GroupSummary {
  id: string;
  name: string;
  privacy: GroupPrivacy;
  posting: GroupPosting;
  /** The company-wide group everyone belongs to. */
  isCompany: boolean;
  archivedAt: string | null;
  /** Active members only. */
  memberCount: number;
  lastPostAt: string | null;
  /** The caller's role, or null when they aren't a member. */
  viewerRole: GroupRole | null;
  /** Whether the caller may post in the group now; the same answer as `Group.viewer.canPost`. */
  viewerCanPost: boolean;
}

/** What the caller may do in the group. The server decides; clients use it to show actions. */
export interface GroupViewer {
  pendingRequest: boolean;
  canPost: boolean;
  /** Name, description, privacy and posting. */
  canEdit: boolean;
  canArchive: boolean;
  /** Add members and handle join requests. */
  canManageMembers: boolean;
  canChangeRoles: boolean;
  /**
   * Open groups; closed and secret ones for org owners and admins, even with a pending request
   * (joining closes it). Their joining is audited, and a secret group's members are told.
   */
  canJoin: boolean;
  /** Closed groups, for everyone but org owners and admins. */
  canRequest: boolean;
  /** `false` while the group is required for the caller (`isRequired`). */
  canLeave: boolean;
  /** The organisation requires the caller to be in this group: they can't leave it until an owner or admin stops requiring it. */
  isRequired: boolean;
}

export interface Group extends GroupSummary {
  description: string;
  createdAt: string;
  viewer: GroupViewer;
}

/** The group a post belongs to, as embedded in the post. */
export interface GroupRef {
  id: string;
  name: string;
  privacy: GroupPrivacy;
}

export interface GroupMember {
  user: UserSummary;
  role: GroupRole;
  joinedAt: string;
  /** The organisation requires them to be in the group, so they can't be removed; `null` unless the caller manages its members. */
  isRequired: boolean | null;
}

export interface JoinRequest {
  id: string;
  user: UserSummary;
  createdAt: string;
}

export interface PostViewer {
  canEdit: boolean;
  canDelete: boolean;
  canPin: boolean;
  /** Members of the group who can read the post, outside archived groups. */
  canComment: boolean;
  /** Members of the group who can read the post, outside archived groups. */
  canReact: boolean;
  /** The post's author and the group's admins and moderators. */
  canSeeSeenBy: boolean;
  /** In the reader's Saved list. Private to them, like `following` and `muted` (see PostSettings). */
  saved: boolean;
  /** The reader is told about new comments. Never true while muted. */
  following: boolean;
  /** The post tells the reader nothing, even mentions. */
  muted: boolean;
}

export interface Post {
  id: string;
  group: GroupRef;
  author: UserSummary;
  /** Beacon Markdown source. Parse it with `parseBeaconMarkdown`; never render it as HTML. */
  body: string;
  createdAt: string;
  editedAt: string | null;
  pinned: boolean;
  /** Display order. */
  attachments: Attachment[];
  /** Null when there's no link, the author turned it off, it isn't fetched yet, or the post has attachments or a poll. */
  linkPreview: LinkPreview | null;
  /**
   * The author turned the link preview off (`linkPreview: false`). It stays off through edits until
   * an edit sends `linkPreview: true`, so edit mode shows the switch from this, not from `linkPreview`.
   */
  linkPreviewOff: boolean;
  /** The body is the poll's question. */
  poll: Poll | null;
  reactions: PostReactionSummary;
  /** Visible comments, replies included. */
  commentCount: number;
  /** People other than the author who have seen the post. */
  seenCount: number;
  /** The last people to see it: at most 3, newest first, as "Seen by" lists them. Empty unless `viewer.canSeeSeenBy`. */
  recentlySeenBy: UserSummary[];
  viewer: PostViewer;
}

/** `GET /groups?scope=mine|discover` */
export type GroupScope = 'mine' | 'discover';

/** `POST /groups` */
export interface CreateGroupRequest {
  name: string;
  description?: string;
  privacy: GroupPrivacy;
  posting?: GroupPosting;
}

/** `PATCH /groups/{id}`: fields left out stay as they are; an empty or `null` description clears it. */
export interface GroupUpdate {
  name?: string;
  description?: string | null;
  privacy?: GroupPrivacy;
  posting?: GroupPosting;
}

/**
 * `POST /groups/{id}/join`: open groups join at once (`request` is null), and so do closed ones
 * for org owners and admins; for everyone else, closed groups return the pending request.
 */
export interface JoinGroupResponse {
  group: Group;
  request: JoinRequest | null;
}

/** `GET /groups/{id}/join-requests` */
export interface JoinRequestList {
  items: JoinRequest[];
}

/** `POST /groups/{id}/members` */
export interface AddMembersRequest {
  userIds: string[];
}

export interface AddMembersResponse {
  added: number;
}

/** `PATCH /groups/{id}/members/{userId}` */
export interface ChangeRoleRequest {
  role: GroupRole;
}

/**
 * `POST /groups/{id}/posts`. The body may be empty only when the post has attachments; a poll
 * post's body is the question, and it can't have attachments.
 */
export interface CreatePostRequest {
  body: string;
  attachments?: AttachmentInput[];
  poll?: PollInput | null;
  /** `false` turns off the preview of the body's first link. */
  linkPreview?: boolean;
}

/** `PATCH /posts/{id}`: at least one field. `attachments` replaces the whole list; a poll can't be added or changed. */
export interface UpdatePostRequest {
  body?: string;
  attachments?: AttachmentInput[];
  /** Sticks through edits until it's sent again. */
  linkPreview?: boolean;
}

/** Optional header on `POST /groups/{id}/posts`: a repeat with the same key returns the original post. */
export const IDEMPOTENCY_KEY_HEADER = 'Idempotency-Key';

/** `GET /groups/{id}/posts`: `pinned` is filled on the first page only. */
export interface GroupPostsPage extends Page<Post> {
  pinned: Post[];
}

/** `GET /feed`: `seenPostId` is the caller's marker from before this request. */
export interface FeedPage extends Page<Post> {
  seenPostId: string | null;
}

/** `POST /feed/seen`: moves the marker forward only. */
export interface FeedSeenRequest {
  postId: string;
}

export interface HashtagCount {
  /** Normalised: NFC, lowercase, without '#'. */
  tag: string;
  /** Posts the caller can read. */
  postCount: number;
}

/** `GET /hashtags?q=` */
export interface HashtagList {
  items: HashtagCount[];
}

/** `GET /hashtags/{tag}/posts` */
export interface HashtagPostsPage extends Page<Post> {
  tag: string;
}

/**
 * Whether a group is archived or deleted, as the admin console filters it. Without a state the
 * console lists active and archived groups, never deleted ones.
 */
export type GroupState = 'active' | 'archived' | 'deleted';

/** A group as the admin console lists it (`GET /admin/groups`, Fomalhaut). */
export interface AdminGroup {
  id: string;
  /**
   * Always given since Peacock: owners and admins see every group, secret ones included (it was
   * `null` for a secret group the reader wasn't in). Becomes non-null once the apps stop reading
   * hidden rows.
   */
  name: string | null;
  privacy: GroupPrivacy;
  isCompany: boolean;
  /** Made-up groups from sample data. */
  isSample: boolean;
  /** Always `false` since Peacock (owners and admins see every group); kept until the apps stop reading it. */
  isHidden: boolean;
  archivedAt: string | null;
  /** When it was deleted; `null` unless it's deleted. Nobody sees a deleted group anywhere else until it's restored. */
  deletedAt: string | null;
  /** Who deleted it; `null` unless it's deleted (or their account is gone). */
  deletedBy: UserSummary | null;
  createdAt: string;
  /** Active members; always given since Peacock (it was `null` for hidden groups). */
  memberCount: number | null;
  /** Active admins (in a real group, sample people don't count). 0: nobody runs the group. */
  adminCount: number;
  /** When the latest post was written; `null` without posts. */
  lastPostAt: string | null;
  /** The reader's role in the group, or `null` when they aren't a member. */
  viewerRole: GroupRole | null;
  /** The group is required (Gacrux). */
  isRequired: boolean;
  /** Who it's required for; `null` when it isn't required. */
  requirement: AdminGroupRequirement | null;
  viewer: AdminGroupViewer;
}

/** Who a group is required for: everyone (now and later), or the people on its list. */
export type RequiredScope = 'everyone' | 'people';

/** Who a group is required for, as the console lists it. */
export interface AdminGroupRequirement {
  scope: RequiredScope;
  /** How many people are on the list (deactivated people on it included); `null` for everyone. */
  peopleCount: number | null;
}

/** What the reader may do to a group from the console. The server decides. */
export interface AdminGroupViewer {
  canAppointAdmin: boolean;
  /** Archive it, or unarchive it when it's archived (`POST /groups/{id}/archive`, `/unarchive`). `false` while it's required. */
  canArchive: boolean;
  /** The privacies it may move to, most open first; empty when none. */
  privacyOptions: GroupPrivacy[];
  /** Make it required, or change who it's required for. */
  canRequire: boolean;
  /** Stop requiring it (while it's required). */
  canStopRequiring: boolean;
  /** Delete it (`POST /admin/groups/{id}/delete`): a group the reader can see, never the company group. */
  canDelete: boolean;
  /** Restore it (`POST /admin/groups/{id}/restore`): a deleted group the reader can see. */
  canRestore: boolean;
}

/** `GET /admin/groups`: by name, secret groups included. */
export interface AdminGroupsPage extends Page<AdminGroup> {
  /** Groups without an active admin, across the organisation, whatever the filters. */
  withoutAdmin: number;
}

/** The admin console's filters for `GET /admin/groups`. */
export interface AdminGroupsFilters {
  q?: string;
  privacy?: GroupPrivacy;
  state?: GroupState;
  /** `true`: only groups without an active admin. */
  needsAdmin?: boolean;
  /** `true`: only required groups. */
  required?: boolean;
}

/** `POST /admin/groups/{id}/admins` */
export interface AppointGroupAdminRequest {
  /** An active member; leave out, in a group without an active admin, to appoint the member there longest. */
  userId?: string;
}

/** `PUT /admin/groups/{id}/privacy` */
export interface ChangeGroupPrivacyRequest {
  privacy: GroupPrivacy;
}

/**
 * `POST /admin/groups/{id}/delete` (Fomalhaut part 2). Deleting is soft: the group is hidden from
 * everyone until it's restored (`POST /admin/groups/{id}/restore`, no body).
 */
export interface DeleteGroupRequest {
  /** The group's name, typed to confirm: compared trimmed, in Unicode NFC and ignoring case (`confirmsGroupName`). */
  confirmName: string;
}

/** Longest `confirmName` the server compares, in characters. */
const MAX_CONFIRM_NAME = 200;

/**
 * What a typed name and the group's name are trimmed of, exactly as the server trims them
 * (`is_trimmed` in `groups_admin.rs`): Unicode White_Space and the byte order mark U+FEFF.
 * `String.prototype.trim` alone would differ: it keeps U+0085, which the server trims.
 */
const TRIMMED =
  '[\\u0009-\\u000D\\u0020\\u0085\\u00A0\\u1680\\u2000-\\u200A' +
  '\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF]';
const TRIM = new RegExp(`^${TRIMMED}+|${TRIMMED}+$`, 'g');

/** Trimmed (`TRIMMED`), in NFC, then lower case, then NFC again (lower-casing can undo NFC). */
function foldName(text: string): string {
  return text.replace(TRIM, '').normalize('NFC').toLowerCase().normalize('NFC');
}

/**
 * Whether `typed` confirms the group name `name`, as the server decides for `confirmName`: the
 * same once each is trimmed (`TRIMMED`), in Unicode NFC and in lower case.
 */
export function confirmsGroupName(typed: string, name: string): boolean {
  return [...typed].length <= MAX_CONFIRM_NAME && foldName(typed) === foldName(name);
}

/** The most people a group can be required for by name; for more, require it for everyone. */
export const MAX_REQUIRED_PEOPLE = 500;

/** `PUT /admin/groups/{id}/requirement` and its preview. */
export interface SetGroupRequirementRequest {
  scope: RequiredScope;
  /** With `people`: 1 to 500 people (repeats count once), each active or on the list already, of the group's kind; left out with `everyone`. */
  userIds?: string[];
}

/** `PUT /admin/groups/{id}/requirement`: the group as the console shows it now. */
export interface SetGroupRequirementResponse {
  group: AdminGroup;
  /** People it added as members. */
  added: number;
}

/** `POST /admin/groups/{id}/requirement/preview`: what a requirement would do. */
export interface GroupRequirementPreview {
  /** People it would cover now: active, and of the group's kind (sample people for a sample group, real people otherwise). */
  inScope: number;
  /** Of them, people who aren't members yet: the ones it would add. */
  toAdd: number;
}

/** `GET /admin/groups/{id}/requirement` */
export interface GroupRequirement {
  /** `null` when the group isn't required. */
  scope: RequiredScope | null;
  /** The list, by name, deactivated people on it included; empty for everyone. */
  people: UserSummary[];
}

/** Post body limits, enforced by the server and mirrored by composers. */
export const POST_LIMITS = {
  maxLength: 20_000,
  maxMentions: 50,
  maxHashtags: 30,
} as const;

/** Group field limits. */
export const GROUP_LIMITS = {
  nameMaxLength: 80,
  descriptionMaxLength: 1_000,
  maxPinned: 3,
  maxMembersPerAdd: 50,
} as const;
