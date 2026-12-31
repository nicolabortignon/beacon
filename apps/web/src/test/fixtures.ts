import type {Health} from '@beacon/api';
import type {Invite, Session, SessionResponse, User, UserProfile, UserSummary} from '@beacon/core';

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
    department: user.department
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
    department: 'Finance'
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
