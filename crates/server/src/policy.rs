//! Who may do what. Every permission check is a pure function here, tested exhaustively, so
//! the rules can be read (and reviewed) in one place.

use crate::invites::InviteRole;
use crate::users::OrgRole;

/// Whether `actor` may invite people, see pending invites and revoke them.
pub fn can_manage_invites(actor: OrgRole) -> bool {
    matches!(actor, OrgRole::Owner | OrgRole::Admin)
}

/// Whether `actor` may invite someone as `role`. Owners invite anyone; admins invite members;
/// only an owner can make someone an admin.
pub fn can_invite_as(actor: OrgRole, role: InviteRole) -> bool {
    match actor {
        OrgRole::Owner => true,
        OrgRole::Admin => role == InviteRole::Member,
        OrgRole::Member => false,
    }
}

/// Whether `actor` may revoke a pending invite for `role`: whoever may send it, so only owners
/// revoke invites for admins.
pub fn can_revoke_invite(actor: OrgRole, role: InviteRole) -> bool {
    can_invite_as(actor, role)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ROLES: [OrgRole; 3] = [OrgRole::Owner, OrgRole::Admin, OrgRole::Member];

    #[test]
    fn owners_and_admins_manage_invites() {
        let allowed: Vec<OrgRole> = ROLES
            .into_iter()
            .filter(|role| can_manage_invites(*role))
            .collect();

        assert_eq!(allowed, [OrgRole::Owner, OrgRole::Admin]);
    }

    #[test]
    fn only_owners_invite_admins() {
        let table: Vec<(OrgRole, bool, bool)> = ROLES
            .into_iter()
            .map(|actor| {
                (
                    actor,
                    can_invite_as(actor, InviteRole::Admin),
                    can_invite_as(actor, InviteRole::Member),
                )
            })
            .collect();

        assert_eq!(
            table,
            [
                (OrgRole::Owner, true, true),
                (OrgRole::Admin, false, true),
                (OrgRole::Member, false, false),
            ]
        );
    }

    #[test]
    fn invites_are_revoked_by_those_who_may_send_them() {
        for actor in ROLES {
            for role in [InviteRole::Admin, InviteRole::Member] {
                assert_eq!(
                    can_revoke_invite(actor, role),
                    can_invite_as(actor, role),
                    "{actor:?} revoking a {role:?} invite"
                );
            }
        }
        assert!(!can_revoke_invite(OrgRole::Admin, InviteRole::Admin));
    }

    #[test]
    fn anyone_who_may_invite_manages_invites() {
        for actor in ROLES {
            let invites_someone =
                can_invite_as(actor, InviteRole::Member) || can_invite_as(actor, InviteRole::Admin);
            assert_eq!(invites_someone, can_manage_invites(actor), "{actor:?}");
        }
    }
}
