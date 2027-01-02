import type {Health} from '@beacon/api';
import type {
  Group,
  GroupRef,
  GroupSummary,
  GroupViewer,
  Invite,
  Post,
  PostViewer,
  ReactionSummary,
  Session,
  SessionResponse,
  User,
  UserProfile,
  UserSummary
} from '@beacon/core';

// Invented people at an invented organisation.

export const ORG_NAME = 'Northwind';

export const health: Health = {
  status: 'ok',
  name: 'Beacon',
  version: '0.0.2',
  commit: 'dev',
  startedAt: '2026-12-30T12:00:00Z'
};

function person(
  id: number,
  fields: Pick<User, 'displayName' | 'email' | 'orgRole'> & Partial<User>
): User {
  return {
    id: `0190a5d2-0000-7000-8000-${String(id).padStart(12, '0')}`,
    jobTitle: null,
    department: null,
    location: null,
    pronouns: null,
    bio: null,
    timeZone: null,
    status: 'active',
    createdAt: '2026-12-01T09:00:00Z',
    photo: null,
    ...fields
  };
}

export const owner = person(1, {
  displayName: 'Maya Lindqvist',
  email: 'maya@northwind.example',
  orgRole: 'owner',
  jobTitle: 'Chief Operating Officer',
  department: 'Operations',
  location: 'Leeds',
  pronouns: 'she/her',
  timeZone: 'Europe/London',
  bio: 'Runs operations.\nAsk me about the office move.'
});

export const admin = person(2, {
  displayName: 'Priya Raman',
  email: 'priya@northwind.example',
  orgRole: 'admin',
  jobTitle: 'People Partner',
  department: 'People'
});

export const member = person(3, {
  displayName: 'Theo Mensah',
  email: 'theo@northwind.example',
  orgRole: 'member',
  jobTitle: 'Software Engineer',
  department: 'Engineering'
});

export function summaryOf(user: User): UserSummary {
  return {
    id: user.id,
    displayName: user.displayName,
    jobTitle: user.jobTitle,
    department: user.department,
    photo: user.photo
  };
}

export function profileOf(
  user: User,
  {manager = null, reports = []}: {manager?: User | null; reports?: User[]} = {}
): UserProfile {
  return {
    ...user,
    manager: manager ? summaryOf(manager) : null,
    reports: reports.map(summaryOf)
  };
}

/** A directory of `count` invented colleagues. */
export function colleagues(count: number, from = 100): UserSummary[] {
  return Array.from({length: count}, (_, index) => ({
    id: `0190a5d2-0000-7000-8000-${String(from + index).padStart(12, '0')}`,
    displayName: `Colleague ${from + index}`,
    jobTitle: 'Analyst',
    department: 'Finance',
    photo: null
  }));
}

const SAFARI_MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) ' +
  'Version/18.2 Safari/605.1.15';
const FIREFOX_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:134.0) Gecko/20100101 Firefox/134.0';

export const currentSession: Session = {
  id: '0190a5d2-0000-7000-9000-000000000001',
  client: 'web',
  userAgent: SAFARI_MAC,
  ip: '192.0.2.10',
  createdAt: '2026-12-20T09:00:00Z',
  lastSeenAt: '2026-12-30T11:59:00Z',
  expiresAt: '2027-01-29T11:59:00Z',
  current: true
};

export const otherSessions: Session[] = [
  {
    id: '0190a5d2-0000-7000-9000-000000000002',
    client: 'web',
    userAgent: FIREFOX_WINDOWS,
    ip: '198.51.100.7',
    createdAt: '2026-12-10T08:30:00Z',
    lastSeenAt: '2026-12-29T17:45:00Z',
    expiresAt: '2027-01-28T17:45:00Z',
    current: false
  },
  {
    id: '0190a5d2-0000-7000-9000-000000000003',
    client: 'mobile',
    userAgent: 'Beacon/0.0.2 (iOS 19.1)',
    ip: null,
    createdAt: '2026-12-05T07:00:00Z',
    lastSeenAt: '2026-12-28T07:15:00Z',
    expiresAt: '2027-03-28T07:15:00Z',
    current: false
  }
];

export function sessionFor(user: User): SessionResponse {
  return {user, session: currentSession};
}

export const pendingInvite: Invite = {
  id: '0190a5d2-0000-7000-a000-000000000001',
  email: 'sam@northwind.example',
  orgRole: 'member',
  invitedBy: summaryOf(owner),
  createdAt: '2026-12-29T10:00:00Z',
  expiresAt: '2027-01-05T10:00:00Z'
};

// --- Groups and posts (v0.0.3) -------------------------------------------------------------------

const viewerNone: GroupViewer = {
  pendingRequest: false,
  canPost: false,
  canEdit: false,
  canArchive: false,
  canManageMembers: false,
  canChangeRoles: false,
  canJoin: false,
  canRequest: false,
  canLeave: false,
  isRequired: false
};

/** What a member, moderator or admin of an open, unarchived group may do. */
export const viewerAs = {
  outsider: {...viewerNone, canJoin: true},
  member: {...viewerNone, canPost: true, canLeave: true},
  moderator: {...viewerNone, canPost: true, canLeave: true, canManageMembers: true},
  admin: {
    ...viewerNone,
    canPost: true,
    canLeave: true,
    canManageMembers: true,
    canEdit: true,
    canArchive: true,
    canChangeRoles: true
  }
} satisfies Record<string, GroupViewer>;

export function groupFixture(
  id: number,
  fields: Partial<Omit<Group, 'viewer'>> & {viewer?: Partial<GroupViewer>} = {}
): Group {
  const {viewer, ...rest} = fields;
  const merged = {...viewerAs.member, ...viewer};
  return {
    id: `0190a5d2-0000-7000-b000-${String(id).padStart(12, '0')}`,
    name: `Group ${id}`,
    privacy: 'open',
    posting: 'members',
    isCompany: false,
    archivedAt: null,
    memberCount: 12,
    lastPostAt: '2026-12-30T09:00:00Z',
    viewerRole: 'member',
    viewerCanPost: merged.canPost,
    description: '',
    createdAt: '2026-12-01T09:00:00Z',
    ...rest,
    viewer: merged
  };
}

export const everyone = groupFixture(1, {
  name: 'Everyone',
  isCompany: true,
  posting: 'admins',
  memberCount: 3,
  description: 'Everyone at Northwind.',
  viewer: {canPost: false, canLeave: false}
});

export const design = groupFixture(2, {
  name: 'Design',
  description: 'Critiques, research and the design system.',
  memberCount: 8
});

export const leadership = groupFixture(3, {
  name: 'Leadership',
  privacy: 'closed',
  viewerRole: null,
  memberCount: 5,
  viewer: {...viewerAs.outsider, canJoin: false, canRequest: true}
});

export function groupSummaryOf(group: Group): GroupSummary {
  const {description: _description, createdAt: _createdAt, viewer: _viewer, ...summary} = group;
  return summary;
}

export function groupRefOf(group: Pick<Group, 'id' | 'name' | 'privacy'>): GroupRef {
  return {id: group.id, name: group.name, privacy: group.privacy};
}

/** Post IDs grow with `n`, as UUIDv7s grow with time: a higher `n` is a newer post. */
export function postId(n: number): string {
  return `0190a5d3-0000-7000-c000-${String(n).padStart(12, '0')}`;
}

/** No reactions: all seven counts zero, and none of the caller's own. */
export function noReactionsFixture(): ReactionSummary {
  return {
    counts: {like: 0, love: 0, celebrate: 0, thanks: 0, insightful: 0, funny: 0, sad: 0},
    total: 0,
    viewerReaction: null
  };
}

/**
 * The parts v0.0.4 adds to a post, as the server answers until engagement and media arrive: no
 * attachments, link preview or poll, no reactions, comments or views, and so no faces.
 */
export function postPlaceholders(): Pick<
  Post,
  | 'attachments'
  | 'linkPreview'
  | 'linkPreviewOff'
  | 'poll'
  | 'reactions'
  | 'commentCount'
  | 'seenCount'
  | 'recentlySeenBy'
> {
  return {
    attachments: [],
    linkPreview: null,
    linkPreviewOff: false,
    poll: null,
    reactions: {...noReactionsFixture(), recent: []},
    commentCount: 0,
    seenCount: 0,
    recentlySeenBy: []
  };
}

/** A post's viewer flags: all off, apart from those `flags` turns on. */
export function postViewerFixture(flags: Partial<PostViewer> = {}): PostViewer {
  return {
    canEdit: false,
    canDelete: false,
    canPin: false,
    canComment: false,
    canReact: false,
    canSeeSeenBy: false,
    saved: false,
    following: false,
    muted: false,
    ...flags
  };
}

export function postFixture(
  n: number,
  fields: Partial<Omit<Post, 'viewer'>> & {viewer?: Partial<PostViewer>} = {}
): Post {
  const {viewer, ...rest} = fields;
  return {
    id: postId(n),
    group: groupRefOf(design),
    author: summaryOf(member),
    body: `Post number ${n}`,
    createdAt: new Date(Date.UTC(2026, 11, 30, 9, 0, n)).toISOString(),
    editedAt: null,
    pinned: false,
    ...postPlaceholders(),
    ...rest,
    viewer: postViewerFixture(viewer)
  };
}

/** `count` posts, newest first, numbered down from `newest`. */
export function postsFixture(
  count: number,
  newest: number,
  fields?: Parameters<typeof postFixture>[1]
) {
  return Array.from({length: count}, (_, index) => postFixture(newest - index, fields));
}
