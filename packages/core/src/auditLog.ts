/**
 * Beacon's audit log (Elnath): owners and admins read who changed what the organisation answers
 * for. Response shapes shared by the clients; the admin console that reads them is web-only.
 *
 * auditLog.contract.ts checks that these are exactly the types generated from the server's OpenAPI
 * contract (@beacon/api). `GET /admin/audit` answers 403 to anyone but owners and admins. All
 * timestamps are RFC 3339 strings; all IDs are UUIDv7 strings.
 */

import type { Page, UserSummary } from './accounts';

/** What happened. The part before the dot names the kind of thing acted on. */
export type AuditAction =
  | 'setup.completed'
  | 'invite.created'
  | 'invite.revoked'
  | 'invite.accepted'
  | 'session.revoked'
  | 'user.updated'
  | 'user.role_changed'
  | 'user.deactivated'
  | 'user.reactivated'
  // Canopus: an owner or admin removed someone's profile photo
  | 'user.photo_removed'
  // Hadar: password change and reset links
  | 'user.password_changed'
  | 'user.password_reset_link_created'
  | 'user.password_reset_link_revoked'
  | 'user.password_reset'
  | 'group.created'
  | 'group.updated'
  | 'group.archived'
  | 'group.unarchived'
  | 'group.member_added'
  // An owner or admin joined a closed or secret group without asking (details: `orgRole`, `role`,
  // `requestId`, `privacy`), or a requirement added them to a secret group (`via: "requirement"`)
  | 'group.joined_as_org_admin'
  // Peacock: an owner or admin opened a secret group they aren't in (at most once an hour)
  | 'group.read_as_org_admin'
  | 'group.member_removed'
  | 'group.role_changed'
  | 'group.request_approved'
  | 'group.request_declined'
  | 'group.admin_appointed'
  | 'group.deleted'
  | 'group.restored'
  // Gacrux: required groups
  | 'group.required_set'
  | 'group.required_changed'
  | 'group.required_cleared'
  | 'post.removed'
  | 'post.pinned'
  | 'post.unpinned'
  | 'comment.removed'
  | 'poll.closed'
  | 'sample_data.added'
  | 'sample_data.removed'
  | 'announcement.published'
  | 'announcement.ended'
  | 'announcement.unpublished'
  | 'moderation.removed'
  | 'moderation.dismissed'
  | 'moderation.message_viewed'
  // Enif: importing people
  | 'people.imported'
  // Fomalhaut: the organisation's name and logo
  | 'instance.updated';

/** Every action, in the server's order (auditLog.contract.ts checks none is missing). */
export const AUDIT_ACTIONS = [
  'setup.completed',
  'invite.created',
  'invite.revoked',
  'invite.accepted',
  'session.revoked',
  'user.updated',
  'user.role_changed',
  'user.deactivated',
  'user.reactivated',
  'user.photo_removed',
  'user.password_changed',
  'user.password_reset_link_created',
  'user.password_reset_link_revoked',
  'user.password_reset',
  'group.created',
  'group.updated',
  'group.archived',
  'group.unarchived',
  'group.member_added',
  'group.joined_as_org_admin',
  'group.read_as_org_admin',
  'group.member_removed',
  'group.role_changed',
  'group.request_approved',
  'group.request_declined',
  'group.admin_appointed',
  'group.deleted',
  'group.restored',
  'group.required_set',
  'group.required_changed',
  'group.required_cleared',
  'post.removed',
  'post.pinned',
  'post.unpinned',
  'comment.removed',
  'poll.closed',
  'sample_data.added',
  'sample_data.removed',
  'announcement.published',
  'announcement.ended',
  'announcement.unpublished',
  'moderation.removed',
  'moderation.dismissed',
  'moderation.message_viewed',
  'people.imported',
  'instance.updated'
] as const satisfies readonly AuditAction[];

/** The kind of thing an entry is about. `instance` is the organisation itself. */
export type AuditTargetType =
  | 'instance'
  | 'invite'
  | 'session'
  | 'user'
  | 'group'
  | 'post'
  | 'comment'
  | 'announcement'
  | 'moderation_case';

/** Facts about a change, as recorded, which differ by action. Shown as text, never as HTML. */
export interface AuditDetails {
  [key: string]: unknown;
}

/** One entry of `GET /admin/audit`. */
export interface AuditEntry {
  id: string;
  createdAt: string;
  /** `null` for what Beacon did by itself, such as a migration. */
  actor: UserSummary | null;
  action: AuditAction;
  targetType: AuditTargetType;
  /** `null` for the organisation itself. */
  targetId: string | null;
  /**
   * A group's name (secret groups' included: owners and admins see every group), a person's name,
   * an invite's email address or an announcement's title; `null` for everything else, and once the
   * target is gone.
   */
  targetLabel: string | null;
  /**
   * The group it was about has been deleted (it can be restored from Admin › Groups): its label,
   * if any, names a group nobody can open now. `false` for everything else.
   */
  targetDeleted: boolean;
  ip: string | null;
  details: AuditDetails;
}

/** `GET /admin/audit`: newest first. */
export type AuditPage = Page<AuditEntry>;
