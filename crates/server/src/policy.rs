//! Who may do what. Every permission check is a pure function here, tested exhaustively, so
//! the rules can be read (and reviewed) in one place.

use crate::chat::{ChatHistory, ChatRole, ConversationKind, QuoteState};
use crate::groups::{GroupPosting, GroupPrivacy, GroupRole};
use crate::http::ApiError;
use crate::invites::InviteRole;
use crate::moderation::{ContentKind, ModerationScope};
use crate::required_groups::RequiredScope;
use crate::users::{OrgRole, UserStatus};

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

/// Whether `actor` may add and remove sample data, and see how it's going: owners only, since it
/// adds and deletes people and content across the whole organisation.
pub fn can_manage_sample_data(actor: OrgRole) -> bool {
    actor == OrgRole::Owner
}

/// Whether `actor` may read the audit log: owners and admins, who answer for the organisation.
/// They see every group ([`reads_every_group`]), so every group's entries are labelled; only a
/// group that's gone leaves out its name ([`hidden_by_privacy`]).
pub fn can_read_audit_log(actor: OrgRole) -> bool {
    matches!(actor, OrgRole::Owner | OrgRole::Admin)
}

/// Whether `actor` may list the people directory, filter it by department and location, and see
/// which departments and locations it holds: everyone signed in. (Guests, when they arrive, may
/// be narrowed here.)
pub fn can_see_directory(actor: OrgRole) -> bool {
    match actor {
        OrgRole::Owner | OrgRole::Admin | OrgRole::Member => true,
    }
}

/// Whether `actor` may see the org chart: everyone signed in, like the directory and the
/// profiles it's built from. (Guests, when they arrive, may be narrowed here.)
pub fn can_see_org_chart(actor: OrgRole) -> bool {
    match actor {
        OrgRole::Owner | OrgRole::Admin | OrgRole::Member => true,
    }
}

/// Whether `actor` may change how the organisation appears (Fomalhaut's Admin › Organisation):
/// its name and its logo. Owners and admins, as the research's permission matrix has "Org
/// settings, features, branding".
pub fn can_manage_organisation(actor: OrgRole) -> bool {
    matches!(actor, OrgRole::Owner | OrgRole::Admin)
}

/// Whether `actor` may see the current deployment's numbers (Nunki): what's running, what the
/// server uses and stores. Owners and admins, who run Beacon; nothing there is personal, but it
/// describes the machine.
pub fn can_view_deployment(actor: OrgRole) -> bool {
    matches!(actor, OrgRole::Owner | OrgRole::Admin)
}

// Profile photos (Canopus).

/// Whether `actor` may set, replace and remove their own profile photo: every active person (a
/// session is only ever an active person's). Nobody sets anyone else's photo.
pub fn can_change_own_photo(actor: OrgRole) -> bool {
    match actor {
        OrgRole::Owner | OrgRole::Admin | OrgRole::Member => true,
    }
}

/// Whether `actor` may remove someone else's profile photo, for moderation (an offensive photo
/// shouldn't wait for its owner): owners and admins, whoever the person is, deactivated people
/// included. The only way one person changes another's photo, and it's audited
/// (`user.photo_removed`).
pub fn can_remove_photo_of(actor: OrgRole) -> bool {
    matches!(actor, OrgRole::Owner | OrgRole::Admin)
}

// People (Enif's admin console). Owners and admins run it; only owners touch the owner role, and
// the organisation always keeps an active owner.

/// Whether `actor` may use the admin console for people: list everyone, whatever their status,
/// and change roles and statuses as the rules below allow.
pub fn can_manage_people(actor: OrgRole) -> bool {
    matches!(actor, OrgRole::Owner | OrgRole::Admin)
}

/// Moving someone from organisation role `from` to `to`: owners and admins move people between
/// member and admin (themselves included); only owners make someone an owner or change an
/// owner's role. Not changing the role is allowed to whoever manages people. (Whether an owner
/// would be left is [`keep_an_owner`]'s question.)
pub fn change_org_role(actor: OrgRole, from: OrgRole, to: OrgRole) -> Decision {
    allow_if(
        can_manage_people(actor),
        "Only owners and admins can change roles.",
    )?;
    let touches_owner = from != to && (from == OrgRole::Owner || to == OrgRole::Owner);
    allow_if(
        !touches_owner || actor == OrgRole::Owner,
        "Only owners can make someone an owner or change an owner's role.",
    )?;
    // An admin sees an owner's row but may not act on it, even to set the role it has.
    allow_if(
        from != OrgRole::Owner || actor == OrgRole::Owner,
        "Only owners can make someone an owner or change an owner's role.",
    )
}

/// Deactivating someone whose role is `target` (`is_self` when it's the actor): owners
/// deactivate anyone, admins everyone but owners, and nobody deactivates themselves, so the
/// console can't lock out the person using it. (The last owner is covered twice: only an owner
/// deactivates an owner, and never themselves; [`keep_an_owner`] checks anyway.)
pub fn deactivate_person(actor: OrgRole, target: OrgRole, is_self: bool) -> Decision {
    allow_if(
        can_manage_people(actor),
        "Only owners and admins can deactivate people.",
    )?;
    allow_if(
        !is_self,
        "You can't deactivate yourself. Ask another owner or admin.",
    )?;
    allow_if(
        target != OrgRole::Owner || actor == OrgRole::Owner,
        "Only owners can deactivate or reactivate an owner.",
    )
}

/// Reactivating someone whose role is `target`: whoever could have deactivated them.
pub fn reactivate_person(actor: OrgRole, target: OrgRole) -> Decision {
    allow_if(
        can_manage_people(actor),
        "Only owners and admins can reactivate people.",
    )?;
    allow_if(
        target != OrgRole::Owner || actor == OrgRole::Owner,
        "Only owners can deactivate or reactivate an owner.",
    )
}

/// Creating a password reset link for someone whose role is `target` and whose status is `status`
/// (`is_self` when it's the actor): owners for anyone, admins for members only (the power of role
/// changes: only owners act on admins' and owners' accounts), and only for active people. Nobody
/// resets their own password this way: they change it, knowing the current one.
pub fn create_password_reset(
    actor: OrgRole,
    target: OrgRole,
    status: UserStatus,
    is_self: bool,
) -> Decision {
    allow_if(
        can_manage_people(actor),
        "Only owners and admins can create password reset links.",
    )?;
    allow_if(
        !is_self,
        "You can't create a reset link for yourself. Change your password in Settings › Security \
         instead.",
    )?;
    allow_if(
        target == OrgRole::Member || actor == OrgRole::Owner,
        "Only owners can create reset links for admins and owners.",
    )?;
    match status {
        UserStatus::Active => Ok(()),
        UserStatus::Invited => Err(Denied::Forbidden(
            "This person hasn't joined yet, so they have no password to reset. Get them a new \
             invite link instead.",
        )),
        UserStatus::Deactivated => Err(Denied::Forbidden(
            "This person is deactivated. Reactivate them first.",
        )),
    }
}

/// Whether a reset link still works, given its issuer and its person as they are now (`is_self`
/// when they're the same, which no link should be): while the issuer is active and could create
/// it for the person now. A link carries its issuer's authority, so it stops working when they're
/// deactivated or demoted below it, or the person is deactivated or promoted beyond it. (Whether
/// the link itself is still open, unused and unexpired, is the link's own state.)
pub fn password_reset_usable(
    issuer: OrgRole,
    issuer_status: UserStatus,
    target: OrgRole,
    target_status: UserStatus,
    is_self: bool,
) -> bool {
    issuer_status == UserStatus::Active
        && create_password_reset(issuer, target, target_status, is_self).is_ok()
}

/// Whether a reset link `issuer` created still carries their authority for someone whose role is
/// `target`, both active: [`password_reset_usable`] for active people, as a role change (which
/// leaves both active) asks.
pub fn password_reset_carries_authority(issuer: OrgRole, target: OrgRole) -> bool {
    password_reset_usable(
        issuer,
        UserStatus::Active,
        target,
        UserStatus::Active,
        false,
    )
}

/// An active person moving from organisation role `from` to `to` (`None`: deactivated), when
/// the organisation has `other_owners` other active owners. The organisation always keeps one.
pub fn keep_an_owner(from: OrgRole, to: Option<OrgRole>, other_owners: i64) -> Decision {
    let loses_an_owner = from == OrgRole::Owner && to != Some(OrgRole::Owner);
    if loses_an_owner && other_owners == 0 {
        Err(Denied::LastOwner)
    } else {
        Ok(())
    }
}

/// What an import may change about someone already in Beacon (Enif part 2, decision 14).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImportScope {
    /// Nothing: deactivated people (reactivated first, one at a time) and sample people.
    Nothing,
    /// The organisation's facts: job title, department, location and manager. Active people's
    /// names are their own, and their roles and status change one at a time from the list.
    Directory,
    /// Everything an invite sets (name, role) and the organisation's facts: invited people, who
    /// haven't joined.
    Everything,
}

/// What an import may change about someone with `status` (`is_sample`: made-up sample people).
pub fn import_scope(status: UserStatus, is_sample: bool) -> ImportScope {
    match status {
        _ if is_sample => ImportScope::Nothing,
        UserStatus::Invited => ImportScope::Everything,
        UserStatus::Active => ImportScope::Directory,
        UserStatus::Deactivated => ImportScope::Nothing,
    }
}

/// Whether `actor` may change an invited person's invite from role `from` to `to`, or give them a
/// new link (`from == to`): whoever may send both, so only owners touch an admin's invite, as
/// with renewing and revoking one.
pub fn can_reinvite_as(actor: OrgRole, from: InviteRole, to: InviteRole) -> bool {
    can_invite_as(actor, from) && can_invite_as(actor, to)
}

// Groups and posts.
//
// Each rule answers for one person and one group. Someone who can't see the group always gets
// `NotFound`, whatever they ask, so a secret group never shows that it exists to anyone outside
// it but the organisation's owners and admins, who see and read every group
// ([`reads_every_group`]) and take part only once they join. Someone who can see it but may not
// act gets `Forbidden`. The group's state (archived, the company group) is checked last, so its
// answer goes only to people who could otherwise act.

/// Most pinned posts a group can have.
pub const MAX_PINNED: i64 = 3;

/// Why a rule said no. Each reason answers with its own problem.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Denied {
    /// They can't see the group: `404 not_found`, never 403, so secret groups don't leak to
    /// anyone who doesn't read every group.
    NotFound,
    /// They can see the group but may not do this: `403 forbidden`, saying why.
    Forbidden(&'static str),
    /// The group is archived: `409 group_archived`.
    Archived,
    /// The company group doesn't allow this: `409 company_group`, saying why.
    CompanyGroup(&'static str),
    /// It would leave the group without an admin: `409 last_admin`.
    LastAdmin,
    /// The group has posts, so it can't become less private: `409 privacy_widening`.
    PrivacyWidening,
    /// The group already has [`MAX_PINNED`] pinned posts: `409 pin_limit`.
    PinLimit,
    /// The poll is closed: `409 poll_closed`.
    PollClosed,
    /// The announcement has ended: `409 announcement_ended`.
    AnnouncementEnded,
    /// [`MAX_LIVE_ANNOUNCEMENTS`] announcements are live already: `409 announcement_limit`.
    AnnouncementLimit,
    /// It would leave the organisation without an active owner: `409 last_owner`.
    LastOwner,
    /// The person has [`MAX_SAVED`] saved posts already: `409 saved_limit`.
    SavedLimit,
    /// The organisation requires the group: `409 required_group`, saying why.
    RequiredGroup(&'static str),
}

/// A rule's answer.
pub type Decision = Result<(), Denied>;

impl From<Denied> for ApiError {
    fn from(denied: Denied) -> Self {
        match denied {
            Denied::NotFound => Self::NotFound,
            Denied::Forbidden(why) => Self::Forbidden(why),
            Denied::Archived => Self::GroupArchived,
            Denied::CompanyGroup(why) => Self::CompanyGroup(why),
            Denied::LastAdmin => Self::LastAdmin,
            Denied::PrivacyWidening => Self::PrivacyWidening,
            Denied::PinLimit => Self::PinLimit,
            Denied::PollClosed => Self::PollClosed,
            Denied::AnnouncementEnded => Self::AnnouncementEnded,
            Denied::AnnouncementLimit => Self::AnnouncementLimit,
            Denied::LastOwner => Self::LastOwner,
            Denied::SavedLimit => Self::SavedLimit,
            Denied::RequiredGroup(why) => Self::RequiredGroup(why),
        }
    }
}

/// What the rules need to know about a group.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GroupFacts {
    pub privacy: GroupPrivacy,
    pub posting: GroupPosting,
    /// The company group, which everyone belongs to.
    pub is_company: bool,
    pub archived: bool,
    /// Deleted from the console (Fomalhaut part 2), and not restored: nobody sees it, anywhere,
    /// whatever their roles ([`see_group`]).
    pub deleted: bool,
}

/// Who is asking: their organisation role and their role in the group, if they're a member.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Actor {
    pub org_role: OrgRole,
    pub group_role: Option<GroupRole>,
}

impl Actor {
    fn is_member(&self) -> bool {
        self.group_role.is_some()
    }

    /// A group admin or moderator.
    fn moderates(&self) -> bool {
        self.group_role.is_some_and(moderating_role)
    }

    fn is_group_admin(&self) -> bool {
        self.group_role == Some(GroupRole::Admin)
    }

    fn is_org_admin(&self) -> bool {
        matches!(self.org_role, OrgRole::Owner | OrgRole::Admin)
    }

    /// Reads every group as its members do ([`reads_every_group`]).
    fn reads_every_group(&self) -> bool {
        reads_every_group(self.org_role)
    }
}

fn allow_if(allowed: bool, why: &'static str) -> Decision {
    if allowed {
        Ok(())
    } else {
        Err(Denied::Forbidden(why))
    }
}

fn unless_archived(group: &GroupFacts) -> Decision {
    if group.archived {
        Err(Denied::Archived)
    } else {
        Ok(())
    }
}

/// Creating a group: any active person, whatever their organisation role. (Organisation
/// settings may narrow this later.)
pub fn create_group(_org_role: OrgRole) -> Decision {
    Ok(())
}

/// Seeing a group, its members and its settings: open and closed groups are visible to everyone,
/// secret groups to their members and to whoever reads every group, the organisation's owners
/// and admins ([`hidden_by_privacy`], [`reads_every_group`]).
///
/// **A deleted group is seen by nobody**, whatever their roles, until it's restored. Every rule
/// that takes a group asks this first (directly, or through [`read_posts`] and
/// [`read_engagement`]), so a deleted group answers everywhere as a group that doesn't exist; the
/// SQL lists filter with [`sql_group_live!`], inside [`sql_can_see_group!`] and
/// [`sql_can_read_posts!`]. Only the console and the audit log see deleted groups, on purpose
/// ([`hidden_by_privacy`], [`sql_privacy_shows_group!`]).
pub fn see_group(group: &GroupFacts, actor: &Actor) -> Decision {
    if group.deleted || hidden_by_privacy(group, actor) {
        Err(Denied::NotFound)
    } else {
        Ok(())
    }
}

/// Whether `group`'s privacy hides it from `actor`: a secret group they aren't in, deleted or
/// not, unless they read every group ([`reads_every_group`]). The console and the audit log,
/// which show owners and admins deleted groups, go by this alone (for their readers it's never
/// true); everything else asks [`see_group`].
pub fn hidden_by_privacy(group: &GroupFacts, actor: &Actor) -> bool {
    group.privacy == GroupPrivacy::Secret && !actor.is_member() && !actor.reads_every_group()
}

/// `NotFound` for a deleted group, for the console's rules, which look at deleted groups'
/// privacy themselves.
fn unless_deleted(group: &GroupFacts) -> Decision {
    if group.deleted {
        Err(Denied::NotFound)
    } else {
        Ok(())
    }
}

/// Reading a group's posts: anyone in an open group; in closed and secret ones, their members and
/// whoever reads every group ([`reads_every_group`]). Closed groups too, or a secret group would
/// be more readable to owners and admins than a closed one.
pub fn read_posts(group: &GroupFacts, actor: &Actor) -> Decision {
    see_group(group, actor)?;
    allow_if(
        group.privacy == GroupPrivacy::Open || actor.is_member() || actor.reads_every_group(),
        "Only the group's members, and the organisation's owners and admins, can read its posts.",
    )
}

/// Receiving a group's realtime events (about its posts, comments, reactions, polls and views):
/// whoever may read its posts, decided again for each event when it's delivered or replayed, so
/// nobody who can't read a group learns anything from its events.
pub fn receive_group_events(group: &GroupFacts, actor: &Actor) -> bool {
    read_posts(group, actor).is_ok()
}

/// Changing a group's name, description, privacy or posting: its admins. (Privacy has more
/// rules: [`change_privacy`].)
pub fn edit_group(group: &GroupFacts, actor: &Actor) -> Decision {
    see_group(group, actor)?;
    allow_if(
        actor.is_group_admin(),
        "Only the group's admins can change its settings.",
    )
}

/// Moving a group from its privacy to `to`. Becoming more private is always possible; becoming
/// less private only while the group has no posts, which were written for the smaller audience.
/// The company group stays open.
pub fn change_privacy(
    group: &GroupFacts,
    actor: &Actor,
    to: GroupPrivacy,
    has_posts: bool,
) -> Decision {
    edit_group(group, actor)?;
    privacy_move(group, to, has_posts)
}

/// Whether a group may move from its privacy to `to`, whoever asks: more private always; less
/// private only while it has no posts (`has_posts`), which were written for the smaller
/// audience. The company group stays open. [`change_privacy`] and [`oversee_privacy`] both use
/// it, so oversight moves privacy by exactly the group admins' rule.
fn privacy_move(group: &GroupFacts, to: GroupPrivacy, has_posts: bool) -> Decision {
    if to == group.privacy {
        Ok(())
    } else if group.is_company {
        Err(Denied::CompanyGroup("The company group stays open."))
    } else if to.audience() > group.privacy.audience() && has_posts {
        Err(Denied::PrivacyWidening)
    } else {
        Ok(())
    }
}

/// Whether someone with organisation role `org_role` sees and reads every group as its members
/// do, secret ones included, without joining: the organisation's owners and admins (Peacock, the
/// owner's decision of 2027-01-02: "an admin should always see all groups (even the one marked as
/// secret)"). It makes [`hidden_by_privacy`] false and opens [`read_posts`] for them, so
/// everything built on those follows: the group page and its members, posts, comments, polls and
/// attachments, search, discover, realtime events, notifications, the console and the audit log.
/// Taking part (posting, commenting, reacting, voting, settings, members, pins, who has seen a
/// post) still needs joining, and answers `Forbidden` with the rule's reason until they do.
/// Chats aren't groups: nothing here reads them. Not group admins or moderators (members of their
/// own groups already), nor anyone else: the one place a later compliance or comms role would
/// join.
pub fn reads_every_group(org_role: OrgRole) -> bool {
    matches!(org_role, OrgRole::Owner | OrgRole::Admin)
}

// Groups oversight (Fomalhaut's admin console). Owners and admins list every group and act on it
// within the group rules. Every overseer reads every group ([`reads_every_group`]; a unit test
// holds the two together), so the console names every group, secret ones included, and every
// action works on a secret group they aren't in as on any other (Peacock; until then such a group
// was a hidden row, listed without its name).

const OVERSEERS: &str = "Only the organisation's owners and admins can oversee groups.";

/// Whether `actor` may use the admin console for groups: list every group and act on groups as
/// the rules below allow.
pub fn can_oversee_groups(actor: OrgRole) -> bool {
    matches!(actor, OrgRole::Owner | OrgRole::Admin)
}

/// Appointing a member of `group` as its admin from the console: one the actor names, or, without
/// an active admin, the active member there longest (the caller checks both). Never a deleted
/// group, nor the company group, whose admins follow organisation roles.
pub fn appoint_group_admin(group: &GroupFacts, actor: &Actor) -> Decision {
    allow_if(can_oversee_groups(actor.org_role), OVERSEERS)?;
    unless_deleted(group)?;
    if group.is_company {
        Err(Denied::CompanyGroup(
            "The company group's admins are the organisation's owners and admins.",
        ))
    } else {
        Ok(())
    }
}

/// Moving `group` from its privacy to `to` from the console: a group the actor can see (every
/// live group, for overseers), by the group admins' own rule ([`privacy_move`]), so oversight is
/// no way around it.
pub fn oversee_privacy(
    group: &GroupFacts,
    actor: &Actor,
    to: GroupPrivacy,
    has_posts: bool,
) -> Decision {
    allow_if(can_oversee_groups(actor.org_role), OVERSEERS)?;
    see_group(group, actor)?;
    privacy_move(group, to, has_posts)
}

/// Deleting a group from the console (Fomalhaut part 2): organisation owners and admins, secret
/// groups included, never the company group. Deleting a group that's deleted already is allowed
/// and changes nothing. Group admins can't delete their own group (the research's roles give
/// them archiving, not deleting).
pub fn delete_group(group: &GroupFacts, actor: &Actor) -> Decision {
    allow_if(can_oversee_groups(actor.org_role), OVERSEERS)?;
    if group.is_company {
        Err(Denied::CompanyGroup("The company group can't be deleted."))
    } else {
        Ok(())
    }
}

/// Restoring a deleted group from the console: organisation owners and admins, secret groups
/// included, whoever deleted them. Restoring a group that isn't deleted changes nothing.
pub fn restore_group(_group: &GroupFacts, actor: &Actor) -> Decision {
    allow_if(can_oversee_groups(actor.org_role), OVERSEERS)
}

// Required groups (Gacrux). Owners and admins make a group required, from the console, for
// everyone or for chosen people; the people it covers are members, can't leave or be removed, and
// the group can't be archived, until it's no longer required. The rules about a requirement
// itself take the group; whether one covers a person is [`required_for`], with its SQL twin
// [`sql_required_for!`].

/// Making `group` required, changing who it's required for, or previewing either, from the
/// console: owners and admins, on a group they can see: every live group, secret ones included
/// (Peacock, the plan's open question 7); a deleted group is `NotFound`, as everywhere
/// ([`see_group`]). Never the company group, which everyone is in, nor an archived group (and a
/// required group can't be archived: [`archive_required_group`]). Deleting a required group is
/// allowed: its requirement stays, inert (nobody joins a deleted group), and applies again once
/// it's restored.
pub fn require_group(group: &GroupFacts, actor: &Actor) -> Decision {
    allow_if(can_oversee_groups(actor.org_role), OVERSEERS)?;
    see_group(group, actor)?;
    if group.is_company {
        return Err(Denied::CompanyGroup(
            "Everyone is in the company group already.",
        ));
    }
    unless_archived(group)
}

/// Stopping a group's requirement from the console: owners and admins, on any group. It only
/// relaxes a rule, and is the way out when no owner or admin is left in the group. Stopping a
/// requirement there isn't changes nothing. Not a deleted group, where every action but restoring
/// is `NotFound`: its requirement waits for a restore.
pub fn stop_requiring(group: &GroupFacts, actor: &Actor) -> Decision {
    allow_if(can_oversee_groups(actor.org_role), OVERSEERS)?;
    unless_deleted(group)
}

/// Whether a group's requirement (`None`: it has none) covers a person: everyone, or only the
/// people on its list (`on_list`). Never across the sample line: a real group's requirement
/// covers only real people, as real groups never gain sample members, and a sample group's only
/// sample people, so making someone real active never touches a sample group (which removing
/// sample data may be deleting at that moment). Their status doesn't matter: someone deactivated
/// is still covered, so they can't be removed (they'd be added again when reactivated), though
/// only active people are ever added.
pub fn required_for(
    requirement: Option<RequiredScope>,
    on_list: bool,
    group_is_sample: bool,
    person_is_sample: bool,
) -> bool {
    match requirement {
        None => false,
        Some(_) if person_is_sample != group_is_sample => false,
        Some(RequiredScope::Everyone) => true,
        Some(RequiredScope::People) => on_list,
    }
}

const REQUIRED_TO_STAY: &str = "Your organisation requires you to be in this group, so you can't \
                                leave it. An owner or admin can stop requiring it.";
const REQUIRED_TO_KEEP: &str = "The organisation requires this person to be in this group, so \
                                they can't be removed. An owner or admin can stop requiring it.";

/// Leaving a group (`leaving`), or being removed from it, when its requirement covers the person
/// (`required`, from [`required_for`]): never, until it no longer does. Checked after [`leave`]
/// and [`remove_member`], and before [`keep_an_admin`]: someone required who is also the last
/// admin hears the reason that holds whatever else they do.
pub fn stay_in_required_group(required: bool, leaving: bool) -> Decision {
    if !required {
        Ok(())
    } else if leaving {
        Err(Denied::RequiredGroup(REQUIRED_TO_STAY))
    } else {
        Err(Denied::RequiredGroup(REQUIRED_TO_KEEP))
    }
}

/// Archiving a group that's required (`required`): refused until it's no longer required, rather
/// than clearing the requirement as a side effect. A group's own admins archive too, and a
/// requirement is the organisation's decision, not theirs. Checked after [`archive`].
pub fn archive_required_group(required: bool) -> Decision {
    if required {
        Err(Denied::RequiredGroup(
            "This group is required, so it can't be archived. An owner or admin can stop \
             requiring it in Admin › Groups first.",
        ))
    } else {
        Ok(())
    }
}

const ARCHIVERS: &str = "Only the group's admins, and the organisation's owners and admins, can \
                         archive or unarchive it.";

/// Archiving a group: its admins, and organisation owners and admins as oversight. The company
/// group can't be archived.
pub fn archive(group: &GroupFacts, actor: &Actor) -> Decision {
    see_group(group, actor)?;
    allow_if(actor.is_group_admin() || actor.is_org_admin(), ARCHIVERS)?;
    if group.is_company {
        Err(Denied::CompanyGroup("The company group can't be archived."))
    } else {
        Ok(())
    }
}

/// Unarchiving a group: whoever may archive it.
pub fn unarchive(group: &GroupFacts, actor: &Actor) -> Decision {
    see_group(group, actor)?;
    allow_if(actor.is_group_admin() || actor.is_org_admin(), ARCHIVERS)
}

/// Joining straight away: anyone who isn't a member, when the group is open and not archived.
/// Organisation owners and admins join closed and secret groups straight away too
/// ([`joins_as_org_admin`]).
pub fn join(group: &GroupFacts, actor: &Actor) -> Decision {
    see_group(group, actor)?;
    allow_if(!actor.is_member(), "You're already a member.")?;
    allow_if(
        group.privacy == GroupPrivacy::Open || joins_as_org_admin(group, actor),
        "Ask to join instead: this group's admins approve new members.",
    )?;
    unless_archived(group)
}

/// Whether `actor`, who isn't a member, gets into the closed or secret `group` as an
/// organisation owner or admin: by joining without asking, where everyone else asks (closed) or
/// waits to be added (secret), so a group's admins (away, or made up in sample data) never keep
/// them out. It's audited, and a secret group's members are told who joined (Peacock). [`join`]
/// still refuses archived groups.
pub fn joins_as_org_admin(group: &GroupFacts, actor: &Actor) -> bool {
    group.privacy != GroupPrivacy::Open && actor.is_org_admin() && !actor.is_member()
}

/// Whether `actor` opening `group` (its page, its feed, or a post or comment thread in it) is
/// written to the audit log (`group.read_as_org_admin`): a secret group they aren't in, which
/// they read only because they read every group ([`reads_every_group`]). The owner's answer to
/// Peacock's open question 5, "Seen by and audit log". Not closed groups, which everyone could
/// find and see into before, nor members, nor search results, notifications or the console (the
/// callers decide which reads open the group). How often is `crate::audit`'s
/// `READ_AUDIT_WINDOW_SECONDS`.
pub fn audit_reading(group: &GroupFacts, actor: &Actor) -> bool {
    group.privacy == GroupPrivacy::Secret && !actor.is_member() && actor.reads_every_group()
}

/// Whether an organisation owner or admin joining `group` as one ([`joins_as_org_admin`]) is told
/// to its other members (`org_admin_joined`): in a secret group, whose members were promised it
/// was theirs (the owner: "Yes, and it's recorded"). Not in a closed group, whose members anyone
/// can see already, and where Kochab made these joins quiet (both are audited). Peacock's open
/// question 3: this is the one place to change that answer.
pub fn org_admin_join_is_told(group: &GroupFacts) -> bool {
    group.privacy == GroupPrivacy::Secret
}

/// Asking to join: anyone who isn't a member, when the group is closed and not archived. Not
/// organisation owners and admins, who join closed groups instead.
pub fn request_to_join(group: &GroupFacts, actor: &Actor) -> Decision {
    see_group(group, actor)?;
    allow_if(!actor.is_member(), "You're already a member.")?;
    allow_if(
        group.privacy == GroupPrivacy::Closed,
        "Only closed groups take requests to join.",
    )?;
    allow_if(
        !joins_as_org_admin(group, actor),
        "Join instead: organisation owners and admins don't need to ask.",
    )?;
    unless_archived(group)
}

/// Cancelling one's own pending request to join: anyone who can see the group.
pub fn cancel_request(group: &GroupFacts, actor: &Actor) -> Decision {
    see_group(group, actor)
}

/// Adding members and answering join requests: the group's admins and moderators.
pub fn manage_members(group: &GroupFacts, actor: &Actor) -> Decision {
    see_group(group, actor)?;
    allow_if(
        actor.moderates(),
        "Only the group's admins and moderators can manage its members.",
    )
}

/// Changing members' roles: the group's admins. The company group's roles follow organisation
/// roles instead.
pub fn change_roles(group: &GroupFacts, actor: &Actor) -> Decision {
    see_group(group, actor)?;
    allow_if(
        actor.is_group_admin(),
        "Only the group's admins can change roles.",
    )?;
    if group.is_company {
        Err(Denied::CompanyGroup(
            "Roles in the company group follow organisation roles.",
        ))
    } else {
        Ok(())
    }
}

/// Removing someone else whose role is `target`: group admins remove anyone, moderators remove
/// members only. Nobody is removed from the company group.
pub fn remove_member(group: &GroupFacts, actor: &Actor, target: GroupRole) -> Decision {
    see_group(group, actor)?;
    let allowed = match actor.group_role {
        Some(GroupRole::Admin) => true,
        Some(GroupRole::Moderator) => target == GroupRole::Member,
        Some(GroupRole::Member) | None => false,
    };
    allow_if(
        allowed,
        "Group admins can remove anyone; moderators can remove members only.",
    )?;
    if group.is_company {
        Err(Denied::CompanyGroup(
            "Everyone belongs to the company group, so nobody can be removed from it.",
        ))
    } else {
        Ok(())
    }
}

/// Leaving: any member, except of the company group. (The last admin can't leave either:
/// [`keep_an_admin`].)
pub fn leave(group: &GroupFacts, actor: &Actor) -> Decision {
    see_group(group, actor)?;
    if !actor.is_member() {
        // There's no membership to end.
        return Err(Denied::NotFound);
    }
    if group.is_company {
        Err(Denied::CompanyGroup(
            "Everyone belongs to the company group, so nobody can leave it.",
        ))
    } else {
        Ok(())
    }
}

/// Posting: members, or only admins and moderators when posting is limited to them. Never in an
/// archived group.
pub fn post(group: &GroupFacts, actor: &Actor) -> Decision {
    see_group(group, actor)?;
    match group.posting {
        GroupPosting::Members => allow_if(actor.is_member(), "Join the group to post in it."),
        GroupPosting::Admins => allow_if(
            actor.moderates(),
            "Only the group's admins and moderators can post here.",
        ),
    }?;
    unless_archived(group)
}

/// Editing a post: its author, while they can read it and the group isn't archived.
pub fn edit_post(group: &GroupFacts, actor: &Actor, is_author: bool) -> Decision {
    read_posts(group, actor)?;
    allow_if(is_author, "Only its author can edit a post.")?;
    unless_archived(group)
}

/// Deleting a post: its author while they can see the group, even after leaving a closed group
/// whose posts they can no longer read; anyone else's, the group's admins and moderators.
pub fn delete_post(group: &GroupFacts, actor: &Actor, is_author: bool) -> Decision {
    see_group(group, actor)?;
    if is_author {
        return Ok(());
    }
    read_posts(group, actor)?;
    allow_if(
        actor.moderates(),
        "Only its author and the group's admins and moderators can delete a post.",
    )
}

/// Pinning and unpinning posts: the group's admins and moderators.
pub fn pin_post(group: &GroupFacts, actor: &Actor) -> Decision {
    read_posts(group, actor)?;
    allow_if(
        actor.moderates(),
        "Only the group's admins and moderators can pin posts.",
    )
}

/// Pinning one more post when the group has `pinned` already.
pub fn pin_limit(pinned: i64) -> Decision {
    if pinned < MAX_PINNED {
        Ok(())
    } else {
        Err(Denied::PinLimit)
    }
}

/// Moving a member from role `from` to `to` (`None`: leaving or removed), when the group has
/// `other_admins` other active admins. A group always keeps an admin.
pub fn keep_an_admin(from: GroupRole, to: Option<GroupRole>, other_admins: i64) -> Decision {
    let loses_an_admin = from == GroupRole::Admin && to != Some(GroupRole::Admin);
    if loses_an_admin && other_admins == 0 {
        Err(Denied::LastAdmin)
    } else {
        Ok(())
    }
}

/// The company group's role for someone with organisation role `org_role`: its roles mirror
/// organisation roles.
pub fn company_group_role(org_role: OrgRole) -> GroupRole {
    match org_role {
        OrgRole::Owner | OrgRole::Admin => GroupRole::Admin,
        OrgRole::Member => GroupRole::Member,
    }
}

// Comments, reactions, polls and views.
//
// Everything attached to a post follows the post. Someone who can't read the post gets
// `NotFound` for its comments, reactions, poll, voters and views, even in a closed group whose
// posts answer them 403, so nothing about an unreadable post shows. Someone who can read it but
// may not act gets `Forbidden`, and an archived group answers `Archived` to those who could act.
// Non-members of open groups read everything but can't comment, react or vote. Everyone is a
// member of the company group, so everyone can.

/// Reading a post's comments, reactions, poll results and voter lists: anyone who can read the
/// post.
pub fn read_engagement(group: &GroupFacts, actor: &Actor) -> Decision {
    read_posts(group, actor).map_err(|_| Denied::NotFound)
}

/// Commenting and replying: the group's members, whatever their role, while they can read the
/// post. Never in an archived group.
pub fn comment(group: &GroupFacts, actor: &Actor) -> Decision {
    read_engagement(group, actor)?;
    allow_if(actor.is_member(), "Only the group's members can comment.")?;
    unless_archived(group)
}

/// Editing a comment: its author, while they can read the post and the group isn't archived.
pub fn edit_comment(group: &GroupFacts, actor: &Actor, is_author: bool) -> Decision {
    read_engagement(group, actor)?;
    allow_if(is_author, "Only its author can edit a comment.")?;
    unless_archived(group)
}

/// Deleting a comment: its author, and the group's admins and moderators. Archived groups allow
/// it, so moderation keeps working.
pub fn delete_comment(group: &GroupFacts, actor: &Actor, is_author: bool) -> Decision {
    read_engagement(group, actor)?;
    allow_if(
        is_author || actor.moderates(),
        "Only its author and the group's admins and moderators can delete a comment.",
    )
}

/// Reacting to a post or comment, changing the reaction or taking it back: the group's members
/// who can read it. Never in an archived group.
pub fn react(group: &GroupFacts, actor: &Actor) -> Decision {
    read_engagement(group, actor)?;
    allow_if(actor.is_member(), "Only the group's members can react.")?;
    unless_archived(group)
}

/// Voting in a poll, changing or withdrawing votes: the group's members who can read the post,
/// while the poll is `open`. Never in an archived group.
pub fn vote(group: &GroupFacts, actor: &Actor, open: bool) -> Decision {
    read_engagement(group, actor)?;
    allow_if(actor.is_member(), "Only the group's members can vote.")?;
    unless_archived(group)?;
    if open {
        Ok(())
    } else {
        Err(Denied::PollClosed)
    }
}

/// Closing a poll early: the post's author, and the group's admins and moderators. Never in an
/// archived group.
pub fn close_poll(group: &GroupFacts, actor: &Actor, is_author: bool) -> Decision {
    read_engagement(group, actor)?;
    allow_if(
        is_author || actor.moderates(),
        "Only the post's author and the group's admins and moderators can close its poll.",
    )?;
    unless_archived(group)
}

/// Seeing who has seen a post: its author, and the group's admins and moderators. Everyone who
/// can read the post sees how many.
pub fn see_seen_by(group: &GroupFacts, actor: &Actor, is_author: bool) -> Decision {
    read_engagement(group, actor)?;
    allow_if(
        is_author || actor.moderates(),
        "Only the post's author and the group's admins and moderators can see who has seen it.",
    )
}

/// Whether reporting a post as seen counts: anyone may report, but only posts they can read and
/// didn't write count. The rest are ignored without a word, so reports reveal nothing.
pub fn view_counts(group: &GroupFacts, actor: &Actor, is_author: bool) -> bool {
    !is_author && read_posts(group, actor).is_ok()
}

// Notifications.

/// Whether `recipient` is told about something done in a post of `group` (a mention, a comment,
/// a reply, a poll closing): never about their own actions (`is_actor`), only while they're
/// active, never about a post they've `muted`, and only if they may read the group's posts.
/// Someone who can't read the post when it happens is never told, even if they join the group
/// later. (Comments on a post also need them to follow it; see `crate::notifications`.)
pub fn notify(
    group: &GroupFacts,
    recipient: &Actor,
    is_actor: bool,
    active: bool,
    muted: bool,
) -> bool {
    !is_actor && active && !muted && read_posts(group, recipient).is_ok()
}

/// Whether a notification is listed and counted for its recipient: while what it's about is
/// still there (`content_visible`: the post undeleted, and for a comment, the comment and its
/// thread undeleted), they haven't `muted` its post, and they may read the group's posts.
/// Otherwise it's hidden, never shown as removed, so nothing of it (who did what, where) reaches
/// someone who can't read the group. Unmuting the post, or rejoining the group, shows it again.
pub fn show_notification(
    group: &GroupFacts,
    recipient: &Actor,
    content_visible: bool,
    muted: bool,
) -> bool {
    content_visible && !muted && read_posts(group, recipient).is_ok()
}

/// Whether a notification about `group` itself (not one of its posts: `group_admin_appointed`,
/// `required_group_added`, `org_admin_joined`) is listed and counted for its recipient: while
/// they can see the group. Its recipients are members, so a secret group shows to them; it stops
/// showing if they leave a secret group (unless they read every group), and while the group is
/// deleted.
pub fn show_group_notification(group: &GroupFacts, recipient: &Actor) -> bool {
    see_group(group, recipient).is_ok()
}

/// What a notification about a moderation decision (`report_resolved` to each reporter,
/// `content_removed` to the author; Eltanin part 3) shows its recipient. It always lists and
/// counts, being about their own report or content, so what it shows is decided field by field
/// when it's listed. The group is named while they can see it ([`see_group`]), so a secret
/// group's name never reaches someone who left it; this says whether it links to the content and
/// quotes it: only a dismissed report (`dismissed_report`), while the reporter may read the
/// content now ([`show_notification`], muting aside, as it's about their report, not the post's
/// activity). A removal never links: the content is gone for everyone, its author included.
pub fn link_moderated_content(
    group: &GroupFacts,
    recipient: &Actor,
    dismissed_report: bool,
    content_visible: bool,
) -> bool {
    dismissed_report && show_notification(group, recipient, content_visible, false)
}

// Saving, following and muting posts.

/// Saving a post, following it, unfollowing and muting it, and undoing each: anyone who can read
/// the post, in any group, archived or not, members or not. Each is private to the person, so
/// it changes nothing anyone else sees. Someone who can't read the post gets `NotFound`, as for
/// comments and reactions.
pub fn track_post(group: &GroupFacts, actor: &Actor) -> Decision {
    read_engagement(group, actor)
}

/// Most posts one person can have saved: far more than anyone saves by hand, so it only stops
/// scripts, and bounds what a page of the Saved list may have to skip (saves of posts the person
/// can no longer read count too, until they can again).
pub const MAX_SAVED: i64 = 5_000;

/// Saving one more post when the person has `saved` already.
pub fn saved_limit(saved: i64) -> Decision {
    if saved < MAX_SAVED {
        Ok(())
    } else {
        Err(Denied::SavedLimit)
    }
}

// Company announcements.
//
// An announcement is a post in the company group that its author, an organisation owner or
// admin, published as one. Everything about it follows the post: someone who can't read the post
// gets `NotFound`, as for comments and reactions. The company group is open, so today that's
// nobody, but the rules don't count on it.

/// Most announcements that can be live at once, across the organisation.
pub const MAX_LIVE_ANNOUNCEMENTS: i64 = 3;

/// Whether `actor` may publish company announcements, end them and un-publish them: the
/// organisation's owners and admins. The one place that names who publishes, so a comms admin
/// role can join it later.
pub fn can_publish_announcements(actor: OrgRole) -> bool {
    matches!(actor, OrgRole::Owner | OrgRole::Admin)
}

/// Publishing a post as an announcement: its author, when they may publish announcements and
/// the post is in the company group. Nobody puts someone else's words at the top of everyone's
/// feed.
pub fn publish_announcement(group: &GroupFacts, actor: &Actor, is_author: bool) -> Decision {
    read_engagement(group, actor)?;
    allow_if(
        can_publish_announcements(actor.org_role),
        "Only the organisation's owners and admins can publish announcements.",
    )?;
    allow_if(
        group.is_company,
        "Only posts in the company group can be announcements.",
    )?;
    allow_if(
        is_author,
        "Only its author can make a post an announcement.",
    )
}

/// Publishing one more announcement when `live` are live already.
pub fn announcement_limit(live: i64) -> Decision {
    if live < MAX_LIVE_ANNOUNCEMENTS {
        Ok(())
    } else {
        Err(Denied::AnnouncementLimit)
    }
}

/// Ending and un-publishing an announcement: whoever may publish announcements, not only its
/// author.
pub fn manage_announcement(group: &GroupFacts, actor: &Actor) -> Decision {
    read_engagement(group, actor)?;
    allow_if(
        can_publish_announcements(actor.org_role),
        "Only the organisation's owners and admins can end or un-publish announcements.",
    )
}

/// Seeing who has acknowledged an announcement and who hasn't: its author (even once they're no
/// longer an owner or admin), and whoever may publish announcements.
pub fn see_announcement_report(group: &GroupFacts, actor: &Actor, is_author: bool) -> Decision {
    read_engagement(group, actor)?;
    allow_if(
        is_author || can_publish_announcements(actor.org_role),
        "Only the announcement's author and the organisation's owners and admins can see who \
         has acknowledged it.",
    )
}

/// Acknowledging an announcement, or dismissing one that doesn't ask for acknowledgement:
/// everyone who can read it but its author, while it's `live`.
pub fn acknowledge_announcement(
    group: &GroupFacts,
    actor: &Actor,
    is_author: bool,
    live: bool,
) -> Decision {
    read_engagement(group, actor)?;
    allow_if(
        !is_author,
        "You published this announcement, so it needs no acknowledgement from you.",
    )?;
    if live {
        Ok(())
    } else {
        Err(Denied::AnnouncementEnded)
    }
}

// Chat (Arcturus).
//
// Each rule answers for one person and one conversation: its kind, and the person's role in it
// (`None` when they aren't a member). The organisation role is never asked, so no owner or admin
// reads a conversation they aren't in, or learns that it exists: someone who isn't a member
// always gets `NotFound`, whatever they ask. (Reading private chats is for the audited
// compliance flow, F66, when it comes.)

/// Reading a conversation, its members and its messages, and marking it read: its members.
pub fn read_conversation(member: Option<ChatRole>) -> Decision {
    if member.is_some() {
        Ok(())
    } else {
        Err(Denied::NotFound)
    }
}

/// Sending a message: its members; in a one-to-one, only while the other person is active
/// (`others_active`), since nobody would ever read it.
pub fn send_message(
    kind: ConversationKind,
    member: Option<ChatRole>,
    others_active: bool,
) -> Decision {
    read_conversation(member)?;
    allow_if(
        kind == ConversationKind::Group || others_active,
        "This person's account is deactivated, so they can't receive messages.",
    )
}

/// Renaming a conversation: a group's admins. One-to-ones have no name.
pub fn rename_conversation(kind: ConversationKind, member: Option<ChatRole>) -> Decision {
    read_conversation(member)?;
    allow_if(
        kind == ConversationKind::Group,
        "One-to-one conversations have no name.",
    )?;
    allow_if(
        member == Some(ChatRole::Admin),
        "Only the conversation's admins can rename it.",
    )
}

/// Adding people, removing others and changing roles: a group's admins. Nobody joins or leaves a
/// one-to-one.
pub fn manage_conversation_members(kind: ConversationKind, member: Option<ChatRole>) -> Decision {
    read_conversation(member)?;
    allow_if(
        kind == ConversationKind::Group,
        "A one-to-one conversation is always between its two people.",
    )?;
    allow_if(
        member == Some(ChatRole::Admin),
        "Only the conversation's admins can add and remove people.",
    )
}

/// Leaving: any member of a group. When the last admin leaves, the member there longest becomes
/// admin; when the last member leaves, the conversation is deleted.
pub fn leave_conversation(kind: ConversationKind, member: Option<ChatRole>) -> Decision {
    read_conversation(member)?;
    allow_if(
        kind == ConversationKind::Group,
        "One-to-one conversations can't be left.",
    )
}

/// Changing someone's role in a conversation `from` one `to` another when the conversation has
/// `other_admins` besides them: the last admin can't make themselves a member. (Leaving hands
/// the role on instead; see [`leave_conversation`].)
pub fn keep_a_conversation_admin(from: ChatRole, to: ChatRole, other_admins: i64) -> Decision {
    if from == ChatRole::Admin && to == ChatRole::Member && other_admins == 0 {
        Err(Denied::LastAdmin)
    } else {
        Ok(())
    }
}

/// Starting a one-to-one conversation with someone: anyone but yourself, while they're active.
/// The reason is for the `userId` field.
pub fn start_direct(is_self: bool, other_active: bool) -> Result<(), &'static str> {
    if is_self {
        Err("Choose someone other than yourself.")
    } else if !other_active {
        Err("This person's account is deactivated, so they can't receive messages.")
    } else {
        Ok(())
    }
}

/// Receiving a conversation's realtime events: its members, decided again for each event when
/// it's delivered or replayed, so someone who leaves or is removed hears nothing more.
pub fn receive_conversation_events(member: Option<ChatRole>) -> bool {
    read_conversation(member).is_ok()
}

/// Whether a member whose history starts after message `history_from` sees message `seq`: only
/// messages sent since they joined, in lists, previews, counts and events alike.
pub fn see_message(history_from: i64, seq: i64) -> bool {
    seq > history_from
}

/// Where the history of someone added to a group starts, and what it's called, when the
/// conversation's last message is number `last_seq` and whoever adds them reads from
/// `adder_history_from` (Bellatrix, "Sharing a group chat's history"). Sharing gives them the
/// adder's own history, never more: nobody shares what they can't read themselves. Otherwise
/// they read from now on, as before. Either way they join at `last_seq`, with everything up to it
/// read. Sharing a history with nothing in it (an empty group, or an adder who joined with only
/// new messages and has seen nothing since) shares nothing, and is recorded as only new messages,
/// so People never says "Chat history shared" about no history. Adding people needs nothing more
/// than [`manage_conversation_members`]: whoever may add someone chooses, and everyone in the
/// conversation sees the choice.
pub fn newcomer_history(share: bool, adder_history_from: i64, last_seq: i64) -> (i64, ChatHistory) {
    if share && adder_history_from < last_seq {
        (adder_history_from, ChatHistory::Shared)
    } else {
        (last_seq, ChatHistory::SinceJoining)
    }
}

/// Whether `message.created` for message `seq` is delivered (live or replayed) to a member whose
/// history starts after `history_from` and who joined when the last message was `joined_seq`:
/// only messages they see and that were sent after they joined. Shared history is never sent
/// live, not even a message committed in the instant between their addition starting and taking
/// the conversation's lock; they load it in pages. Every other event about a conversation's
/// messages follows [`see_message`] alone, since they may have those messages loaded.
pub fn deliver_new_message(history_from: i64, joined_seq: i64, seq: i64) -> bool {
    see_message(history_from, seq) && seq > joined_seq
}

// Typing and presence (Betelgeuse).
//
// Neither is stored: typing is checked afresh for every signal, presence whenever it's read or
// changes. The organisation role gives nobody more of either.

/// Whether someone takes part in typing: an active account (`active`) of a real person, since
/// sample people (`is_sample`) can't sign in. It's asked of the typist and of everyone who might
/// be told, as [`send_typing`]'s and [`receive_typing`]'s `live`.
pub fn live_person(active: bool, is_sample: bool) -> bool {
    active && !is_sample
}

/// Signalling that you're typing in a conversation: a live person ([`live_person`]) who may send
/// to it ([`send_message`]), once it has a message (`has_messages`). Typing in an empty one-to-one
/// would tell the other person it was opened, which Arcturus keeps from them until its first
/// message; groups follow the same rule, so it has one meaning.
pub fn send_typing(
    kind: ConversationKind,
    member: Option<ChatRole>,
    live: bool,
    others_active: bool,
    has_messages: bool,
) -> bool {
    live && send_message(kind, member, others_active).is_ok() && has_messages
}

/// Being told that someone is typing in a conversation: its live members ([`live_person`]), as
/// its events ([`receive_conversation_events`]), decided afresh for every signal. (The typist's
/// own devices are left out by the caller.)
pub fn receive_typing(member: Option<ChatRole>, live: bool) -> bool {
    live && receive_conversation_events(member)
}

/// Whether `viewer` may see whether someone is active: everyone signed in may watch anyone, as the
/// directory shows everyone, but only people who share their presence (`target_shares`) and whose
/// account is active (`target_active`) ever read as active. The viewer's role changes nothing
/// today; guests, when they come, can be narrowed here, and then get no `presence.changed` at all.
pub fn see_presence(viewer: OrgRole, target_shares: bool, target_active: bool) -> bool {
    let _ = viewer;
    target_shares && target_active
}

/// Fetching a chat message's image or file (Bellatrix): a member (`member`) whose history
/// includes the message (`sees`, from [`see_message`]), while it isn't deleted. Nobody else,
/// whatever their organisation role: not its uploader once they've left, nor moderators, who see
/// what a reported message's attachments were, never the files. Decided on every request, since
/// chat attachments are revalidated on every display. [`sql_can_read_chat_attachment!`] is its
/// SQL, for `GET /media`.
pub fn read_chat_attachment(member: Option<ChatRole>, sees: bool, deleted: bool) -> bool {
    read_conversation(member).is_ok() && sees && !deleted
}

// Chat message actions (Bellatrix): reactions, replies, editing and deleting. Authors edit and
// delete their own messages; nobody else does, neither a group conversation's admins nor any
// organisation role (abuse goes through reporting). None of it is audited: it's members' own
// doing, and an entry would tell owners and admins that the conversation exists.

/// How long after sending its author may edit a message, by the server's clock.
pub const EDIT_WINDOW: time::Duration = time::Duration::hours(24);

/// Why a deleted message can't be edited, reacted to or quoted.
const MESSAGE_DELETED: &str = "This message was deleted.";

/// What the message rules need to know about one message, from the caller's side.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MessageFacts {
    /// The caller's history includes it ([`see_message`]).
    pub sees: bool,
    /// The caller wrote it.
    pub is_author: bool,
    /// Deleted by its author, or removed by a moderator.
    pub deleted: bool,
    /// How long ago it was sent, by the server's clock.
    pub age: time::Duration,
}

/// Reading one message (its reactions, who reacted): a member (`member`) whose history includes
/// it (`sees`). Anyone else gets `NotFound`: for them the message doesn't exist. Every message rule
/// starts here.
pub fn read_message(member: Option<ChatRole>, sees: bool) -> Decision {
    read_conversation(member)?;
    if sees { Ok(()) } else { Err(Denied::NotFound) }
}

/// Editing a message's body: its author, while they can see it and could send to the
/// conversation, for [`EDIT_WINDOW`] after sending, and not once it's deleted.
pub fn edit_message(
    kind: ConversationKind,
    member: Option<ChatRole>,
    others_active: bool,
    facts: MessageFacts,
) -> Decision {
    read_message(member, facts.sees)?;
    allow_if(facts.is_author, "Only its author can edit a message.")?;
    allow_if(!facts.deleted, MESSAGE_DELETED)?;
    allow_if(
        facts.age < EDIT_WINDOW,
        "Messages can be edited for 24 hours after they're sent.",
    )?;
    send_message(kind, member, others_active)
}

/// Deleting a message for everyone: its author, at any time, while they can see it (so not after
/// leaving). A one-to-one with someone deactivated doesn't stop it. Deleting one already deleted
/// is allowed and changes nothing.
pub fn delete_message(member: Option<ChatRole>, facts: MessageFacts) -> Decision {
    read_message(member, facts.sees)?;
    allow_if(facts.is_author, "Only its author can delete a message.")
}

/// Reacting to a message, or taking a reaction back: members who could send to the conversation,
/// on a message in their history that isn't deleted.
pub fn react_to_message(
    kind: ConversationKind,
    member: Option<ChatRole>,
    others_active: bool,
    facts: MessageFacts,
) -> Decision {
    read_message(member, facts.sees)?;
    allow_if(!facts.deleted, MESSAGE_DELETED)?;
    send_message(kind, member, others_active)
}

/// Quoting a message in a reply: one of the same conversation that the sender can see (`sees`)
/// and that isn't deleted. The reason is for the `replyToId` field.
pub fn reply_to(sees: bool, deleted: bool) -> Result<(), &'static str> {
    if !sees {
        Err("Choose a message of this conversation.")
    } else if deleted {
        Err(MESSAGE_DELETED)
    } else {
        Ok(())
    }
}

/// How a reply's quote of message `quoted_seq` shows to a reader whose history starts after
/// `reader_history_from`: nothing about it unless they see it ([`see_message`]); then whether
/// it's deleted. Used for pages and at delivery, where it picks each recipient's version.
pub fn quote_state(reader_history_from: i64, quoted_seq: i64, deleted: bool) -> QuoteState {
    if !see_message(reader_history_from, quoted_seq) {
        QuoteState::Unavailable
    } else if deleted {
        QuoteState::Deleted
    } else {
        QuoteState::Visible
    }
}

/// Receiving a person-scope event about a conversation on their own devices (Bellatrix's
/// `message.own_reaction.changed`; Betelgeuse's read markers share it): only while they're a
/// member (`member`), and only if it happened since they joined (`occurred_at` no earlier than
/// `joined_at`), live or replayed, so nothing from before a return reaches them. Events about a
/// message also need [`see_message`].
pub fn receive_own_conversation_event(
    member: Option<ChatRole>,
    joined_at: time::OffsetDateTime,
    occurred_at: time::OffsetDateTime,
) -> bool {
    read_conversation(member).is_ok() && occurred_at >= joined_at
}

// Reporting and moderation (Eltanin).
//
// Reporting follows reading: someone who can't read an item gets `NotFound`, whatever it is, so a
// report never shows that something exists; nobody reports their own. Moderating follows who
// answers for the content: organisation owners and admins for everything, a group's admins and
// moderators for its posts and comments (they can already delete them), and chat messages only
// owners and admins, who see the one message a member reported. Nobody moderates what they wrote,
// and a case someone may not moderate is `NotFound` to them.

/// Reporting a post: anyone who can read it, but not its author.
pub fn report_post(group: &GroupFacts, actor: &Actor, is_author: bool) -> Decision {
    read_posts(group, actor).map_err(|_| Denied::NotFound)?;
    allow_if(!is_author, "You can't report your own post.")
}

/// Reporting a comment: anyone who can read its post, but not its author. (The comment and its
/// thread must be undeleted, which the caller checks.)
pub fn report_comment(group: &GroupFacts, actor: &Actor, is_author: bool) -> Decision {
    read_engagement(group, actor)?;
    allow_if(!is_author, "You can't report your own comment.")
}

/// Reporting a chat message: a member whose history includes it (`sees`, from
/// [`see_message`]), but not its author.
pub fn report_message(member: Option<ChatRole>, sees: bool, is_author: bool) -> Decision {
    read_conversation(member)?;
    if !sees {
        return Err(Denied::NotFound);
    }
    allow_if(!is_author, "You can't report your own message.")
}

/// Which cases someone moderates: every case for organisation owners and admins; for anyone
/// else who is an admin or moderator of a group (`moderates_a_group`), those groups' posts and
/// comments. The one place an organisation moderator role would join.
pub fn moderation_scope(org_role: OrgRole, moderates_a_group: bool) -> ModerationScope {
    match org_role {
        OrgRole::Owner | OrgRole::Admin => ModerationScope::Organisation,
        OrgRole::Member if moderates_a_group => ModerationScope::Groups,
        OrgRole::Member => ModerationScope::None,
    }
}

/// Listing cases: anyone who moderates something.
pub fn list_cases(scope: ModerationScope) -> Decision {
    allow_if(
        scope != ModerationScope::None,
        "Only moderators can see reports.",
    )
}

/// Reading a case and deciding it, for someone with `org_role` and, for a post or comment,
/// `group_role` in its group: organisation owners and admins any case; a group's admins and
/// moderators its posts' and comments' cases, while the group isn't deleted (`group_deleted`:
/// they can't see it then, and a restore gives the cases back); never a case about what they
/// wrote (`is_author`). `NotFound` otherwise, so nobody learns of a case they can't see.
pub fn moderate_case(
    kind: ContentKind,
    org_role: OrgRole,
    group_role: Option<GroupRole>,
    is_author: bool,
    group_deleted: bool,
) -> Decision {
    let org_admin = matches!(org_role, OrgRole::Owner | OrgRole::Admin);
    let group_moderator = !group_deleted && group_role.is_some_and(moderating_role);
    let allowed = match kind {
        ContentKind::Post | ContentKind::Comment => org_admin || group_moderator,
        ContentKind::Message => org_admin,
    };
    if allowed && !is_author {
        Ok(())
    } else {
        Err(Denied::NotFound)
    }
}

/// Whether the queue's list shows a case's author and an excerpt of what was reported: not for
/// chat messages, which moderators see only by opening the case ([`audit_case_view`]).
pub fn list_shows_case_content(kind: ContentKind) -> bool {
    kind != ContentKind::Message
}

/// Whether showing a case is audited (`moderation.message_viewed`), every time, whether opened
/// or in the answer to a decision: for chat messages, a member's words from a conversation the
/// moderator isn't in.
pub fn audit_case_view(kind: ContentKind) -> bool {
    kind == ContentKind::Message
}

/// Whether a moderator sees which group a case is in: as they see the group ([`see_group`]).
/// Organisation owners and admins see every group, and a group's moderators are its members, so
/// every live group's cases name it (Peacock); until then a secret group's cases showed
/// organisation admins outside it that it was a secret group, not which.
pub fn see_case_group(group: &GroupFacts, actor: &Actor) -> bool {
    see_group(group, actor).is_ok()
}

/// SQL for the part of [`see_group`] every read path shares: group `g` isn't deleted. It's in
/// [`sql_can_see_group!`] and [`sql_can_read_posts!`] (and so in [`sql_notify!`] and
/// [`sql_notification_visible!`]); lists that go by membership alone (the home feed, your
/// groups, the console's count of groups without an admin) and discover use it directly. A
/// literal for `concat!`.
macro_rules! sql_group_live {
    () => {
        "g.deleted_at is null"
    };
}
pub(crate) use sql_group_live;

/// SQL for [`reads_every_group`] of the person whose `users` row is `$person` (an alias, such as
/// `"u"`), for queries about people other than the caller: who is told about something, whose
/// notifications show. Queries for the caller bind `reads_every_group(auth.user.org_role)` as a
/// parameter instead. A literal for `concat!`.
macro_rules! sql_reads_every_group {
    ($person:literal) => {
        concat!("(", $person, ".org_role in ('owner', 'admin'))")
    };
}
pub(crate) use sql_reads_every_group;

/// SQL for [`read_posts`], so lists and feeds filter exactly as single posts are checked:
/// whether the caller may read posts in group `g`, where `vm` is the caller's membership row,
/// left-joined (null when they aren't a member), and `$reads_all` an SQL boolean saying whether
/// they read every group ([`reads_every_group`]): a bound parameter (such as `"$7"`) in queries
/// for the caller, or [`sql_reads_every_group!`] in queries about others. Never built from a
/// string. Written so that where `g` is left-joined and missing (null) it's still not true, as
/// before the flag: `$reads_all` opens only a group that's there. A literal for `concat!`.
macro_rules! sql_can_read_posts {
    ($reads_all:expr) => {
        concat!(
            "(",
            $crate::policy::sql_group_live!(),
            " and (g.privacy = 'open' or vm.user_id is not null or (g.privacy <> 'open' and ",
            $reads_all,
            ")))"
        )
    };
}
pub(crate) use sql_can_read_posts;

/// SQL for [`notify`], so notifications are written exactly as the rule says: whether person `u`
/// (a `users` row) is told about what the person `$actor` (a parameter, such as `"$2"`) did in a
/// post of group `g`, where `vm` is `u`'s membership row and `s` their subscription to the post,
/// each left-joined. Whether `u` reads every group is their own role's
/// ([`sql_reads_every_group!`]). A literal for `concat!`.
macro_rules! sql_notify {
    ($actor:literal) => {
        concat!(
            "(u.id <> ",
            $actor,
            " and u.status = 'active' and s.state is distinct from 'muted' and ",
            $crate::policy::sql_can_read_posts!($crate::policy::sql_reads_every_group!("u")),
            ")"
        )
    };
}
pub(crate) use sql_notify;

/// SQL for whether comment `$c` (an alias, such as `"pc"`) keeps its place in its thread:
/// undeleted, or removed by a moderator, which leaves a tombstone there (Eltanin part 3). For a
/// reply's top-level comment it's whether the reply's thread still shows, so replies under a
/// tombstone stay as they were; a top-level comment its author deleted takes its replies with it.
/// True when `$c` is null (left-joined: a top-level comment has no top-level comment above it).
/// A literal for `concat!`.
macro_rules! sql_comment_listed {
    ($c:literal) => {
        concat!(
            "(",
            $c,
            ".deleted_at is null or ",
            $c,
            ".removed_by_moderator)"
        )
    };
}
pub(crate) use sql_comment_listed;

/// SQL for [`show_notification`] and [`show_group_notification`], so the list and the unread
/// count hide exactly what the rules hide: whether a notification in group `g` shows to its
/// recipient, where `p` is the post it's about (left-joined: null for a notification about the
/// group itself), `vm` the recipient's membership row, `s` their subscription to the post, and
/// `c` the comment it's about with `pc` that comment's top-level comment, each left-joined (null
/// when there's none), and `$reads_all` whether the recipient reads every group (as in
/// [`sql_can_read_posts!`]). A literal for `concat!`.
macro_rules! sql_notification_visible {
    ($reads_all:expr) => {
        concat!(
            "(case when p.id is null then ",
            $crate::policy::sql_can_see_group!($reads_all),
            " else p.deleted_at is null and c.deleted_at is null and ",
            $crate::policy::sql_comment_listed!("pc"),
            " and s.state is distinct from 'muted' and ",
            $crate::policy::sql_can_read_posts!($reads_all),
            " end)"
        )
    };
}
pub(crate) use sql_notification_visible;

/// SQL for [`link_moderated_content`] once the report is known to be dismissed: whether the
/// recipient may read the reported content now, where `p` is its post (left-joined: null for a
/// chat message), `c` the comment with `pc` its top-level comment (left-joined), `g` the post's
/// group, `vm` the recipient's membership of it, and `$reads_all` whether the recipient reads
/// every group (as in [`sql_can_read_posts!`]). [`show_notification`] without muting. A literal
/// for `concat!`.
macro_rules! sql_content_readable {
    ($reads_all:expr) => {
        concat!(
            "(p.id is not null and p.deleted_at is null and c.deleted_at is null and ",
            $crate::policy::sql_comment_listed!("pc"),
            " and ",
            $crate::policy::sql_can_read_posts!($reads_all),
            ")"
        )
    };
}
pub(crate) use sql_content_readable;

/// SQL for [`see_group`], so search finds groups exactly as single groups are checked: whether
/// the caller may see group `g`, where `vm` is the caller's membership row, left-joined (null
/// when they aren't a member), and `$reads_all` whether they read every group (as in
/// [`sql_can_read_posts!`]). A deleted group is seen by nobody ([`sql_group_live!`]). A literal
/// for `concat!`.
macro_rules! sql_can_see_group {
    ($reads_all:expr) => {
        concat!(
            "(",
            $crate::policy::sql_group_live!(),
            " and ",
            $crate::policy::sql_privacy_shows_group!($reads_all),
            ")"
        )
    };
}
pub(crate) use sql_can_see_group;

/// SQL for `not` [`hidden_by_privacy`]: whether group `g`'s privacy lets the caller see it,
/// deleted or not, where `vm` is their membership row, left-joined, and `$reads_all` whether
/// they read every group (as in [`sql_can_read_posts!`]). Where `g` is left-joined and missing
/// it's null, as before the flag, so the audit log still takes a group that's gone for a hidden
/// one. Only the console and the audit log, which show owners and admins deleted groups, use it
/// directly. A literal for `concat!`.
macro_rules! sql_privacy_shows_group {
    ($reads_all:expr) => {
        concat!(
            "(g.privacy <> 'secret' or vm.user_id is not null or (g.privacy = 'secret' and ",
            $reads_all,
            "))"
        )
    };
}
pub(crate) use sql_privacy_shows_group;

/// SQL for [`moderate_case`] as it answers organisation owners and admins: whether the caller
/// `$viewer` (a parameter, such as `"$1"`) moderates case `mc`, which is any case but one about
/// what they wrote. A literal for `concat!`.
macro_rules! sql_moderates_any_case {
    ($viewer:literal) => {
        concat!("(mc.author_id <> ", $viewer, ")")
    };
}
pub(crate) use sql_moderates_any_case;

/// The group roles that moderate a group: its admins and moderators.
pub fn moderating_role(role: GroupRole) -> bool {
    matches!(role, GroupRole::Admin | GroupRole::Moderator)
}

/// SQL for [`moderating_role`]: whether membership `$member` (a table alias, such as `"gm"`) is
/// one that moderates its group. A literal for `concat!`.
macro_rules! sql_moderating_role {
    ($member:literal) => {
        concat!("(", $member, ".role in ('admin', 'moderator'))")
    };
}
pub(crate) use sql_moderating_role;

/// SQL for [`moderate_case`] as it answers group admins and moderators whose organisation role is
/// member: whether the caller moderates case `mc`, where `gm` is the caller's membership of the
/// case's group and `mg` that group (not while it's deleted). A literal for `concat!`.
macro_rules! sql_moderates_group_case {
    () => {
        concat!(
            "(mc.content_kind <> 'message' and ",
            $crate::policy::sql_moderating_role!("gm"),
            " and mc.author_id <> gm.user_id and mg.deleted_at is null)"
        )
    };
}
pub(crate) use sql_moderates_group_case;

/// SQL for [`required_for`], so the member list, the group page, leaving, removing and every
/// insert of required members agree with the rule: whether group `g`'s requirement covers the
/// person whose ID is `$person` and whose sample flag is `$is_sample` (each a literal: a column or
/// a parameter). A literal for `concat!`.
macro_rules! sql_required_for {
    ($person:literal, $is_sample:literal) => {
        concat!(
            "exists (select 1 from group_requirements rq where rq.group_id = g.id \
               and g.is_sample = ",
            $is_sample,
            " and (rq.scope = 'everyone' or exists (select 1 from group_required_people rp \
               where rp.group_id = g.id and rp.user_id = ",
            $person,
            ")))"
        )
    };
}
pub(crate) use sql_required_for;

/// SQL for [`read_conversation`] and [`see_message`] together, so every list, page, preview and
/// count shows exactly the messages a member sees: whether the caller sees message `msg`, where
/// `m` is the caller's membership row of its conversation, left-joined (null when they aren't a
/// member). A literal for `concat!`.
macro_rules! sql_sees_message {
    () => {
        "(m.user_id is not null and msg.seq > m.history_from)"
    };
}
pub(crate) use sql_sees_message;

/// SQL for [`read_chat_attachment`]: whether the caller may fetch an attachment of message `msg`,
/// where `m` is the caller's membership row of its conversation, left-joined (null when they
/// aren't a member). A literal for `concat!`.
macro_rules! sql_can_read_chat_attachment {
    () => {
        concat!(
            "(",
            $crate::policy::sql_sees_message!(),
            " and msg.deleted_at is null)"
        )
    };
}
pub(crate) use sql_can_read_chat_attachment;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_sql_moderating_roles_are_the_rules() {
        let sql = sql_moderating_role!("m");
        for role in [GroupRole::Admin, GroupRole::Moderator, GroupRole::Member] {
            assert_eq!(
                sql.contains(&format!("'{}'", role.as_str())),
                moderating_role(role),
                "{role:?}"
            );
        }
    }

    const ROLES: [OrgRole; 3] = [OrgRole::Owner, OrgRole::Admin, OrgRole::Member];

    #[test]
    fn imports_change_what_each_status_allows() {
        use ImportScope::*;
        assert_eq!(import_scope(UserStatus::Invited, false), Everything);
        assert_eq!(import_scope(UserStatus::Active, false), Directory);
        assert_eq!(import_scope(UserStatus::Deactivated, false), Nothing);
        for status in [
            UserStatus::Invited,
            UserStatus::Active,
            UserStatus::Deactivated,
        ] {
            assert_eq!(import_scope(status, true), Nothing, "{status:?}");
        }
    }

    #[test]
    fn only_owners_touch_an_invited_admins_invite() {
        use InviteRole::{Admin, Member};
        let pairs = [
            (Member, Member),
            (Member, Admin),
            (Admin, Member),
            (Admin, Admin),
        ];
        let allowed = |actor| -> Vec<(InviteRole, InviteRole)> {
            pairs
                .into_iter()
                .filter(|(from, to)| can_reinvite_as(actor, *from, *to))
                .collect()
        };
        assert_eq!(allowed(OrgRole::Owner), pairs);
        assert_eq!(allowed(OrgRole::Admin), [(Member, Member)]);
        assert_eq!(allowed(OrgRole::Member), []);
    }

    #[test]
    fn everyone_sees_the_directory() {
        let allowed: Vec<OrgRole> = ROLES
            .into_iter()
            .filter(|role| can_see_directory(*role))
            .collect();

        assert_eq!(allowed, ROLES);
    }

    #[test]
    fn everyone_sees_the_org_chart() {
        let allowed: Vec<OrgRole> = ROLES
            .into_iter()
            .filter(|role| can_see_org_chart(*role))
            .collect();

        assert_eq!(allowed, ROLES);
    }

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
    fn only_owners_manage_sample_data() {
        let allowed: Vec<OrgRole> = ROLES
            .into_iter()
            .filter(|role| can_manage_sample_data(*role))
            .collect();

        assert_eq!(allowed, [OrgRole::Owner]);
    }

    #[test]
    fn owners_and_admins_read_the_audit_log() {
        let allowed: Vec<OrgRole> = ROLES
            .into_iter()
            .filter(|role| can_read_audit_log(*role))
            .collect();

        assert_eq!(allowed, [OrgRole::Owner, OrgRole::Admin]);
    }

    #[test]
    fn anyone_who_may_invite_manages_invites() {
        for actor in ROLES {
            let invites_someone =
                can_invite_as(actor, InviteRole::Member) || can_invite_as(actor, InviteRole::Admin);
            assert_eq!(invites_someone, can_manage_invites(actor), "{actor:?}");
        }
    }

    #[test]
    fn everyone_changes_their_own_photo_and_owners_and_admins_remove_others() {
        for actor in ROLES {
            assert!(can_change_own_photo(actor), "{actor:?}");
        }
        let removers: Vec<OrgRole> = ROLES
            .into_iter()
            .filter(|role| can_remove_photo_of(*role))
            .collect();

        assert_eq!(removers, [OrgRole::Owner, OrgRole::Admin]);
    }

    #[test]
    fn owners_and_admins_name_the_organisation_and_give_it_a_logo() {
        let allowed: Vec<OrgRole> = ROLES
            .into_iter()
            .filter(|role| can_manage_organisation(*role))
            .collect();

        assert_eq!(allowed, [OrgRole::Owner, OrgRole::Admin]);
    }

    #[test]
    fn owners_and_admins_see_the_current_deployment() {
        let allowed: Vec<OrgRole> = ROLES
            .into_iter()
            .filter(|role| can_view_deployment(*role))
            .collect();

        assert_eq!(allowed, [OrgRole::Owner, OrgRole::Admin]);
    }

    #[test]
    fn owners_and_admins_manage_people() {
        let allowed: Vec<OrgRole> = ROLES
            .into_iter()
            .filter(|role| can_manage_people(*role))
            .collect();

        assert_eq!(allowed, [OrgRole::Owner, OrgRole::Admin]);
    }

    /// `O`, `A`, `M`: may move someone to owner, admin or member; `.`: may not; `=`: no change,
    /// which the rule allows to whoever manages people.
    fn role_moves(actor: OrgRole, from: OrgRole) -> String {
        ROLES
            .into_iter()
            .map(|to| match (change_org_role(actor, from, to), to) {
                (Ok(()), _) if to == from => '=',
                (Ok(()), OrgRole::Owner) => 'O',
                (Ok(()), OrgRole::Admin) => 'A',
                (Ok(()), OrgRole::Member) => 'M',
                (Err(_), _) => '.',
            })
            .collect()
    }

    #[test]
    fn only_owners_grant_or_remove_the_owner_role() {
        let table: Vec<(OrgRole, [String; 3])> = ROLES
            .into_iter()
            .map(|actor| (actor, ROLES.map(|from| role_moves(actor, from))))
            .collect();

        // For each actor, moves from an owner, an admin and a member, to owner, admin, member.
        assert_eq!(
            table,
            [
                (OrgRole::Owner, ["=AM".into(), "O=M".into(), "OA=".into()]),
                (OrgRole::Admin, ["...".into(), ".=M".into(), ".A=".into()]),
                (OrgRole::Member, ["...".into(), "...".into(), "...".into()]),
            ]
        );
    }

    #[test]
    fn owners_deactivate_anyone_but_themselves_and_admins_everyone_but_owners() {
        let table: Vec<(OrgRole, [bool; 3], [bool; 3])> = ROLES
            .into_iter()
            .map(|actor| {
                (
                    actor,
                    ROLES.map(|target| deactivate_person(actor, target, false).is_ok()),
                    ROLES.map(|target| deactivate_person(actor, target, true).is_ok()),
                )
            })
            .collect();

        // Others, then themselves: an owner, an admin, a member.
        assert_eq!(
            table,
            [
                (OrgRole::Owner, [true, true, true], [false, false, false]),
                (OrgRole::Admin, [false, true, true], [false, false, false]),
                (
                    OrgRole::Member,
                    [false, false, false],
                    [false, false, false]
                ),
            ]
        );
    }

    #[test]
    fn reactivating_follows_deactivating() {
        for actor in ROLES {
            for target in ROLES {
                assert_eq!(
                    reactivate_person(actor, target).is_ok(),
                    deactivate_person(actor, target, false).is_ok(),
                    "{actor:?} reactivating {target:?}"
                );
            }
        }
    }

    #[test]
    fn denials_say_why() {
        assert_eq!(
            deactivate_person(OrgRole::Owner, OrgRole::Member, true),
            Err(Denied::Forbidden(
                "You can't deactivate yourself. Ask another owner or admin."
            ))
        );
        assert_eq!(
            change_org_role(OrgRole::Admin, OrgRole::Member, OrgRole::Owner),
            Err(Denied::Forbidden(
                "Only owners can make someone an owner or change an owner's role."
            ))
        );
        assert_eq!(
            deactivate_person(OrgRole::Admin, OrgRole::Owner, false),
            Err(Denied::Forbidden(
                "Only owners can deactivate or reactivate an owner."
            ))
        );
    }

    #[test]
    fn owners_reset_anyone_and_admins_members_but_nobody_themselves() {
        let table: Vec<(OrgRole, [bool; 3], [bool; 3])> = ROLES
            .into_iter()
            .map(|actor| {
                (
                    actor,
                    ROLES.map(|target| {
                        create_password_reset(actor, target, UserStatus::Active, false).is_ok()
                    }),
                    ROLES.map(|target| {
                        create_password_reset(actor, target, UserStatus::Active, true).is_ok()
                    }),
                )
            })
            .collect();

        // Others, then themselves: an owner, an admin, a member.
        assert_eq!(
            table,
            [
                (OrgRole::Owner, [true, true, true], [false, false, false]),
                (OrgRole::Admin, [false, false, true], [false, false, false]),
                (
                    OrgRole::Member,
                    [false, false, false],
                    [false, false, false]
                ),
            ]
        );
    }

    #[test]
    fn only_active_people_get_reset_links() {
        for actor in ROLES {
            for target in ROLES {
                for status in [UserStatus::Invited, UserStatus::Deactivated] {
                    assert!(
                        create_password_reset(actor, target, status, false).is_err(),
                        "{actor:?} resetting a {status:?} {target:?}"
                    );
                }
            }
        }
        assert_eq!(
            create_password_reset(OrgRole::Owner, OrgRole::Member, UserStatus::Invited, false),
            Err(Denied::Forbidden(
                "This person hasn't joined yet, so they have no password to reset. Get them a \
                 new invite link instead."
            ))
        );
        assert_eq!(
            create_password_reset(
                OrgRole::Owner,
                OrgRole::Member,
                UserStatus::Deactivated,
                false
            ),
            Err(Denied::Forbidden(
                "This person is deactivated. Reactivate them first."
            ))
        );
        assert_eq!(
            create_password_reset(OrgRole::Owner, OrgRole::Owner, UserStatus::Active, true),
            Err(Denied::Forbidden(
                "You can't create a reset link for yourself. Change your password in Settings › \
                 Security instead."
            ))
        );
        assert_eq!(
            create_password_reset(OrgRole::Admin, OrgRole::Admin, UserStatus::Active, false),
            Err(Denied::Forbidden(
                "Only owners can create reset links for admins and owners."
            ))
        );
    }

    #[test]
    fn a_reset_link_works_while_its_issuer_could_still_create_it() {
        use UserStatus::{Active, Deactivated, Invited};
        // Active issuer and person, not the same: others, by role (an owner, an admin, a member).
        let table: Vec<(OrgRole, [bool; 3])> = ROLES
            .into_iter()
            .map(|issuer| {
                (
                    issuer,
                    ROLES
                        .map(|target| password_reset_usable(issuer, Active, target, Active, false)),
                )
            })
            .collect();
        assert_eq!(
            table,
            [
                (OrgRole::Owner, [true, true, true]),
                (OrgRole::Admin, [false, false, true]),
                (OrgRole::Member, [false, false, false]),
            ]
        );
        // Otherwise never: an issuer or person who isn't active, or a link for its own issuer.
        for issuer in ROLES {
            for target in ROLES {
                for (issuer_status, target_status, is_self) in [
                    (Deactivated, Active, false),
                    (Invited, Active, false),
                    (Active, Deactivated, false),
                    (Active, Invited, false),
                    (Active, Active, true),
                ] {
                    assert!(
                        !password_reset_usable(
                            issuer,
                            issuer_status,
                            target,
                            target_status,
                            is_self
                        ),
                        "{issuer:?} ({issuer_status:?}) for {target:?} ({target_status:?}), \
                         self: {is_self}"
                    );
                }
            }
        }
    }

    #[test]
    fn a_reset_link_carries_its_issuers_authority() {
        for issuer in ROLES {
            for target in ROLES {
                assert_eq!(
                    password_reset_carries_authority(issuer, target),
                    create_password_reset(issuer, target, UserStatus::Active, false).is_ok(),
                    "{issuer:?}'s link for {target:?}"
                );
            }
        }
    }

    #[test]
    fn the_organisation_keeps_an_owner() {
        use OrgRole::{Admin, Member, Owner};
        // Losing an owner needs another one.
        assert_eq!(keep_an_owner(Owner, Some(Admin), 0), Err(Denied::LastOwner));
        assert_eq!(
            keep_an_owner(Owner, Some(Member), 0),
            Err(Denied::LastOwner)
        );
        assert_eq!(keep_an_owner(Owner, None, 0), Err(Denied::LastOwner));
        assert_eq!(keep_an_owner(Owner, Some(Member), 1), Ok(()));
        assert_eq!(keep_an_owner(Owner, None, 2), Ok(()));
        // Nothing else loses one.
        assert_eq!(keep_an_owner(Owner, Some(Owner), 0), Ok(()));
        assert_eq!(keep_an_owner(Admin, Some(Owner), 0), Ok(()));
        assert_eq!(keep_an_owner(Admin, None, 0), Ok(()));
        assert_eq!(keep_an_owner(Member, Some(Admin), 0), Ok(()));
    }
}

#[cfg(test)]
mod group_tests {
    //! Each rule is checked in every combination of privacy, archived, the company group,
    //! posting mode, group role and organisation role. Tables have one row per kind of group and
    //! one letter per group role (admin, moderator, member, not a member):
    //! `Y` allowed, `N` not found (404), `F` forbidden (403), `A` group archived (409),
    //! `C` company group (409), `X` poll closed (409), `E` announcement ended (409).

    use super::*;

    const EVERYONE: [OrgRole; 3] = [OrgRole::Owner, OrgRole::Admin, OrgRole::Member];
    const ORG_ADMINS: [OrgRole; 2] = [OrgRole::Owner, OrgRole::Admin];
    const ANY_POSTING: [GroupPosting; 2] = [GroupPosting::Members, GroupPosting::Admins];
    const GROUP_ROLES: [Option<GroupRole>; 4] = [
        Some(GroupRole::Admin),
        Some(GroupRole::Moderator),
        Some(GroupRole::Member),
        None,
    ];
    /// The table rows, in order. The company group is always open; an archived company group
    /// can't exist (the schema forbids it), but the rules still answer for it.
    const KINDS: [&str; 8] = [
        "open",
        "open archived",
        "closed",
        "closed archived",
        "secret",
        "secret archived",
        "company",
        "company archived",
    ];

    type Table<'a> = [(&'a str, &'a str); 8];

    fn letter(decision: Decision) -> char {
        match decision {
            Ok(()) => 'Y',
            Err(Denied::NotFound) => 'N',
            Err(Denied::Forbidden(_)) => 'F',
            Err(Denied::Archived) => 'A',
            Err(Denied::CompanyGroup(_)) => 'C',
            Err(Denied::LastAdmin) => 'L',
            Err(Denied::PrivacyWidening) => 'W',
            Err(Denied::PinLimit) => 'P',
            Err(Denied::PollClosed) => 'X',
            Err(Denied::AnnouncementEnded) => 'E',
            Err(Denied::AnnouncementLimit) => 'M',
            Err(Denied::LastOwner) => 'O',
            Err(Denied::SavedLimit) => 'S',
            Err(Denied::RequiredGroup(_)) => 'R',
        }
    }

    fn group(kind: &str, posting: GroupPosting) -> GroupFacts {
        let (kind, archived) = match kind.split_once(' ') {
            Some((kind, "archived")) => (kind, true),
            None => (kind, false),
            _ => panic!("unknown kind of group {kind:?}"),
        };
        let (privacy, is_company) = match kind {
            "open" => (GroupPrivacy::Open, false),
            "closed" => (GroupPrivacy::Closed, false),
            "secret" => (GroupPrivacy::Secret, false),
            "company" => (GroupPrivacy::Open, true),
            _ => panic!("unknown kind of group {kind:?}"),
        };
        GroupFacts {
            privacy,
            posting,
            is_company,
            archived,
            deleted: false,
        }
    }

    /// Checks `rule` against `table` for every posting mode in `postings` and organisation role
    /// in `org_roles`.
    fn check(
        rule: impl Fn(&GroupFacts, &Actor) -> Decision,
        postings: &[GroupPosting],
        org_roles: &[OrgRole],
        table: Table,
    ) {
        let kinds: Vec<&str> = table.iter().map(|(kind, _)| *kind).collect();
        assert_eq!(
            kinds, KINDS,
            "the table covers every kind of group, in order"
        );
        for (kind, expected) in table {
            let expected: String = expected.split_whitespace().collect();
            for &posting in postings {
                for &org_role in org_roles {
                    let actual: String = GROUP_ROLES
                        .iter()
                        .map(|&group_role| {
                            letter(rule(
                                &group(kind, posting),
                                &Actor {
                                    org_role,
                                    group_role,
                                },
                            ))
                        })
                        .collect();
                    assert_eq!(
                        actual, expected,
                        "{kind} group, posting {posting:?}, org {org_role:?}"
                    );
                }
            }
        }
    }

    #[test]
    fn only_owners_and_admins_read_every_group() {
        let readers: Vec<OrgRole> = EVERYONE
            .into_iter()
            .filter(|role| reads_every_group(*role))
            .collect();

        assert_eq!(readers, ORG_ADMINS);
    }

    #[test]
    fn only_joining_a_secret_group_as_an_org_admin_is_told_to_its_members() {
        // Whether a join is by an owner or admin at all is `joins_as_org_admin`'s question.
        let told: Vec<&str> = KINDS
            .into_iter()
            .filter(|kind| org_admin_join_is_told(&group(kind, GroupPosting::Members)))
            .collect();

        assert_eq!(told, ["secret", "secret archived"]);
    }

    #[test]
    fn every_active_person_creates_groups() {
        let answers: Vec<char> = EVERYONE
            .into_iter()
            .map(|role| letter(create_group(role)))
            .collect();

        assert_eq!(answers, ['Y', 'Y', 'Y']);
    }

    #[test]
    fn people_cancel_their_requests_while_they_can_see_the_group() {
        check(
            cancel_request,
            &ANY_POSTING,
            &[OrgRole::Member],
            [
                ("open", "Y Y Y Y"),
                ("open archived", "Y Y Y Y"),
                ("closed", "Y Y Y Y"),
                ("closed archived", "Y Y Y Y"),
                ("secret", "Y Y Y N"),
                ("secret archived", "Y Y Y N"),
                ("company", "Y Y Y Y"),
                ("company archived", "Y Y Y Y"),
            ],
        );
        check(
            cancel_request,
            &ANY_POSTING,
            &ORG_ADMINS,
            [
                ("open", "Y Y Y Y"),
                ("open archived", "Y Y Y Y"),
                ("closed", "Y Y Y Y"),
                ("closed archived", "Y Y Y Y"),
                ("secret", "Y Y Y Y"),
                ("secret archived", "Y Y Y Y"),
                ("company", "Y Y Y Y"),
                ("company archived", "Y Y Y Y"),
            ],
        );
    }

    #[test]
    fn secret_groups_are_visible_to_members_and_org_admins() {
        check(
            see_group,
            &ANY_POSTING,
            &[OrgRole::Member],
            [
                // admin moderator member non-member
                ("open", "Y Y Y Y"),
                ("open archived", "Y Y Y Y"),
                ("closed", "Y Y Y Y"),
                ("closed archived", "Y Y Y Y"),
                ("secret", "Y Y Y N"),
                ("secret archived", "Y Y Y N"),
                ("company", "Y Y Y Y"),
                ("company archived", "Y Y Y Y"),
            ],
        );
        check(
            see_group,
            &ANY_POSTING,
            &ORG_ADMINS,
            [
                // admin moderator member non-member
                ("open", "Y Y Y Y"),
                ("open archived", "Y Y Y Y"),
                ("closed", "Y Y Y Y"),
                ("closed archived", "Y Y Y Y"),
                ("secret", "Y Y Y Y"),
                ("secret archived", "Y Y Y Y"),
                ("company", "Y Y Y Y"),
                ("company archived", "Y Y Y Y"),
            ],
        );
    }

    #[test]
    fn open_groups_are_read_by_everyone_others_by_members_and_org_admins() {
        check(
            read_posts,
            &ANY_POSTING,
            &[OrgRole::Member],
            [
                ("open", "Y Y Y Y"),
                ("open archived", "Y Y Y Y"),
                ("closed", "Y Y Y F"),
                ("closed archived", "Y Y Y F"),
                ("secret", "Y Y Y N"),
                ("secret archived", "Y Y Y N"),
                ("company", "Y Y Y Y"),
                ("company archived", "Y Y Y Y"),
            ],
        );
        check(
            read_posts,
            &ANY_POSTING,
            &ORG_ADMINS,
            [
                ("open", "Y Y Y Y"),
                ("open archived", "Y Y Y Y"),
                ("closed", "Y Y Y Y"),
                ("closed archived", "Y Y Y Y"),
                ("secret", "Y Y Y Y"),
                ("secret archived", "Y Y Y Y"),
                ("company", "Y Y Y Y"),
                ("company archived", "Y Y Y Y"),
            ],
        );
    }

    #[test]
    fn realtime_events_reach_exactly_those_who_read_the_posts() {
        // `N` here is "receives nothing", whatever REST would answer.
        check(
            |group, actor| {
                if receive_group_events(group, actor) {
                    Ok(())
                } else {
                    Err(Denied::NotFound)
                }
            },
            &ANY_POSTING,
            &[OrgRole::Member],
            [
                ("open", "Y Y Y Y"),
                ("open archived", "Y Y Y Y"),
                ("closed", "Y Y Y N"),
                ("closed archived", "Y Y Y N"),
                ("secret", "Y Y Y N"),
                ("secret archived", "Y Y Y N"),
                ("company", "Y Y Y Y"),
                ("company archived", "Y Y Y Y"),
            ],
        );
        check(
            |group, actor| {
                if receive_group_events(group, actor) {
                    Ok(())
                } else {
                    Err(Denied::NotFound)
                }
            },
            &ANY_POSTING,
            &ORG_ADMINS,
            [
                ("open", "Y Y Y Y"),
                ("open archived", "Y Y Y Y"),
                ("closed", "Y Y Y Y"),
                ("closed archived", "Y Y Y Y"),
                ("secret", "Y Y Y Y"),
                ("secret archived", "Y Y Y Y"),
                ("company", "Y Y Y Y"),
                ("company archived", "Y Y Y Y"),
            ],
        );
        for kind in KINDS {
            for posting in ANY_POSTING {
                for org_role in EVERYONE {
                    for group_role in GROUP_ROLES {
                        let (group, actor) = (
                            group(kind, posting),
                            Actor {
                                org_role,
                                group_role,
                            },
                        );
                        assert_eq!(
                            receive_group_events(&group, &actor),
                            read_posts(&group, &actor).is_ok(),
                            "{kind}, {posting:?}, {org_role:?}, {group_role:?}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn group_admins_edit_settings() {
        check(
            edit_group,
            &ANY_POSTING,
            &[OrgRole::Member],
            [
                ("open", "Y F F F"),
                ("open archived", "Y F F F"),
                ("closed", "Y F F F"),
                ("closed archived", "Y F F F"),
                ("secret", "Y F F N"),
                ("secret archived", "Y F F N"),
                ("company", "Y F F F"),
                ("company archived", "Y F F F"),
            ],
        );
        check(
            edit_group,
            &ANY_POSTING,
            &ORG_ADMINS,
            [
                ("open", "Y F F F"),
                ("open archived", "Y F F F"),
                ("closed", "Y F F F"),
                ("closed archived", "Y F F F"),
                ("secret", "Y F F F"),
                ("secret archived", "Y F F F"),
                ("company", "Y F F F"),
                ("company archived", "Y F F F"),
            ],
        );
    }

    #[test]
    fn org_owners_and_admins_archive_visible_groups_as_oversight() {
        check(
            archive,
            &ANY_POSTING,
            &[OrgRole::Member],
            [
                ("open", "Y F F F"),
                ("open archived", "Y F F F"),
                ("closed", "Y F F F"),
                ("closed archived", "Y F F F"),
                ("secret", "Y F F N"),
                ("secret archived", "Y F F N"),
                ("company", "C F F F"),
                ("company archived", "C F F F"),
            ],
        );
        check(
            archive,
            &ANY_POSTING,
            &ORG_ADMINS,
            [
                ("open", "Y Y Y Y"),
                ("open archived", "Y Y Y Y"),
                ("closed", "Y Y Y Y"),
                ("closed archived", "Y Y Y Y"),
                ("secret", "Y Y Y Y"),
                ("secret archived", "Y Y Y Y"),
                ("company", "C C C C"),
                ("company archived", "C C C C"),
            ],
        );
    }

    #[test]
    fn whoever_may_archive_may_unarchive() {
        check(
            unarchive,
            &ANY_POSTING,
            &[OrgRole::Member],
            [
                ("open", "Y F F F"),
                ("open archived", "Y F F F"),
                ("closed", "Y F F F"),
                ("closed archived", "Y F F F"),
                ("secret", "Y F F N"),
                ("secret archived", "Y F F N"),
                ("company", "Y F F F"),
                ("company archived", "Y F F F"),
            ],
        );
        check(
            unarchive,
            &ANY_POSTING,
            &ORG_ADMINS,
            [
                ("open", "Y Y Y Y"),
                ("open archived", "Y Y Y Y"),
                ("closed", "Y Y Y Y"),
                ("closed archived", "Y Y Y Y"),
                ("secret", "Y Y Y Y"),
                ("secret archived", "Y Y Y Y"),
                ("company", "Y Y Y Y"),
                ("company archived", "Y Y Y Y"),
            ],
        );
    }

    #[test]
    fn non_members_join_open_groups_and_org_owners_and_admins_closed_and_secret_ones() {
        check(
            join,
            &ANY_POSTING,
            &[OrgRole::Member],
            [
                ("open", "F F F Y"),
                ("open archived", "F F F A"),
                ("closed", "F F F F"),
                ("closed archived", "F F F F"),
                ("secret", "F F F N"),
                ("secret archived", "F F F N"),
                ("company", "F F F Y"),
                ("company archived", "F F F A"),
            ],
        );
        // Without asking, but secret groups stay hidden and archived ones shut.
        check(
            join,
            &ANY_POSTING,
            &ORG_ADMINS,
            [
                ("open", "F F F Y"),
                ("open archived", "F F F A"),
                ("closed", "F F F Y"),
                ("closed archived", "F F F A"),
                ("secret", "F F F Y"),
                ("secret archived", "F F F A"),
                ("company", "F F F Y"),
                ("company archived", "F F F A"),
            ],
        );
    }

    #[test]
    fn non_members_ask_to_join_closed_groups_but_org_owners_and_admins_join_them() {
        check(
            request_to_join,
            &ANY_POSTING,
            &[OrgRole::Member],
            [
                ("open", "F F F F"),
                ("open archived", "F F F F"),
                ("closed", "F F F Y"),
                ("closed archived", "F F F A"),
                ("secret", "F F F N"),
                ("secret archived", "F F F N"),
                ("company", "F F F F"),
                ("company archived", "F F F F"),
            ],
        );
        check(
            request_to_join,
            &ANY_POSTING,
            &ORG_ADMINS,
            [
                ("open", "F F F F"),
                ("open archived", "F F F F"),
                ("closed", "F F F F"),
                ("closed archived", "F F F F"),
                ("secret", "F F F F"),
                ("secret archived", "F F F F"),
                ("company", "F F F F"),
                ("company archived", "F F F F"),
            ],
        );
    }

    #[test]
    fn org_owners_and_admins_outside_closed_and_secret_groups_join_them_as_org_admins() {
        // Whether they may join at all is `join`'s answer: not when the group is archived.
        let joins_as_org_admin = |g: &GroupFacts, a: &Actor| {
            allow_if(
                joins_as_org_admin(g, a),
                "they'd join or ask as anyone does",
            )
        };
        check(
            joins_as_org_admin,
            &ANY_POSTING,
            &[OrgRole::Member],
            [
                ("open", "F F F F"),
                ("open archived", "F F F F"),
                ("closed", "F F F F"),
                ("closed archived", "F F F F"),
                ("secret", "F F F F"),
                ("secret archived", "F F F F"),
                ("company", "F F F F"),
                ("company archived", "F F F F"),
            ],
        );
        check(
            joins_as_org_admin,
            &ANY_POSTING,
            &ORG_ADMINS,
            [
                ("open", "F F F F"),
                ("open archived", "F F F F"),
                ("closed", "F F F Y"),
                ("closed archived", "F F F Y"),
                ("secret", "F F F Y"),
                ("secret archived", "F F F Y"),
                ("company", "F F F F"),
                ("company archived", "F F F F"),
            ],
        );
    }

    #[test]
    fn nobody_is_offered_both_joining_and_asking() {
        for kind in KINDS {
            for posting in ANY_POSTING {
                for org_role in EVERYONE {
                    for group_role in GROUP_ROLES {
                        let facts = group(kind, posting);
                        let actor = Actor {
                            org_role,
                            group_role,
                        };
                        assert!(
                            join(&facts, &actor).is_err()
                                || request_to_join(&facts, &actor).is_err(),
                            "{kind} group, posting {posting:?}, org {org_role:?}, {group_role:?}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn admins_and_moderators_manage_members() {
        check(
            manage_members,
            &ANY_POSTING,
            &[OrgRole::Member],
            [
                ("open", "Y Y F F"),
                ("open archived", "Y Y F F"),
                ("closed", "Y Y F F"),
                ("closed archived", "Y Y F F"),
                ("secret", "Y Y F N"),
                ("secret archived", "Y Y F N"),
                ("company", "Y Y F F"),
                ("company archived", "Y Y F F"),
            ],
        );
        check(
            manage_members,
            &ANY_POSTING,
            &ORG_ADMINS,
            [
                ("open", "Y Y F F"),
                ("open archived", "Y Y F F"),
                ("closed", "Y Y F F"),
                ("closed archived", "Y Y F F"),
                ("secret", "Y Y F F"),
                ("secret archived", "Y Y F F"),
                ("company", "Y Y F F"),
                ("company archived", "Y Y F F"),
            ],
        );
    }

    #[test]
    fn admins_change_roles_except_in_the_company_group() {
        check(
            change_roles,
            &ANY_POSTING,
            &[OrgRole::Member],
            [
                ("open", "Y F F F"),
                ("open archived", "Y F F F"),
                ("closed", "Y F F F"),
                ("closed archived", "Y F F F"),
                ("secret", "Y F F N"),
                ("secret archived", "Y F F N"),
                ("company", "C F F F"),
                ("company archived", "C F F F"),
            ],
        );
        check(
            change_roles,
            &ANY_POSTING,
            &ORG_ADMINS,
            [
                ("open", "Y F F F"),
                ("open archived", "Y F F F"),
                ("closed", "Y F F F"),
                ("closed archived", "Y F F F"),
                ("secret", "Y F F F"),
                ("secret archived", "Y F F F"),
                ("company", "C F F F"),
                ("company archived", "C F F F"),
            ],
        );
    }

    #[test]
    fn moderators_remove_members_only() {
        let removing = |target| move |g: &GroupFacts, a: &Actor| remove_member(g, a, target);
        check(
            removing(GroupRole::Member),
            &ANY_POSTING,
            &[OrgRole::Member],
            [
                ("open", "Y Y F F"),
                ("open archived", "Y Y F F"),
                ("closed", "Y Y F F"),
                ("closed archived", "Y Y F F"),
                ("secret", "Y Y F N"),
                ("secret archived", "Y Y F N"),
                ("company", "C C F F"),
                ("company archived", "C C F F"),
            ],
        );
        check(
            removing(GroupRole::Member),
            &ANY_POSTING,
            &ORG_ADMINS,
            [
                ("open", "Y Y F F"),
                ("open archived", "Y Y F F"),
                ("closed", "Y Y F F"),
                ("closed archived", "Y Y F F"),
                ("secret", "Y Y F F"),
                ("secret archived", "Y Y F F"),
                ("company", "C C F F"),
                ("company archived", "C C F F"),
            ],
        );
        for target in [GroupRole::Moderator, GroupRole::Admin] {
            check(
                removing(target),
                &ANY_POSTING,
                &[OrgRole::Member],
                [
                    ("open", "Y F F F"),
                    ("open archived", "Y F F F"),
                    ("closed", "Y F F F"),
                    ("closed archived", "Y F F F"),
                    ("secret", "Y F F N"),
                    ("secret archived", "Y F F N"),
                    ("company", "C F F F"),
                    ("company archived", "C F F F"),
                ],
            );
            check(
                removing(target),
                &ANY_POSTING,
                &ORG_ADMINS,
                [
                    ("open", "Y F F F"),
                    ("open archived", "Y F F F"),
                    ("closed", "Y F F F"),
                    ("closed archived", "Y F F F"),
                    ("secret", "Y F F F"),
                    ("secret archived", "Y F F F"),
                    ("company", "C F F F"),
                    ("company archived", "C F F F"),
                ],
            );
        }
    }

    #[test]
    fn members_leave_any_group_but_the_company_group() {
        check(
            leave,
            &ANY_POSTING,
            &EVERYONE,
            [
                ("open", "Y Y Y N"),
                ("open archived", "Y Y Y N"),
                ("closed", "Y Y Y N"),
                ("closed archived", "Y Y Y N"),
                ("secret", "Y Y Y N"),
                ("secret archived", "Y Y Y N"),
                ("company", "C C C N"),
                ("company archived", "C C C N"),
            ],
        );
    }

    #[test]
    fn members_post_unless_the_group_is_archived() {
        check(
            post,
            &[GroupPosting::Members],
            &[OrgRole::Member],
            [
                ("open", "Y Y Y F"),
                ("open archived", "A A A F"),
                ("closed", "Y Y Y F"),
                ("closed archived", "A A A F"),
                ("secret", "Y Y Y N"),
                ("secret archived", "A A A N"),
                ("company", "Y Y Y F"),
                ("company archived", "A A A F"),
            ],
        );
        check(
            post,
            &[GroupPosting::Members],
            &ORG_ADMINS,
            [
                ("open", "Y Y Y F"),
                ("open archived", "A A A F"),
                ("closed", "Y Y Y F"),
                ("closed archived", "A A A F"),
                ("secret", "Y Y Y F"),
                ("secret archived", "A A A F"),
                ("company", "Y Y Y F"),
                ("company archived", "A A A F"),
            ],
        );
    }

    #[test]
    fn admins_and_moderators_post_when_posting_is_limited_to_them() {
        check(
            post,
            &[GroupPosting::Admins],
            &[OrgRole::Member],
            [
                ("open", "Y Y F F"),
                ("open archived", "A A F F"),
                ("closed", "Y Y F F"),
                ("closed archived", "A A F F"),
                ("secret", "Y Y F N"),
                ("secret archived", "A A F N"),
                ("company", "Y Y F F"),
                ("company archived", "A A F F"),
            ],
        );
        check(
            post,
            &[GroupPosting::Admins],
            &ORG_ADMINS,
            [
                ("open", "Y Y F F"),
                ("open archived", "A A F F"),
                ("closed", "Y Y F F"),
                ("closed archived", "A A F F"),
                ("secret", "Y Y F F"),
                ("secret archived", "A A F F"),
                ("company", "Y Y F F"),
                ("company archived", "A A F F"),
            ],
        );
    }

    #[test]
    fn authors_edit_posts_they_can_read_in_groups_that_are_not_archived() {
        check(
            |g, a| edit_post(g, a, true),
            &ANY_POSTING,
            &[OrgRole::Member],
            [
                ("open", "Y Y Y Y"),
                ("open archived", "A A A A"),
                ("closed", "Y Y Y F"),
                ("closed archived", "A A A F"),
                ("secret", "Y Y Y N"),
                ("secret archived", "A A A N"),
                ("company", "Y Y Y Y"),
                ("company archived", "A A A A"),
            ],
        );
        // An owner's or admin's own post in a group they've left: they still read it.
        check(
            |g, a| edit_post(g, a, true),
            &ANY_POSTING,
            &ORG_ADMINS,
            [
                ("open", "Y Y Y Y"),
                ("open archived", "A A A A"),
                ("closed", "Y Y Y Y"),
                ("closed archived", "A A A A"),
                ("secret", "Y Y Y Y"),
                ("secret archived", "A A A A"),
                ("company", "Y Y Y Y"),
                ("company archived", "A A A A"),
            ],
        );
        check(
            |g, a| edit_post(g, a, false),
            &ANY_POSTING,
            &[OrgRole::Member],
            [
                ("open", "F F F F"),
                ("open archived", "F F F F"),
                ("closed", "F F F F"),
                ("closed archived", "F F F F"),
                ("secret", "F F F N"),
                ("secret archived", "F F F N"),
                ("company", "F F F F"),
                ("company archived", "F F F F"),
            ],
        );
        check(
            |g, a| edit_post(g, a, false),
            &ANY_POSTING,
            &ORG_ADMINS,
            [
                ("open", "F F F F"),
                ("open archived", "F F F F"),
                ("closed", "F F F F"),
                ("closed archived", "F F F F"),
                ("secret", "F F F F"),
                ("secret archived", "F F F F"),
                ("company", "F F F F"),
                ("company archived", "F F F F"),
            ],
        );
    }

    #[test]
    fn authors_delete_their_posts_while_they_can_see_the_group() {
        // Even after leaving a closed group, whose posts they can no longer read.
        check(
            |g, a| delete_post(g, a, true),
            &ANY_POSTING,
            &[OrgRole::Member],
            [
                ("open", "Y Y Y Y"),
                ("open archived", "Y Y Y Y"),
                ("closed", "Y Y Y Y"),
                ("closed archived", "Y Y Y Y"),
                ("secret", "Y Y Y N"),
                ("secret archived", "Y Y Y N"),
                ("company", "Y Y Y Y"),
                ("company archived", "Y Y Y Y"),
            ],
        );
        check(
            |g, a| delete_post(g, a, true),
            &ANY_POSTING,
            &ORG_ADMINS,
            [
                ("open", "Y Y Y Y"),
                ("open archived", "Y Y Y Y"),
                ("closed", "Y Y Y Y"),
                ("closed archived", "Y Y Y Y"),
                ("secret", "Y Y Y Y"),
                ("secret archived", "Y Y Y Y"),
                ("company", "Y Y Y Y"),
                ("company archived", "Y Y Y Y"),
            ],
        );
    }

    #[test]
    fn admins_and_moderators_delete_others_posts() {
        check(
            |g, a| delete_post(g, a, false),
            &ANY_POSTING,
            &[OrgRole::Member],
            [
                ("open", "Y Y F F"),
                ("open archived", "Y Y F F"),
                ("closed", "Y Y F F"),
                ("closed archived", "Y Y F F"),
                ("secret", "Y Y F N"),
                ("secret archived", "Y Y F N"),
                ("company", "Y Y F F"),
                ("company archived", "Y Y F F"),
            ],
        );
        check(
            |g, a| delete_post(g, a, false),
            &ANY_POSTING,
            &ORG_ADMINS,
            [
                ("open", "Y Y F F"),
                ("open archived", "Y Y F F"),
                ("closed", "Y Y F F"),
                ("closed archived", "Y Y F F"),
                ("secret", "Y Y F F"),
                ("secret archived", "Y Y F F"),
                ("company", "Y Y F F"),
                ("company archived", "Y Y F F"),
            ],
        );
    }

    #[test]
    fn admins_and_moderators_pin_posts() {
        check(
            pin_post,
            &ANY_POSTING,
            &[OrgRole::Member],
            [
                ("open", "Y Y F F"),
                ("open archived", "Y Y F F"),
                ("closed", "Y Y F F"),
                ("closed archived", "Y Y F F"),
                ("secret", "Y Y F N"),
                ("secret archived", "Y Y F N"),
                ("company", "Y Y F F"),
                ("company archived", "Y Y F F"),
            ],
        );
        check(
            pin_post,
            &ANY_POSTING,
            &ORG_ADMINS,
            [
                ("open", "Y Y F F"),
                ("open archived", "Y Y F F"),
                ("closed", "Y Y F F"),
                ("closed archived", "Y Y F F"),
                ("secret", "Y Y F F"),
                ("secret archived", "Y Y F F"),
                ("company", "Y Y F F"),
                ("company archived", "Y Y F F"),
            ],
        );
    }

    #[test]
    fn privacy_can_widen_only_while_there_are_no_posts() {
        use GroupPrivacy::{Closed, Open, Secret};
        let admin = Actor {
            org_role: OrgRole::Member,
            group_role: Some(GroupRole::Admin),
        };
        let change = |from: GroupPrivacy, to, has_posts| {
            let group = GroupFacts {
                privacy: from,
                posting: GroupPosting::Members,
                is_company: false,
                archived: false,
                deleted: false,
            };
            letter(change_privacy(&group, &admin, to, has_posts))
        };
        // (from, to, without posts, with posts)
        let table = [
            (Open, Open, 'Y', 'Y'),
            (Open, Closed, 'Y', 'Y'),
            (Open, Secret, 'Y', 'Y'),
            (Closed, Open, 'Y', 'W'),
            (Closed, Closed, 'Y', 'Y'),
            (Closed, Secret, 'Y', 'Y'),
            (Secret, Open, 'Y', 'W'),
            (Secret, Closed, 'Y', 'W'),
            (Secret, Secret, 'Y', 'Y'),
        ];
        for (from, to, without_posts, with_posts) in table {
            assert_eq!(change(from, to, false), without_posts, "{from:?} to {to:?}");
            assert_eq!(
                change(from, to, true),
                with_posts,
                "{from:?} to {to:?} with posts"
            );
        }
    }

    #[test]
    fn the_company_group_stays_open() {
        let company = group("company", GroupPosting::Admins);
        let admin = Actor {
            org_role: OrgRole::Owner,
            group_role: Some(GroupRole::Admin),
        };
        for has_posts in [false, true] {
            assert_eq!(
                letter(change_privacy(
                    &company,
                    &admin,
                    GroupPrivacy::Open,
                    has_posts
                )),
                'Y'
            );
            for to in [GroupPrivacy::Closed, GroupPrivacy::Secret] {
                assert_eq!(letter(change_privacy(&company, &admin, to, has_posts)), 'C');
            }
        }
    }

    #[test]
    fn privacy_changes_need_the_right_to_edit_the_group() {
        for to in [
            GroupPrivacy::Open,
            GroupPrivacy::Closed,
            GroupPrivacy::Secret,
        ] {
            check(
                |g, a| match change_privacy(g, a, to, false) {
                    // Allowed changes to a company group are refused for being the company
                    // group; only the permission matters here.
                    Err(Denied::CompanyGroup(_)) => Ok(()),
                    decision => decision,
                },
                &ANY_POSTING,
                &[OrgRole::Member],
                [
                    ("open", "Y F F F"),
                    ("open archived", "Y F F F"),
                    ("closed", "Y F F F"),
                    ("closed archived", "Y F F F"),
                    ("secret", "Y F F N"),
                    ("secret archived", "Y F F N"),
                    ("company", "Y F F F"),
                    ("company archived", "Y F F F"),
                ],
            );
            check(
                |g, a| match change_privacy(g, a, to, false) {
                    // Allowed changes to a company group are refused for being the company
                    // group; only the permission matters here.
                    Err(Denied::CompanyGroup(_)) => Ok(()),
                    decision => decision,
                },
                &ANY_POSTING,
                &ORG_ADMINS,
                [
                    ("open", "Y F F F"),
                    ("open archived", "Y F F F"),
                    ("closed", "Y F F F"),
                    ("closed archived", "Y F F F"),
                    ("secret", "Y F F F"),
                    ("secret archived", "Y F F F"),
                    ("company", "Y F F F"),
                    ("company archived", "Y F F F"),
                ],
            );
        }
    }

    // Groups oversight (Fomalhaut).

    #[test]
    fn owners_and_admins_oversee_groups() {
        let allowed: Vec<OrgRole> = EVERYONE
            .into_iter()
            .filter(|role| can_oversee_groups(*role))
            .collect();

        assert_eq!(allowed, ORG_ADMINS);
    }

    #[test]
    fn every_overseer_reads_every_group() {
        // The console names every group and lets every action work on secret groups because
        // nobody oversees groups without reading them all: the hidden rows this allowed to go
        // would be needed again for anyone who did.
        for role in EVERYONE {
            assert!(
                !can_oversee_groups(role) || reads_every_group(role),
                "{role:?} oversees groups without reading every group"
            );
        }
    }

    #[test]
    fn members_appoint_nobody_from_the_console() {
        check(
            appoint_group_admin,
            &ANY_POSTING,
            &[OrgRole::Member],
            [
                ("open", "F F F F"),
                ("open archived", "F F F F"),
                ("closed", "F F F F"),
                ("closed archived", "F F F F"),
                ("secret", "F F F F"),
                ("secret archived", "F F F F"),
                ("company", "F F F F"),
                ("company archived", "F F F F"),
            ],
        );
    }

    #[test]
    fn org_admins_appoint_a_new_admin_in_any_group_secret_ones_included() {
        // By name, or left to Beacon without an active admin: which one the request may use is
        // its own question, not a permission.
        check(
            appoint_group_admin,
            &ANY_POSTING,
            &ORG_ADMINS,
            [
                ("open", "Y Y Y Y"),
                ("open archived", "Y Y Y Y"),
                ("closed", "Y Y Y Y"),
                ("closed archived", "Y Y Y Y"),
                ("secret", "Y Y Y Y"),
                ("secret archived", "Y Y Y Y"),
                ("company", "C C C C"),
                ("company archived", "C C C C"),
            ],
        );
    }

    /// A rule about a group, its other arguments fixed.
    type Rule = Box<dyn Fn(&GroupFacts, &Actor) -> Decision>;

    /// Every rule that takes a group, with each combination of its other arguments, labelled.
    /// The console's delete and restore rules aren't here: they look at deleted groups on
    /// purpose. [`joins_as_org_admin`] isn't either: it only qualifies [`join`].
    fn group_rules() -> Vec<(String, Rule)> {
        let mut rules: Vec<(String, Rule)> = Vec::new();
        let mut add = |label: String, rule: Rule| rules.push((label, rule));
        let bools = [false, true];
        let privacies = [
            GroupPrivacy::Open,
            GroupPrivacy::Closed,
            GroupPrivacy::Secret,
        ];
        add("see_group".into(), Box::new(see_group));
        add("read_posts".into(), Box::new(read_posts));
        add(
            "receive_group_events".into(),
            Box::new(|g, a| yes_or_no(receive_group_events(g, a))),
        );
        add("edit_group".into(), Box::new(edit_group));
        for to in privacies {
            for has_posts in bools {
                add(
                    format!("change_privacy {to:?} {has_posts}"),
                    Box::new(move |g, a| change_privacy(g, a, to, has_posts)),
                );
                add(
                    format!("oversee_privacy {to:?} {has_posts}"),
                    Box::new(move |g, a| oversee_privacy(g, a, to, has_posts)),
                );
            }
        }
        add("appoint_group_admin".into(), Box::new(appoint_group_admin));
        add("archive".into(), Box::new(archive));
        add("unarchive".into(), Box::new(unarchive));
        add("join".into(), Box::new(join));
        add("request_to_join".into(), Box::new(request_to_join));
        add("cancel_request".into(), Box::new(cancel_request));
        add("manage_members".into(), Box::new(manage_members));
        add("change_roles".into(), Box::new(change_roles));
        for target in [GroupRole::Admin, GroupRole::Moderator, GroupRole::Member] {
            add(
                format!("remove_member {target:?}"),
                Box::new(move |g, a| remove_member(g, a, target)),
            );
        }
        add("leave".into(), Box::new(leave));
        add("post".into(), Box::new(post));
        add("pin_post".into(), Box::new(pin_post));
        add("read_engagement".into(), Box::new(read_engagement));
        add("comment".into(), Box::new(comment));
        add("react".into(), Box::new(react));
        add("track_post".into(), Box::new(track_post));
        add("manage_announcement".into(), Box::new(manage_announcement));
        add(
            "show_group_notification".into(),
            Box::new(|g, a| yes_or_no(show_group_notification(g, a))),
        );
        add("require_group".into(), Box::new(require_group));
        add("stop_requiring".into(), Box::new(stop_requiring));
        for flag in bools {
            add(
                format!("edit_post {flag}"),
                Box::new(move |g, a| edit_post(g, a, flag)),
            );
            add(
                format!("delete_post {flag}"),
                Box::new(move |g, a| delete_post(g, a, flag)),
            );
            add(
                format!("edit_comment {flag}"),
                Box::new(move |g, a| edit_comment(g, a, flag)),
            );
            add(
                format!("delete_comment {flag}"),
                Box::new(move |g, a| delete_comment(g, a, flag)),
            );
            add(
                format!("vote {flag}"),
                Box::new(move |g, a| vote(g, a, flag)),
            );
            add(
                format!("close_poll {flag}"),
                Box::new(move |g, a| close_poll(g, a, flag)),
            );
            add(
                format!("see_seen_by {flag}"),
                Box::new(move |g, a| see_seen_by(g, a, flag)),
            );
            add(
                format!("view_counts {flag}"),
                Box::new(move |g, a| yes_or_no(view_counts(g, a, flag))),
            );
            add(
                format!("publish_announcement {flag}"),
                Box::new(move |g, a| publish_announcement(g, a, flag)),
            );
            add(
                format!("see_announcement_report {flag}"),
                Box::new(move |g, a| see_announcement_report(g, a, flag)),
            );
            for live in bools {
                add(
                    format!("acknowledge_announcement {flag} {live}"),
                    Box::new(move |g, a| acknowledge_announcement(g, a, flag, live)),
                );
                add(
                    format!("show_notification {flag} {live}"),
                    Box::new(move |g, a| yes_or_no(show_notification(g, a, flag, live))),
                );
                add(
                    format!("link_moderated_content {flag} {live}"),
                    Box::new(move |g, a| yes_or_no(link_moderated_content(g, a, flag, live))),
                );
                for muted in bools {
                    add(
                        format!("notify {flag} {live} {muted}"),
                        Box::new(move |g, a| yes_or_no(notify(g, a, flag, live, muted))),
                    );
                }
            }
        }
        rules
    }

    #[test]
    fn every_group_rule_refuses_a_deleted_group() {
        // Whatever the group and whoever asks, a deleted group answers as one that doesn't exist.
        // The console's rules refuse people who may not use it first, whatever the group.
        for (label, rule) in group_rules() {
            for kind in KINDS {
                for posting in ANY_POSTING {
                    let deleted = GroupFacts {
                        deleted: true,
                        ..group(kind, posting)
                    };
                    for org_role in EVERYONE {
                        for group_role in GROUP_ROLES {
                            let actor = Actor {
                                org_role,
                                group_role,
                            };
                            let console = label.starts_with("appoint_group_admin")
                                || label.starts_with("oversee_privacy")
                                || label == "require_group"
                                || label == "stop_requiring";
                            let expected = if console && org_role == OrgRole::Member {
                                'F'
                            } else {
                                'N'
                            };
                            assert_eq!(
                                letter(rule(&deleted, &actor)),
                                expected,
                                "{label}: {kind} group, posting {posting:?}, {actor:?}"
                            );
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn hidden_by_privacy_is_a_secret_group_a_plain_member_isnt_in_deleted_or_not() {
        for deleted in [false, true] {
            check(
                |g, a| yes_or_no(!hidden_by_privacy(&GroupFacts { deleted, ..*g }, a)),
                &ANY_POSTING,
                &[OrgRole::Member],
                [
                    ("open", "Y Y Y Y"),
                    ("open archived", "Y Y Y Y"),
                    ("closed", "Y Y Y Y"),
                    ("closed archived", "Y Y Y Y"),
                    ("secret", "Y Y Y N"),
                    ("secret archived", "Y Y Y N"),
                    ("company", "Y Y Y Y"),
                    ("company archived", "Y Y Y Y"),
                ],
            );
            check(
                |g, a| yes_or_no(!hidden_by_privacy(&GroupFacts { deleted, ..*g }, a)),
                &ANY_POSTING,
                &ORG_ADMINS,
                [
                    ("open", "Y Y Y Y"),
                    ("open archived", "Y Y Y Y"),
                    ("closed", "Y Y Y Y"),
                    ("closed archived", "Y Y Y Y"),
                    ("secret", "Y Y Y Y"),
                    ("secret archived", "Y Y Y Y"),
                    ("company", "Y Y Y Y"),
                    ("company archived", "Y Y Y Y"),
                ],
            );
        }
    }

    #[test]
    fn org_admins_delete_and_restore_any_group_but_the_company_group() {
        // Deleted or not: deleting a deleted group, or restoring a live one, changes nothing.
        // Secret groups they aren't in too: they see every group.
        for deleted in [false, true] {
            let as_stored = move |g: &GroupFacts| GroupFacts { deleted, ..*g };
            check(
                |g, a| delete_group(&as_stored(g), a),
                &ANY_POSTING,
                &ORG_ADMINS,
                [
                    ("open", "Y Y Y Y"),
                    ("open archived", "Y Y Y Y"),
                    ("closed", "Y Y Y Y"),
                    ("closed archived", "Y Y Y Y"),
                    ("secret", "Y Y Y Y"),
                    ("secret archived", "Y Y Y Y"),
                    ("company", "C C C C"),
                    ("company archived", "C C C C"),
                ],
            );
            check(
                |g, a| restore_group(&as_stored(g), a),
                &ANY_POSTING,
                &ORG_ADMINS,
                [
                    ("open", "Y Y Y Y"),
                    ("open archived", "Y Y Y Y"),
                    ("closed", "Y Y Y Y"),
                    ("closed archived", "Y Y Y Y"),
                    ("secret", "Y Y Y Y"),
                    ("secret archived", "Y Y Y Y"),
                    ("company", "Y Y Y Y"),
                    ("company archived", "Y Y Y Y"),
                ],
            );
            for rule in [delete_group, restore_group] {
                check(
                    |g, a| rule(&as_stored(g), a),
                    &ANY_POSTING,
                    &[OrgRole::Member],
                    [
                        ("open", "F F F F"),
                        ("open archived", "F F F F"),
                        ("closed", "F F F F"),
                        ("closed archived", "F F F F"),
                        ("secret", "F F F F"),
                        ("secret archived", "F F F F"),
                        ("company", "F F F F"),
                        ("company archived", "F F F F"),
                    ],
                );
            }
        }
    }

    #[test]
    fn notifications_about_a_group_show_to_whoever_sees_it() {
        check(
            |g, a| yes_or_no(show_group_notification(g, a)),
            &ANY_POSTING,
            &[OrgRole::Member],
            [
                ("open", "Y Y Y Y"),
                ("open archived", "Y Y Y Y"),
                ("closed", "Y Y Y Y"),
                ("closed archived", "Y Y Y Y"),
                ("secret", "Y Y Y N"),
                ("secret archived", "Y Y Y N"),
                ("company", "Y Y Y Y"),
                ("company archived", "Y Y Y Y"),
            ],
        );
        check(
            |g, a| yes_or_no(show_group_notification(g, a)),
            &ANY_POSTING,
            &ORG_ADMINS,
            [
                ("open", "Y Y Y Y"),
                ("open archived", "Y Y Y Y"),
                ("closed", "Y Y Y Y"),
                ("closed archived", "Y Y Y Y"),
                ("secret", "Y Y Y Y"),
                ("secret archived", "Y Y Y Y"),
                ("company", "Y Y Y Y"),
                ("company archived", "Y Y Y Y"),
            ],
        );
    }

    #[test]
    fn org_admins_change_the_privacy_of_any_group_secret_ones_included() {
        for to in [
            GroupPrivacy::Open,
            GroupPrivacy::Closed,
            GroupPrivacy::Secret,
        ] {
            check(
                |g, a| match oversee_privacy(g, a, to, false) {
                    // Only the permission matters here; the move is checked below.
                    Err(Denied::CompanyGroup(_)) => Ok(()),
                    decision => decision,
                },
                &ANY_POSTING,
                &ORG_ADMINS,
                [
                    ("open", "Y Y Y Y"),
                    ("open archived", "Y Y Y Y"),
                    ("closed", "Y Y Y Y"),
                    ("closed archived", "Y Y Y Y"),
                    ("secret", "Y Y Y Y"),
                    ("secret archived", "Y Y Y Y"),
                    ("company", "Y Y Y Y"),
                    ("company archived", "Y Y Y Y"),
                ],
            );
            check(
                |g, a| oversee_privacy(g, a, to, false),
                &ANY_POSTING,
                &[OrgRole::Member],
                [
                    ("open", "F F F F"),
                    ("open archived", "F F F F"),
                    ("closed", "F F F F"),
                    ("closed archived", "F F F F"),
                    ("secret", "F F F F"),
                    ("secret archived", "F F F F"),
                    ("company", "F F F F"),
                    ("company archived", "F F F F"),
                ],
            );
        }
    }

    #[test]
    fn oversight_moves_privacy_by_the_group_admins_rule() {
        // The same moves a group's own admin may make, no more: widening only without posts, and
        // the company group stays open.
        let group_admin = |org_role| Actor {
            org_role,
            group_role: Some(GroupRole::Admin),
        };
        let overseer = Actor {
            org_role: OrgRole::Admin,
            group_role: None,
        };
        for kind in ["open", "closed", "secret", "company"] {
            let group = group(kind, GroupPosting::Members);
            for to in [
                GroupPrivacy::Open,
                GroupPrivacy::Closed,
                GroupPrivacy::Secret,
            ] {
                for has_posts in [false, true] {
                    let theirs =
                        change_privacy(&group, &group_admin(OrgRole::Member), to, has_posts);
                    let as_member =
                        oversee_privacy(&group, &group_admin(OrgRole::Admin), to, has_posts);
                    assert_eq!(theirs, as_member, "{kind} to {to:?}, posts {has_posts}");
                    // Outside the group too, secret ones included: overseers see every group.
                    let outside = oversee_privacy(&group, &overseer, to, has_posts);
                    assert_eq!(theirs, outside, "{kind} to {to:?}, posts {has_posts}");
                }
            }
        }
    }

    #[test]
    fn members_require_no_groups() {
        for rule in [require_group, stop_requiring] {
            check(
                rule,
                &ANY_POSTING,
                &[OrgRole::Member],
                [
                    ("open", "F F F F"),
                    ("open archived", "F F F F"),
                    ("closed", "F F F F"),
                    ("closed archived", "F F F F"),
                    ("secret", "F F F F"),
                    ("secret archived", "F F F F"),
                    ("company", "F F F F"),
                    ("company archived", "F F F F"),
                ],
            );
        }
    }

    #[test]
    fn org_admins_require_any_group_but_the_company_group_or_archived_ones() {
        check(
            require_group,
            &ANY_POSTING,
            &ORG_ADMINS,
            [
                // admin moderator member non-member
                ("open", "Y Y Y Y"),
                ("open archived", "A A A A"),
                ("closed", "Y Y Y Y"),
                ("closed archived", "A A A A"),
                ("secret", "Y Y Y Y"),
                ("secret archived", "A A A A"),
                ("company", "C C C C"),
                ("company archived", "C C C C"),
            ],
        );
    }

    #[test]
    fn org_admins_stop_requiring_any_group_secret_ones_they_arent_in_too() {
        check(
            stop_requiring,
            &ANY_POSTING,
            &ORG_ADMINS,
            [
                ("open", "Y Y Y Y"),
                ("open archived", "Y Y Y Y"),
                ("closed", "Y Y Y Y"),
                ("closed archived", "Y Y Y Y"),
                ("secret", "Y Y Y Y"),
                ("secret archived", "Y Y Y Y"),
                ("company", "Y Y Y Y"),
                ("company archived", "Y Y Y Y"),
            ],
        );
    }

    #[test]
    fn a_requirement_covers_everyone_or_its_list_and_never_crosses_the_sample_line() {
        use RequiredScope::{Everyone, People};
        // (requirement, on the list, sample group, sample person) -> covered
        let table = [
            (None, false, false, false, false),
            (None, true, false, false, false),
            (None, true, true, true, false),
            (Some(Everyone), false, false, false, true),
            (Some(Everyone), false, false, true, false),
            (Some(Everyone), false, true, false, false),
            (Some(Everyone), false, true, true, true),
            (Some(People), false, false, false, false),
            (Some(People), true, false, false, true),
            (Some(People), true, false, true, false),
            (Some(People), false, true, true, false),
            (Some(People), true, true, false, false),
            (Some(People), true, true, true, true),
        ];
        for (requirement, on_list, sample_group, sample_person, covered) in table {
            assert_eq!(
                required_for(requirement, on_list, sample_group, sample_person),
                covered,
                "{requirement:?}, on the list {on_list}, sample group {sample_group}, \
                 sample person {sample_person}"
            );
        }
    }

    #[test]
    fn people_a_requirement_covers_stay_in_the_group() {
        assert_eq!(letter(stay_in_required_group(false, true)), 'Y');
        assert_eq!(letter(stay_in_required_group(false, false)), 'Y');
        assert_eq!(letter(stay_in_required_group(true, true)), 'R');
        assert_eq!(letter(stay_in_required_group(true, false)), 'R');
        // Each says why in its own words.
        assert_ne!(
            stay_in_required_group(true, true),
            stay_in_required_group(true, false)
        );
    }

    #[test]
    fn required_groups_are_not_archived() {
        assert_eq!(letter(archive_required_group(false)), 'Y');
        assert_eq!(letter(archive_required_group(true)), 'R');
    }

    #[test]
    fn groups_keep_at_least_one_admin() {
        use GroupRole::{Admin, Member, Moderator};
        // (from, to, others: 0 other admins, 1 other admin)
        let table = [
            (Admin, None, 'L', 'Y'),
            (Admin, Some(Moderator), 'L', 'Y'),
            (Admin, Some(Member), 'L', 'Y'),
            (Admin, Some(Admin), 'Y', 'Y'),
            (Moderator, None, 'Y', 'Y'),
            (Moderator, Some(Admin), 'Y', 'Y'),
            (Moderator, Some(Member), 'Y', 'Y'),
            (Member, None, 'Y', 'Y'),
            (Member, Some(Admin), 'Y', 'Y'),
            (Member, Some(Moderator), 'Y', 'Y'),
        ];
        for (from, to, alone, with_another) in table {
            assert_eq!(
                letter(keep_an_admin(from, to, 0)),
                alone,
                "{from:?} to {to:?}"
            );
            assert_eq!(
                letter(keep_an_admin(from, to, 1)),
                with_another,
                "{from:?} to {to:?} with another admin"
            );
        }
    }

    #[test]
    fn people_save_at_most_5000_posts() {
        let answers: Vec<char> = [0, 4_999, 5_000, 5_001]
            .into_iter()
            .map(|saved| letter(saved_limit(saved)))
            .collect();

        assert_eq!(answers, ['Y', 'Y', 'S', 'S']);
    }

    #[test]
    fn groups_pin_at_most_three_posts() {
        let answers: Vec<char> = (0..=4).map(|pinned| letter(pin_limit(pinned))).collect();

        assert_eq!(answers, ['Y', 'Y', 'Y', 'P', 'P']);
    }

    #[test]
    fn company_group_roles_mirror_org_roles() {
        let roles: Vec<GroupRole> = EVERYONE.into_iter().map(company_group_role).collect();

        assert_eq!(
            roles,
            [GroupRole::Admin, GroupRole::Admin, GroupRole::Member]
        );
    }

    /// Checks a rule about something someone wrote (a comment, or the post of a poll or of its
    /// views) against one table for its author and one for everyone else, for the organisation
    /// roles `org_roles`.
    fn check_authorship(
        rule: impl Fn(&GroupFacts, &Actor, bool) -> Decision,
        org_roles: &[OrgRole],
        author: Table,
        others: Table,
    ) {
        check(|g, a| rule(g, a, true), &ANY_POSTING, org_roles, author);
        check(|g, a| rule(g, a, false), &ANY_POSTING, org_roles, others);
    }

    #[test]
    fn what_is_attached_to_a_post_is_read_by_whoever_can_read_the_post() {
        // Closed groups too answer "not found" to outsiders: the post itself answers 403, but
        // nothing attached to it shows.
        check(
            read_engagement,
            &ANY_POSTING,
            &[OrgRole::Member],
            [
                ("open", "Y Y Y Y"),
                ("open archived", "Y Y Y Y"),
                ("closed", "Y Y Y N"),
                ("closed archived", "Y Y Y N"),
                ("secret", "Y Y Y N"),
                ("secret archived", "Y Y Y N"),
                ("company", "Y Y Y Y"),
                ("company archived", "Y Y Y Y"),
            ],
        );
        check(
            read_engagement,
            &ANY_POSTING,
            &ORG_ADMINS,
            [
                ("open", "Y Y Y Y"),
                ("open archived", "Y Y Y Y"),
                ("closed", "Y Y Y Y"),
                ("closed archived", "Y Y Y Y"),
                ("secret", "Y Y Y Y"),
                ("secret archived", "Y Y Y Y"),
                ("company", "Y Y Y Y"),
                ("company archived", "Y Y Y Y"),
            ],
        );
    }

    #[test]
    fn members_comment_react_and_vote_unless_the_group_is_archived() {
        fn vote_while_open(group: &GroupFacts, actor: &Actor) -> Decision {
            vote(group, actor, true)
        }
        for rule in [comment, react, vote_while_open] {
            check(
                rule,
                &ANY_POSTING,
                &[OrgRole::Member],
                [
                    ("open", "Y Y Y F"),
                    ("open archived", "A A A F"),
                    ("closed", "Y Y Y N"),
                    ("closed archived", "A A A N"),
                    ("secret", "Y Y Y N"),
                    ("secret archived", "A A A N"),
                    ("company", "Y Y Y F"),
                    ("company archived", "A A A F"),
                ],
            );
            check(
                rule,
                &ANY_POSTING,
                &ORG_ADMINS,
                [
                    ("open", "Y Y Y F"),
                    ("open archived", "A A A F"),
                    ("closed", "Y Y Y F"),
                    ("closed archived", "A A A F"),
                    ("secret", "Y Y Y F"),
                    ("secret archived", "A A A F"),
                    ("company", "Y Y Y F"),
                    ("company archived", "A A A F"),
                ],
            );
        }
    }

    #[test]
    fn closed_polls_take_no_votes() {
        // Only those who could vote in an open poll hear that it's closed.
        check(
            |g, a| vote(g, a, false),
            &ANY_POSTING,
            &[OrgRole::Member],
            [
                ("open", "X X X F"),
                ("open archived", "A A A F"),
                ("closed", "X X X N"),
                ("closed archived", "A A A N"),
                ("secret", "X X X N"),
                ("secret archived", "A A A N"),
                ("company", "X X X F"),
                ("company archived", "A A A F"),
            ],
        );
        check(
            |g, a| vote(g, a, false),
            &ANY_POSTING,
            &ORG_ADMINS,
            [
                ("open", "X X X F"),
                ("open archived", "A A A F"),
                ("closed", "X X X F"),
                ("closed archived", "A A A F"),
                ("secret", "X X X F"),
                ("secret archived", "A A A F"),
                ("company", "X X X F"),
                ("company archived", "A A A F"),
            ],
        );
    }

    #[test]
    fn authors_edit_comments_while_they_can_read_the_post_unless_archived() {
        check_authorship(
            edit_comment,
            &[OrgRole::Member],
            [
                ("open", "Y Y Y Y"),
                ("open archived", "A A A A"),
                ("closed", "Y Y Y N"),
                ("closed archived", "A A A N"),
                ("secret", "Y Y Y N"),
                ("secret archived", "A A A N"),
                ("company", "Y Y Y Y"),
                ("company archived", "A A A A"),
            ],
            [
                ("open", "F F F F"),
                ("open archived", "F F F F"),
                ("closed", "F F F N"),
                ("closed archived", "F F F N"),
                ("secret", "F F F N"),
                ("secret archived", "F F F N"),
                ("company", "F F F F"),
                ("company archived", "F F F F"),
            ],
        );
        check_authorship(
            edit_comment,
            &ORG_ADMINS,
            [
                ("open", "Y Y Y Y"),
                ("open archived", "A A A A"),
                ("closed", "Y Y Y Y"),
                ("closed archived", "A A A A"),
                ("secret", "Y Y Y Y"),
                ("secret archived", "A A A A"),
                ("company", "Y Y Y Y"),
                ("company archived", "A A A A"),
            ],
            [
                ("open", "F F F F"),
                ("open archived", "F F F F"),
                ("closed", "F F F F"),
                ("closed archived", "F F F F"),
                ("secret", "F F F F"),
                ("secret archived", "F F F F"),
                ("company", "F F F F"),
                ("company archived", "F F F F"),
            ],
        );
    }

    #[test]
    fn authors_admins_and_moderators_delete_comments_even_in_archived_groups() {
        check_authorship(
            delete_comment,
            &[OrgRole::Member],
            [
                ("open", "Y Y Y Y"),
                ("open archived", "Y Y Y Y"),
                ("closed", "Y Y Y N"),
                ("closed archived", "Y Y Y N"),
                ("secret", "Y Y Y N"),
                ("secret archived", "Y Y Y N"),
                ("company", "Y Y Y Y"),
                ("company archived", "Y Y Y Y"),
            ],
            [
                ("open", "Y Y F F"),
                ("open archived", "Y Y F F"),
                ("closed", "Y Y F N"),
                ("closed archived", "Y Y F N"),
                ("secret", "Y Y F N"),
                ("secret archived", "Y Y F N"),
                ("company", "Y Y F F"),
                ("company archived", "Y Y F F"),
            ],
        );
        check_authorship(
            delete_comment,
            &ORG_ADMINS,
            [
                ("open", "Y Y Y Y"),
                ("open archived", "Y Y Y Y"),
                ("closed", "Y Y Y Y"),
                ("closed archived", "Y Y Y Y"),
                ("secret", "Y Y Y Y"),
                ("secret archived", "Y Y Y Y"),
                ("company", "Y Y Y Y"),
                ("company archived", "Y Y Y Y"),
            ],
            [
                ("open", "Y Y F F"),
                ("open archived", "Y Y F F"),
                ("closed", "Y Y F F"),
                ("closed archived", "Y Y F F"),
                ("secret", "Y Y F F"),
                ("secret archived", "Y Y F F"),
                ("company", "Y Y F F"),
                ("company archived", "Y Y F F"),
            ],
        );
    }

    #[test]
    fn the_author_admins_and_moderators_close_polls_unless_archived() {
        check_authorship(
            close_poll,
            &[OrgRole::Member],
            [
                ("open", "Y Y Y Y"),
                ("open archived", "A A A A"),
                ("closed", "Y Y Y N"),
                ("closed archived", "A A A N"),
                ("secret", "Y Y Y N"),
                ("secret archived", "A A A N"),
                ("company", "Y Y Y Y"),
                ("company archived", "A A A A"),
            ],
            [
                ("open", "Y Y F F"),
                ("open archived", "A A F F"),
                ("closed", "Y Y F N"),
                ("closed archived", "A A F N"),
                ("secret", "Y Y F N"),
                ("secret archived", "A A F N"),
                ("company", "Y Y F F"),
                ("company archived", "A A F F"),
            ],
        );
        check_authorship(
            close_poll,
            &ORG_ADMINS,
            [
                ("open", "Y Y Y Y"),
                ("open archived", "A A A A"),
                ("closed", "Y Y Y Y"),
                ("closed archived", "A A A A"),
                ("secret", "Y Y Y Y"),
                ("secret archived", "A A A A"),
                ("company", "Y Y Y Y"),
                ("company archived", "A A A A"),
            ],
            [
                ("open", "Y Y F F"),
                ("open archived", "A A F F"),
                ("closed", "Y Y F F"),
                ("closed archived", "A A F F"),
                ("secret", "Y Y F F"),
                ("secret archived", "A A F F"),
                ("company", "Y Y F F"),
                ("company archived", "A A F F"),
            ],
        );
    }

    #[test]
    fn the_author_admins_and_moderators_see_who_has_seen_a_post() {
        check_authorship(
            see_seen_by,
            &[OrgRole::Member],
            [
                ("open", "Y Y Y Y"),
                ("open archived", "Y Y Y Y"),
                ("closed", "Y Y Y N"),
                ("closed archived", "Y Y Y N"),
                ("secret", "Y Y Y N"),
                ("secret archived", "Y Y Y N"),
                ("company", "Y Y Y Y"),
                ("company archived", "Y Y Y Y"),
            ],
            [
                ("open", "Y Y F F"),
                ("open archived", "Y Y F F"),
                ("closed", "Y Y F N"),
                ("closed archived", "Y Y F N"),
                ("secret", "Y Y F N"),
                ("secret archived", "Y Y F N"),
                ("company", "Y Y F F"),
                ("company archived", "Y Y F F"),
            ],
        );
        check_authorship(
            see_seen_by,
            &ORG_ADMINS,
            [
                ("open", "Y Y Y Y"),
                ("open archived", "Y Y Y Y"),
                ("closed", "Y Y Y Y"),
                ("closed archived", "Y Y Y Y"),
                ("secret", "Y Y Y Y"),
                ("secret archived", "Y Y Y Y"),
                ("company", "Y Y Y Y"),
                ("company archived", "Y Y Y Y"),
            ],
            [
                ("open", "Y Y F F"),
                ("open archived", "Y Y F F"),
                ("closed", "Y Y F F"),
                ("closed archived", "Y Y F F"),
                ("secret", "Y Y F F"),
                ("secret archived", "Y Y F F"),
                ("company", "Y Y F F"),
                ("company archived", "Y Y F F"),
            ],
        );
    }

    #[test]
    fn views_count_for_posts_readers_can_read_but_did_not_write() {
        // `N`: the view is ignored.
        let counts = |g: &GroupFacts, a: &Actor, is_author| {
            if view_counts(g, a, is_author) {
                Ok(())
            } else {
                Err(Denied::NotFound)
            }
        };
        check_authorship(
            counts,
            &[OrgRole::Member],
            [
                ("open", "N N N N"),
                ("open archived", "N N N N"),
                ("closed", "N N N N"),
                ("closed archived", "N N N N"),
                ("secret", "N N N N"),
                ("secret archived", "N N N N"),
                ("company", "N N N N"),
                ("company archived", "N N N N"),
            ],
            [
                ("open", "Y Y Y Y"),
                ("open archived", "Y Y Y Y"),
                ("closed", "Y Y Y N"),
                ("closed archived", "Y Y Y N"),
                ("secret", "Y Y Y N"),
                ("secret archived", "Y Y Y N"),
                ("company", "Y Y Y Y"),
                ("company archived", "Y Y Y Y"),
            ],
        );
        check_authorship(
            counts,
            &ORG_ADMINS,
            [
                ("open", "N N N N"),
                ("open archived", "N N N N"),
                ("closed", "N N N N"),
                ("closed archived", "N N N N"),
                ("secret", "N N N N"),
                ("secret archived", "N N N N"),
                ("company", "N N N N"),
                ("company archived", "N N N N"),
            ],
            [
                ("open", "Y Y Y Y"),
                ("open archived", "Y Y Y Y"),
                ("closed", "Y Y Y Y"),
                ("closed archived", "Y Y Y Y"),
                ("secret", "Y Y Y Y"),
                ("secret archived", "Y Y Y Y"),
                ("company", "Y Y Y Y"),
                ("company archived", "Y Y Y Y"),
            ],
        );
    }

    /// A boolean rule as a table letter: `Y` when it holds, `N` when it doesn't.
    fn yes_or_no(holds: bool) -> Decision {
        if holds { Ok(()) } else { Err(Denied::NotFound) }
    }

    const NOBODY: Table<'static> = [
        ("open", "N N N N"),
        ("open archived", "N N N N"),
        ("closed", "N N N N"),
        ("closed archived", "N N N N"),
        ("secret", "N N N N"),
        ("secret archived", "N N N N"),
        ("company", "N N N N"),
        ("company archived", "N N N N"),
    ];

    /// Who reads a group's posts, for someone whose organisation role is member.
    const POST_READERS: Table<'static> = [
        ("open", "Y Y Y Y"),
        ("open archived", "Y Y Y Y"),
        ("closed", "Y Y Y N"),
        ("closed archived", "Y Y Y N"),
        ("secret", "Y Y Y N"),
        ("secret archived", "Y Y Y N"),
        ("company", "Y Y Y Y"),
        ("company archived", "Y Y Y Y"),
    ];

    /// Who reads a group's posts, for the organisation's owners and admins: everyone, in every
    /// group ([`reads_every_group`]).
    const POST_READERS_FOR_ORG_ADMINS: Table<'static> = [
        ("open", "Y Y Y Y"),
        ("open archived", "Y Y Y Y"),
        ("closed", "Y Y Y Y"),
        ("closed archived", "Y Y Y Y"),
        ("secret", "Y Y Y Y"),
        ("secret archived", "Y Y Y Y"),
        ("company", "Y Y Y Y"),
        ("company archived", "Y Y Y Y"),
    ];

    #[test]
    fn people_are_notified_only_of_what_others_do_where_they_can_read_while_active() {
        let rule = |is_actor, active, muted| {
            move |g: &GroupFacts, a: &Actor| yes_or_no(notify(g, a, is_actor, active, muted))
        };
        check(
            rule(false, true, false),
            &ANY_POSTING,
            &[OrgRole::Member],
            POST_READERS,
        );
        check(
            rule(false, true, false),
            &ANY_POSTING,
            &ORG_ADMINS,
            POST_READERS_FOR_ORG_ADMINS,
        );
        for (is_actor, active, muted) in [
            (true, true, false),
            (false, false, false),
            (true, false, false),
            (false, true, true),
            (true, true, true),
            (false, false, true),
        ] {
            check(
                rule(is_actor, active, muted),
                &ANY_POSTING,
                &EVERYONE,
                NOBODY,
            );
        }
    }

    #[test]
    fn notifications_show_while_their_content_is_there_readable_and_not_muted() {
        let rule = |content_visible, muted| {
            move |g: &GroupFacts, a: &Actor| {
                yes_or_no(show_notification(g, a, content_visible, muted))
            }
        };
        check(
            rule(true, false),
            &ANY_POSTING,
            &[OrgRole::Member],
            POST_READERS,
        );
        check(
            rule(true, false),
            &ANY_POSTING,
            &ORG_ADMINS,
            POST_READERS_FOR_ORG_ADMINS,
        );
        check(rule(false, false), &ANY_POSTING, &EVERYONE, NOBODY);
        check(rule(true, true), &ANY_POSTING, &EVERYONE, NOBODY);
        check(rule(false, true), &ANY_POSTING, &EVERYONE, NOBODY);
    }

    #[test]
    fn a_moderation_notification_links_only_a_dismissed_report_the_reporter_can_still_read() {
        let rule = |dismissed, content_visible| {
            move |g: &GroupFacts, a: &Actor| {
                yes_or_no(link_moderated_content(g, a, dismissed, content_visible))
            }
        };
        check(
            rule(true, true),
            &ANY_POSTING,
            &[OrgRole::Member],
            POST_READERS,
        );
        check(
            rule(true, true),
            &ANY_POSTING,
            &ORG_ADMINS,
            POST_READERS_FOR_ORG_ADMINS,
        );
        // Removed (or an author's notification), or the content gone since.
        check(rule(false, true), &ANY_POSTING, &EVERYONE, NOBODY);
        check(rule(true, false), &ANY_POSTING, &EVERYONE, NOBODY);
        check(rule(false, false), &ANY_POSTING, &EVERYONE, NOBODY);
    }

    // Saving, following and muting posts.

    #[test]
    fn anyone_who_can_read_a_post_saves_follows_and_mutes_it() {
        check(
            track_post,
            &ANY_POSTING,
            &[OrgRole::Member],
            [
                ("open", "Y Y Y Y"),
                ("open archived", "Y Y Y Y"),
                ("closed", "Y Y Y N"),
                ("closed archived", "Y Y Y N"),
                ("secret", "Y Y Y N"),
                ("secret archived", "Y Y Y N"),
                ("company", "Y Y Y Y"),
                ("company archived", "Y Y Y Y"),
            ],
        );
        check(
            track_post,
            &ANY_POSTING,
            &ORG_ADMINS,
            [
                ("open", "Y Y Y Y"),
                ("open archived", "Y Y Y Y"),
                ("closed", "Y Y Y Y"),
                ("closed archived", "Y Y Y Y"),
                ("secret", "Y Y Y Y"),
                ("secret archived", "Y Y Y Y"),
                ("company", "Y Y Y Y"),
                ("company archived", "Y Y Y Y"),
            ],
        );
    }

    // Company announcements.

    /// A table where every group answers `readers`, and everyone who can't read its posts `N`:
    /// the shape of every announcement rule, whose answer doesn't depend on the group beyond
    /// that (and, for publishing, on being the company group).
    fn readers_answer(readers: &str) -> Table<'static> {
        let all: &'static str = match readers {
            "Y" => "Y Y Y Y",
            "F" => "F F F F",
            "E" => "E E E E",
            _ => panic!("no table for {readers}"),
        };
        let members: &'static str = match readers {
            "Y" => "Y Y Y N",
            "F" => "F F F N",
            "E" => "E E E N",
            _ => unreachable!(),
        };
        [
            ("open", all),
            ("open archived", all),
            ("closed", members),
            ("closed archived", members),
            ("secret", members),
            ("secret archived", members),
            ("company", all),
            ("company archived", all),
        ]
    }

    /// [`readers_answer`] for the organisation's owners and admins, who read every group
    /// ([`reads_every_group`]): every group answers `readers` to everyone.
    fn readers_answer_for_org_admins(readers: &str) -> Table<'static> {
        let all: &'static str = match readers {
            "Y" => "Y Y Y Y",
            "F" => "F F F F",
            "E" => "E E E E",
            _ => panic!("no table for {readers}"),
        };
        [
            ("open", all),
            ("open archived", all),
            ("closed", all),
            ("closed archived", all),
            ("secret", all),
            ("secret archived", all),
            ("company", all),
            ("company archived", all),
        ]
    }

    #[test]
    fn owners_and_admins_publish_announcements() {
        let allowed: Vec<OrgRole> = EVERYONE
            .into_iter()
            .filter(|role| can_publish_announcements(*role))
            .collect();

        assert_eq!(allowed, [OrgRole::Owner, OrgRole::Admin]);
    }

    #[test]
    fn owners_and_admins_make_their_own_company_group_posts_announcements() {
        let author = |g: &GroupFacts, a: &Actor| publish_announcement(g, a, true);
        let not_author = |g: &GroupFacts, a: &Actor| publish_announcement(g, a, false);
        check(
            author,
            &ANY_POSTING,
            &ORG_ADMINS,
            [
                ("open", "F F F F"),
                ("open archived", "F F F F"),
                ("closed", "F F F F"),
                ("closed archived", "F F F F"),
                ("secret", "F F F F"),
                ("secret archived", "F F F F"),
                ("company", "Y Y Y Y"),
                ("company archived", "Y Y Y Y"),
            ],
        );
        check(
            not_author,
            &ANY_POSTING,
            &ORG_ADMINS,
            readers_answer_for_org_admins("F"),
        );
        for rule in [author, not_author] {
            check(rule, &ANY_POSTING, &[OrgRole::Member], readers_answer("F"));
        }
    }

    #[test]
    fn owners_and_admins_end_and_unpublish_announcements_they_can_read() {
        check(
            manage_announcement,
            &ANY_POSTING,
            &ORG_ADMINS,
            readers_answer_for_org_admins("Y"),
        );
        check(
            manage_announcement,
            &ANY_POSTING,
            &[OrgRole::Member],
            readers_answer("F"),
        );
    }

    #[test]
    fn the_author_owners_and_admins_see_an_announcements_report() {
        let author = |g: &GroupFacts, a: &Actor| see_announcement_report(g, a, true);
        let not_author = |g: &GroupFacts, a: &Actor| see_announcement_report(g, a, false);
        // Even an author who is no longer an owner or admin.
        check(
            author,
            &ANY_POSTING,
            &[OrgRole::Member],
            readers_answer("Y"),
        );
        check(
            author,
            &ANY_POSTING,
            &ORG_ADMINS,
            readers_answer_for_org_admins("Y"),
        );
        check(
            not_author,
            &ANY_POSTING,
            &ORG_ADMINS,
            readers_answer_for_org_admins("Y"),
        );
        check(
            not_author,
            &ANY_POSTING,
            &[OrgRole::Member],
            readers_answer("F"),
        );
    }

    #[test]
    fn readers_but_the_author_acknowledge_live_announcements() {
        let rule = |is_author: bool, live: bool| {
            move |g: &GroupFacts, a: &Actor| acknowledge_announcement(g, a, is_author, live)
        };
        for (is_author, live, readers) in [(false, true, "Y"), (false, false, "E")]
            .into_iter()
            .chain([true, false].map(|live| (true, live, "F")))
        {
            check(
                rule(is_author, live),
                &ANY_POSTING,
                &[OrgRole::Member],
                readers_answer(readers),
            );
            check(
                rule(is_author, live),
                &ANY_POSTING,
                &ORG_ADMINS,
                readers_answer_for_org_admins(readers),
            );
        }
    }

    #[test]
    fn at_most_three_announcements_are_live_at_once() {
        let answers: Vec<char> = (0..=4)
            .map(|live| letter(announcement_limit(live)))
            .collect();

        assert_eq!(answers, ['Y', 'Y', 'Y', 'M', 'M']);
    }

    // Chat.

    /// The rows of a chat table, in order, and its columns: an admin, a member, not a member.
    const CONVERSATION_KINDS: [(&str, ConversationKind); 2] = [
        ("direct", ConversationKind::Direct),
        ("group", ConversationKind::Group),
    ];
    const CHAT_ROLES: [Option<ChatRole>; 3] = [Some(ChatRole::Admin), Some(ChatRole::Member), None];

    /// Checks a chat rule against `table`: for each kind of conversation, the letters for an
    /// admin, a member and someone who isn't a member. (No organisation role is asked.)
    fn check_chat(
        rule: impl Fn(ConversationKind, Option<ChatRole>) -> Decision,
        table: [(&str, &str); 2],
    ) {
        for ((name, kind), (row, expected)) in CONVERSATION_KINDS.iter().zip(table) {
            assert_eq!(*name, row, "the table covers both kinds, in order");
            let expected: String = expected.split_whitespace().collect();
            let actual: String = CHAT_ROLES
                .iter()
                .map(|&member| letter(rule(*kind, member)))
                .collect();
            assert_eq!(actual, expected, "{name}: admin, member, not a member");
        }
    }

    #[test]
    fn only_members_read_a_conversation_or_learn_it_exists() {
        check_chat(
            |_, member| read_conversation(member),
            [("direct", "Y Y N"), ("group", "Y Y N")],
        );
        check_chat(
            |_, member| yes_or_no(receive_conversation_events(member)),
            [("direct", "Y Y N"), ("group", "Y Y N")],
        );
    }

    #[test]
    fn members_send_but_not_to_a_deactivated_person() {
        check_chat(
            |kind, member| send_message(kind, member, true),
            [("direct", "Y Y N"), ("group", "Y Y N")],
        );
        check_chat(
            |kind, member| send_message(kind, member, false),
            [("direct", "F F N"), ("group", "Y Y N")],
        );
    }

    #[test]
    fn group_admins_rename_and_manage_people() {
        check_chat(
            rename_conversation,
            [("direct", "F F N"), ("group", "Y F N")],
        );
        check_chat(
            manage_conversation_members,
            [("direct", "F F N"), ("group", "Y F N")],
        );
    }

    #[test]
    fn anyone_leaves_a_group_and_nobody_a_one_to_one() {
        check_chat(
            leave_conversation,
            [("direct", "F F N"), ("group", "Y Y N")],
        );
    }

    #[test]
    fn the_last_admin_cannot_make_themselves_a_member() {
        use ChatRole::{Admin, Member};
        assert_eq!(
            keep_a_conversation_admin(Admin, Member, 0),
            Err(Denied::LastAdmin)
        );
        assert_eq!(keep_a_conversation_admin(Admin, Member, 1), Ok(()));
        assert_eq!(keep_a_conversation_admin(Admin, Admin, 0), Ok(()));
        assert_eq!(keep_a_conversation_admin(Member, Admin, 0), Ok(()));
        assert_eq!(keep_a_conversation_admin(Member, Member, 0), Ok(()));
    }

    #[test]
    fn one_to_ones_start_with_someone_else_who_is_active() {
        assert_eq!(start_direct(false, true), Ok(()));
        assert!(start_direct(true, true).is_err());
        assert!(start_direct(false, false).is_err());
        assert!(start_direct(true, false).is_err());
    }

    #[test]
    fn members_see_the_messages_sent_since_they_joined() {
        assert!(see_message(0, 1));
        assert!(see_message(5, 6));
        assert!(!see_message(5, 5));
        assert!(!see_message(5, 1));
    }

    #[test]
    fn sharing_gives_newcomers_the_adders_history_and_only_new_messages_is_from_now() {
        for last_seq in [0_i64, 1, 5, 9] {
            for adder_from in 0..=last_seq {
                // Nothing to share (the adder reads nothing older than now): only new messages.
                let expected = if adder_from < last_seq {
                    (adder_from, ChatHistory::Shared)
                } else {
                    (last_seq, ChatHistory::SinceJoining)
                };
                assert_eq!(
                    newcomer_history(true, adder_from, last_seq),
                    expected,
                    "shared by someone reading from {adder_from}, at {last_seq}"
                );
                assert_eq!(
                    newcomer_history(false, adder_from, last_seq),
                    (last_seq, ChatHistory::SinceJoining),
                    "only new messages, at {last_seq}"
                );
                // Never further back than the adder, nor from after now.
                let (from, _) = newcomer_history(true, adder_from, last_seq);
                assert!(from >= adder_from && from <= last_seq);
            }
        }
        // An adder's history never starts after the last message, but sharing wouldn't reach
        // forward even if it did.
        assert_eq!(newcomer_history(true, 7, 5), (5, ChatHistory::SinceJoining));
        assert_eq!(newcomer_history(true, 0, 0), (0, ChatHistory::SinceJoining));
    }

    #[test]
    fn new_messages_are_delivered_only_after_joining_whatever_the_history() {
        for history_from in 0..=4_i64 {
            for joined_seq in history_from..=4 {
                for seq in 1..=6 {
                    assert_eq!(
                        deliver_new_message(history_from, joined_seq, seq),
                        seq > history_from && seq > joined_seq,
                        "history from {history_from}, joined at {joined_seq}, message {seq}"
                    );
                }
            }
        }
        // Shared history (from 0, joined at 3) is read in pages, never delivered.
        assert!(see_message(0, 3));
        assert!(!deliver_new_message(0, 3, 3));
        assert!(deliver_new_message(0, 3, 4));
        // Without sharing the two are the same.
        assert_eq!(deliver_new_message(3, 3, 3), see_message(3, 3));
        assert_eq!(deliver_new_message(3, 3, 4), see_message(3, 4));
    }

    #[test]
    fn only_active_real_people_take_part_in_typing() {
        assert!(live_person(true, false));
        assert!(!live_person(true, true));
        assert!(!live_person(false, false));
        assert!(!live_person(false, true));
    }

    #[test]
    fn members_who_may_send_signal_typing_once_the_conversation_has_a_message() {
        // Others active, with a message: as sending.
        check_chat(
            |kind, member| yes_or_no(send_typing(kind, member, true, true, true)),
            [("direct", "Y Y N"), ("group", "Y Y N")],
        );
        // A one-to-one with someone deactivated: nobody would read it, as sending.
        check_chat(
            |kind, member| yes_or_no(send_typing(kind, member, true, false, true)),
            [("direct", "N N N"), ("group", "Y Y N")],
        );
        // No message yet: typing would tell the other person it was opened (and in a group,
        // nothing is lost but a typing line above an empty thread).
        for others_active in [true, false] {
            check_chat(
                |kind, member| yes_or_no(send_typing(kind, member, true, others_active, false)),
                [("direct", "N N N"), ("group", "N N N")],
            );
        }
        // A typist who is no longer active, or a sample person, never signals anything.
        for others_active in [true, false] {
            for has_messages in [true, false] {
                check_chat(
                    |kind, member| {
                        yes_or_no(send_typing(
                            kind,
                            member,
                            false,
                            others_active,
                            has_messages,
                        ))
                    },
                    [("direct", "N N N"), ("group", "N N N")],
                );
            }
        }
    }

    #[test]
    fn active_real_members_receive_typing() {
        check_chat(
            |_, member| yes_or_no(receive_typing(member, true)),
            [("direct", "Y Y N"), ("group", "Y Y N")],
        );
        check_chat(
            |_, member| yes_or_no(receive_typing(member, false)),
            [("direct", "N N N"), ("group", "N N N")],
        );
    }

    #[test]
    fn everyone_sees_the_presence_of_active_accounts_that_share_it() {
        for viewer in [OrgRole::Owner, OrgRole::Admin, OrgRole::Member] {
            for target_shares in [false, true] {
                for target_active in [false, true] {
                    assert_eq!(
                        see_presence(viewer, target_shares, target_active),
                        target_shares && target_active,
                        "{viewer:?}, shares {target_shares}, active {target_active}"
                    );
                }
            }
        }
    }

    #[test]
    fn chat_attachments_are_for_members_who_see_the_message_while_it_stays() {
        for member in [None, Some(ChatRole::Admin), Some(ChatRole::Member)] {
            for sees in [false, true] {
                for deleted in [false, true] {
                    assert_eq!(
                        read_chat_attachment(member, sees, deleted),
                        member.is_some() && sees && !deleted,
                        "{member:?}, sees {sees}, deleted {deleted}"
                    );
                }
            }
        }
    }

    /// Every combination of what the message rules are asked: each kind of conversation, each
    /// role (or none), whether the other person is active, and every [`MessageFacts`], with ages
    /// either side of the edit window and on it.
    fn every_message_case() -> Vec<(ConversationKind, Option<ChatRole>, bool, MessageFacts)> {
        let ages = [
            time::Duration::seconds(-5),
            time::Duration::ZERO,
            EDIT_WINDOW - time::Duration::seconds(1),
            EDIT_WINDOW,
            EDIT_WINDOW + time::Duration::seconds(1),
            time::Duration::days(400),
        ];
        let mut cases = Vec::new();
        for (_, kind) in CONVERSATION_KINDS {
            for member in CHAT_ROLES {
                for others_active in [true, false] {
                    for sees in [true, false] {
                        for is_author in [true, false] {
                            for deleted in [true, false] {
                                for age in ages {
                                    let facts = MessageFacts {
                                        sees,
                                        is_author,
                                        deleted,
                                        age,
                                    };
                                    cases.push((kind, member, others_active, facts));
                                }
                            }
                        }
                    }
                }
            }
        }
        cases
    }

    #[test]
    fn only_members_whose_history_includes_a_message_read_it() {
        for member in CHAT_ROLES {
            for sees in [true, false] {
                let expected = if member.is_some() && sees {
                    Ok(())
                } else {
                    Err(Denied::NotFound)
                };
                assert_eq!(read_message(member, sees), expected, "{member:?} {sees}");
            }
        }
    }

    #[test]
    fn authors_edit_their_messages_for_24_hours_while_they_could_send() {
        for (kind, member, others_active, facts) in every_message_case() {
            let expected = if member.is_none() || !facts.sees {
                Err(Denied::NotFound)
            } else if !facts.is_author {
                Err(Denied::Forbidden("Only its author can edit a message."))
            } else if facts.deleted {
                Err(Denied::Forbidden("This message was deleted."))
            } else if facts.age >= EDIT_WINDOW {
                Err(Denied::Forbidden(
                    "Messages can be edited for 24 hours after they're sent.",
                ))
            } else if kind == ConversationKind::Direct && !others_active {
                Err(Denied::Forbidden(
                    "This person's account is deactivated, so they can't receive messages.",
                ))
            } else {
                Ok(())
            };
            assert_eq!(
                edit_message(kind, member, others_active, facts),
                expected,
                "{kind:?} {member:?} others active {others_active} {facts:?}"
            );
        }
    }

    #[test]
    fn authors_delete_their_messages_at_any_time_and_nobody_else() {
        for (kind, member, others_active, facts) in every_message_case() {
            let expected = if member.is_none() || !facts.sees {
                Err(Denied::NotFound)
            } else if !facts.is_author {
                Err(Denied::Forbidden("Only its author can delete a message."))
            } else {
                // Whatever its age, whether the other person is active, and already deleted too
                // (nothing changes then). Admins get nothing more.
                Ok(())
            };
            assert_eq!(
                delete_message(member, facts),
                expected,
                "{kind:?} {member:?} others active {others_active} {facts:?}"
            );
        }
    }

    #[test]
    fn members_who_could_send_react_to_messages_that_stay() {
        for (kind, member, others_active, facts) in every_message_case() {
            let expected = if member.is_none() || !facts.sees {
                Err(Denied::NotFound)
            } else if facts.deleted {
                Err(Denied::Forbidden("This message was deleted."))
            } else if kind == ConversationKind::Direct && !others_active {
                Err(Denied::Forbidden(
                    "This person's account is deactivated, so they can't receive messages.",
                ))
            } else {
                // Their own messages included, and at any age.
                Ok(())
            };
            assert_eq!(
                react_to_message(kind, member, others_active, facts),
                expected,
                "{kind:?} {member:?} others active {others_active} {facts:?}"
            );
        }
    }

    #[test]
    fn replies_quote_visible_messages_that_stay() {
        assert_eq!(reply_to(true, false), Ok(()));
        assert_eq!(reply_to(true, true), Err("This message was deleted."));
        assert_eq!(
            reply_to(false, false),
            Err("Choose a message of this conversation.")
        );
        assert_eq!(
            reply_to(false, true),
            Err("Choose a message of this conversation."),
            "nothing about a message outside the sender's history, not even that it's deleted"
        );
    }

    #[test]
    fn quotes_show_nothing_of_messages_from_before_the_readers_history() {
        for history_from in [0, 4, 5, 9] {
            for quoted in [1, 5, 6] {
                for deleted in [false, true] {
                    let expected = if quoted <= history_from {
                        QuoteState::Unavailable
                    } else if deleted {
                        QuoteState::Deleted
                    } else {
                        QuoteState::Visible
                    };
                    assert_eq!(
                        quote_state(history_from, quoted, deleted),
                        expected,
                        "history from {history_from}, quoted {quoted}, deleted {deleted}"
                    );
                }
            }
        }
    }

    #[test]
    fn own_conversation_events_reach_members_if_they_happened_since_joining() {
        let joined = time::OffsetDateTime::from_unix_timestamp(1_800_000_000).unwrap();
        let second = time::Duration::seconds(1);
        for member in CHAT_ROLES {
            for (occurred, since) in [
                (joined - second, false),
                (joined, true),
                (joined + second, true),
            ] {
                assert_eq!(
                    receive_own_conversation_event(member, joined, occurred),
                    member.is_some() && since,
                    "{member:?} {occurred}"
                );
            }
        }
    }

    #[test]
    fn denials_answer_with_their_problem() {
        use axum::http::StatusCode;
        let answers = [
            (
                Denied::AnnouncementEnded,
                StatusCode::CONFLICT,
                "announcement_ended",
            ),
            (
                Denied::AnnouncementLimit,
                StatusCode::CONFLICT,
                "announcement_limit",
            ),
            (Denied::NotFound, StatusCode::NOT_FOUND, "not_found"),
            (Denied::Forbidden("no"), StatusCode::FORBIDDEN, "forbidden"),
            (Denied::Archived, StatusCode::CONFLICT, "group_archived"),
            (
                Denied::CompanyGroup("no"),
                StatusCode::CONFLICT,
                "company_group",
            ),
            (Denied::LastAdmin, StatusCode::CONFLICT, "last_admin"),
            (
                Denied::PrivacyWidening,
                StatusCode::CONFLICT,
                "privacy_widening",
            ),
            (Denied::PinLimit, StatusCode::CONFLICT, "pin_limit"),
            (Denied::PollClosed, StatusCode::CONFLICT, "poll_closed"),
            (Denied::SavedLimit, StatusCode::CONFLICT, "saved_limit"),
            (Denied::LastOwner, StatusCode::CONFLICT, "last_owner"),
            (
                Denied::RequiredGroup("no"),
                StatusCode::CONFLICT,
                "required_group",
            ),
        ];
        for (denied, status, code) in answers {
            let problem = ApiError::from(denied).problem();
            let json = serde_json::to_value(&problem).unwrap();
            assert_eq!(problem.status(), status, "{denied:?}");
            assert_eq!(json["code"], code, "{denied:?}");
        }
    }

    /// `sql_reads_every_group!`, which the queries about other people (who is told, whose
    /// notifications show) go by, agrees with [`reads_every_group`] for every organisation role.
    #[sqlx::test(migrator = "crate::db::MIGRATOR")]
    #[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
    async fn the_sql_for_reading_every_group_is_the_rule(db: sqlx::PgPool) {
        for org_role in EVERYONE {
            let reads_all: bool = sqlx::query_scalar(concat!(
                "with u as (select $1::text as org_role) select ",
                sql_reads_every_group!("u"),
                " from u"
            ))
            .bind(org_role.as_str())
            .fetch_one(&db)
            .await
            .unwrap();
            assert_eq!(reads_all, reads_every_group(org_role), "{org_role:?}");
        }
    }

    /// Where a query left-joins the group and there's none (a group that's gone, a chat
    /// message's case), reading every group doesn't make it seen or readable: the audit log
    /// takes a gone group's entries as hidden, and notifications never name a missing group.
    #[sqlx::test(migrator = "crate::db::MIGRATOR")]
    #[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
    async fn the_sql_never_shows_a_group_that_isnt_there(db: sqlx::PgPool) {
        for reads_all in [false, true] {
            let (shown, seen, readable): (Option<bool>, Option<bool>, Option<bool>) =
                sqlx::query_as(concat!(
                    "select ",
                    sql_privacy_shows_group!("$1"),
                    ", ",
                    sql_can_see_group!("$1"),
                    ", ",
                    sql_can_read_posts!("$1"),
                    " from (select 1) nothing left join groups g on false \
                     left join group_members vm on false"
                ))
                .bind(reads_all)
                .fetch_one(&db)
                .await
                .unwrap();
            assert_eq!(
                (shown, seen, readable),
                (None, None, None),
                "reads all: {reads_all}"
            );
        }
    }

    /// `sql_can_read_posts!`, which the feeds, hashtag counts and search filter by, agrees with
    /// [`read_posts`] for every kind of group that can be stored, posting mode, group role and
    /// organisation role, with whether the reader reads every group bound as `$3`, as the
    /// queries for the caller bind it.
    #[sqlx::test(migrator = "crate::db::MIGRATOR")]
    #[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
    async fn the_sql_for_reading_posts_agrees_with_the_rule(db: sqlx::PgPool) {
        assert_sql_agrees(
            db,
            concat!(
                "select ",
                sql_can_read_posts!("$3"),
                " from groups g left join group_members vm \
                 on vm.group_id = g.id and vm.user_id = $2 where g.id = $1"
            ),
            ReadsAll::Bound,
            read_posts,
        )
        .await;
    }

    /// `sql_can_see_group!`, which search and its group loading filter by, agrees with
    /// [`see_group`] in the same way.
    #[sqlx::test(migrator = "crate::db::MIGRATOR")]
    #[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
    async fn the_sql_for_seeing_groups_agrees_with_the_rule(db: sqlx::PgPool) {
        assert_sql_agrees(
            db,
            concat!(
                "select ",
                sql_can_see_group!("$3"),
                " from groups g left join group_members vm \
                 on vm.group_id = g.id and vm.user_id = $2 where g.id = $1"
            ),
            ReadsAll::Bound,
            see_group,
        )
        .await;
    }

    /// `sql_privacy_shows_group!`, which the console and the audit log go by, agrees with
    /// [`hidden_by_privacy`], deleted groups included.
    #[sqlx::test(migrator = "crate::db::MIGRATOR")]
    #[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
    async fn the_sql_for_privacy_alone_agrees_with_the_rule(db: sqlx::PgPool) {
        assert_sql_agrees(
            db,
            concat!(
                "select ",
                sql_privacy_shows_group!("$3"),
                " from groups g left join group_members vm \
                 on vm.group_id = g.id and vm.user_id = $2 where g.id = $1"
            ),
            ReadsAll::Bound,
            |g, a| yes_or_no(!hidden_by_privacy(g, a)),
        )
        .await;
    }

    /// `sql_notification_visible!` for a notification about the group itself (no post) agrees
    /// with [`show_group_notification`], with whether the recipient reads every group taken from
    /// their own row, as the notification queries take it.
    #[sqlx::test(migrator = "crate::db::MIGRATOR")]
    #[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
    async fn the_sql_for_showing_group_notifications_agrees_with_the_rule(db: sqlx::PgPool) {
        assert_sql_agrees(
            db,
            concat!(
                "select ",
                sql_notification_visible!(sql_reads_every_group!("nr")),
                " from groups g join users nr on nr.id = $2 left join group_members vm \
                 on vm.group_id = g.id and vm.user_id = $2 \
                 left join posts p on false left join post_subscriptions s on false \
                 left join comments c on false left join comments pc on false where g.id = $1"
            ),
            ReadsAll::FromTheirRow,
            |g, a| yes_or_no(show_group_notification(g, a)),
        )
        .await;
    }

    /// `sql_required_for!`, which the member list, the group page, leaving, removing and every
    /// insert of required members go by, agrees with [`required_for`] for every kind of
    /// requirement, list, sample group and sample person.
    #[sqlx::test(migrator = "crate::db::MIGRATOR")]
    #[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
    async fn the_sql_for_requirements_agrees_with_the_rule(db: sqlx::PgPool) {
        let creator: uuid::Uuid = sqlx::query_scalar(
            "insert into users (email, display_name, org_role) \
             values ('owner@example.test', 'Owner', 'owner') returning id",
        )
        .fetch_one(&db)
        .await
        .unwrap();
        let mut people = Vec::new();
        for is_sample in [false, true] {
            let id: uuid::Uuid = sqlx::query_scalar(
                "insert into users (email, display_name, org_role, is_sample) \
                 values ($1, 'Someone', 'member', $2) returning id",
            )
            .bind(format!("person-{is_sample}@example.test"))
            .bind(is_sample)
            .fetch_one(&db)
            .await
            .unwrap();
            people.push((id, is_sample));
        }
        let sql = concat!(
            "select ",
            sql_required_for!("$2", "u.is_sample"),
            " from groups g, users u where g.id = $1 and u.id = $2"
        );
        let requirements = [
            None,
            Some(RequiredScope::Everyone),
            Some(RequiredScope::People),
        ];
        for group_is_sample in [false, true] {
            for requirement in requirements {
                for on_list in [false, true] {
                    let mut tx = db.begin().await.unwrap();
                    let group: uuid::Uuid = sqlx::query_scalar(
                        "insert into groups (name, privacy, posting, created_by, is_sample) \
                         values ('Design', 'open', 'members', $1, $2) returning id",
                    )
                    .bind(creator)
                    .bind(group_is_sample)
                    .fetch_one(&mut *tx)
                    .await
                    .unwrap();
                    if let Some(scope) = requirement {
                        sqlx::query(
                            "insert into group_requirements (group_id, scope) values ($1, $2)",
                        )
                        .bind(group)
                        .bind(scope.as_str())
                        .execute(&mut *tx)
                        .await
                        .unwrap();
                        if on_list {
                            for (person, _) in &people {
                                sqlx::query(
                                    "insert into group_required_people (group_id, user_id) \
                                     values ($1, $2)",
                                )
                                .bind(group)
                                .bind(person)
                                .execute(&mut *tx)
                                .await
                                .unwrap();
                            }
                        }
                    }
                    for (person, person_is_sample) in &people {
                        let covered: bool = sqlx::query_scalar(sql)
                            .bind(group)
                            .bind(person)
                            .fetch_one(&mut *tx)
                            .await
                            .unwrap();
                        assert_eq!(
                            covered,
                            required_for(
                                requirement,
                                on_list && requirement.is_some(),
                                group_is_sample,
                                *person_is_sample
                            ),
                            "{requirement:?}, on the list {on_list}, sample group \
                             {group_is_sample}, sample person {person_is_sample}"
                        );
                    }
                    tx.rollback().await.unwrap();
                }
            }
        }
    }

    /// Where a query checked by [`assert_sql_agrees`] learns whether the person reads every
    /// group.
    #[derive(Clone, Copy, PartialEq, Eq)]
    enum ReadsAll {
        /// `$3`, bound to [`reads_every_group`] of their role, as queries for the caller do.
        Bound,
        /// Their own `users` row ([`sql_reads_every_group!`]), as queries about others do.
        FromTheirRow,
    }

    /// Checks that `sql` (which answers for group `$1` and person `$2`, learning whether they
    /// read every group as `reads_all` says) agrees with `rule` for every kind of group that can
    /// be stored, posting mode, group role and organisation role.
    async fn assert_sql_agrees(
        db: sqlx::PgPool,
        sql: &'static str,
        reads_all: ReadsAll,
        rule: fn(&GroupFacts, &Actor) -> Decision,
    ) {
        let mut people = Vec::new();
        for (n, org_role) in EVERYONE.into_iter().enumerate() {
            for (m, group_role) in GROUP_ROLES.into_iter().enumerate() {
                let id: uuid::Uuid = sqlx::query_scalar(
                    "insert into users (email, display_name, org_role) values ($1, $2, $3) \
                     returning id",
                )
                .bind(format!("person-{n}-{m}@example.test"))
                .bind(format!("Person {n} {m}"))
                .bind(org_role.as_str())
                .fetch_one(&db)
                .await
                .unwrap();
                people.push((
                    id,
                    Actor {
                        org_role,
                        group_role,
                    },
                ));
            }
        }
        // An archived company group can't be stored. Each kind, deleted or not.
        let kinds = KINDS.into_iter().filter(|kind| *kind != "company archived");
        for (kind, deleted) in kinds.flat_map(|kind| [(kind, false), (kind, true)]) {
            for posting in ANY_POSTING {
                let facts = GroupFacts {
                    deleted,
                    ..group(kind, posting)
                };
                // Rolled back, so the next company group doesn't meet this one.
                let mut tx = db.begin().await.unwrap();
                let group: uuid::Uuid = sqlx::query_scalar(
                    "insert into groups \
                         (name, privacy, posting, is_company, created_by, archived_at, deleted_at) \
                     values ($1, $2, $3, $4, $5, case when $6 then now() end, \
                             case when $7 then now() end) returning id",
                )
                .bind(kind)
                .bind(facts.privacy.as_str())
                .bind(facts.posting.as_str())
                .bind(facts.is_company)
                .bind(people[0].0)
                .bind(facts.archived)
                .bind(facts.deleted)
                .fetch_one(&mut *tx)
                .await
                .unwrap();
                for (person, actor) in &people {
                    if let Some(role) = actor.group_role {
                        sqlx::query(
                            "insert into group_members (group_id, user_id, role) values ($1, $2, $3)",
                        )
                        .bind(group)
                        .bind(person)
                        .bind(role.as_str())
                        .execute(&mut *tx)
                        .await
                        .unwrap();
                    }
                }
                for (person, actor) in &people {
                    let mut query = sqlx::query_scalar(sql).bind(group).bind(person);
                    if reads_all == ReadsAll::Bound {
                        query = query.bind(reads_every_group(actor.org_role));
                    }
                    let allowed: bool = query.fetch_one(&mut *tx).await.unwrap();
                    assert_eq!(
                        allowed,
                        rule(&facts, actor).is_ok(),
                        "{kind} group, deleted {deleted}, posting {posting:?}, {actor:?}"
                    );
                }
                tx.rollback().await.unwrap();
            }
        }
    }

    /// One person for each organisation role, group role and status (active or not).
    async fn everyone_in_every_role(db: &sqlx::PgPool) -> Vec<(uuid::Uuid, Actor, bool)> {
        let mut people = Vec::new();
        for (n, org_role) in EVERYONE.into_iter().enumerate() {
            for (m, group_role) in GROUP_ROLES.into_iter().enumerate() {
                for active in [true, false] {
                    let id: uuid::Uuid = sqlx::query_scalar(
                        "insert into users (email, display_name, org_role, status, deactivated_at) \
                         values ($1, $2, $3, $4, case when $5 then null else now() end) \
                         returning id",
                    )
                    .bind(format!("person-{n}-{m}-{active}@example.test"))
                    .bind(format!("Person {n} {m}"))
                    .bind(org_role.as_str())
                    .bind(if active { "active" } else { "deactivated" })
                    .bind(active)
                    .fetch_one(db)
                    .await
                    .unwrap();
                    let actor = Actor {
                        org_role,
                        group_role,
                    };
                    people.push((id, actor, active));
                }
            }
        }
        people
    }

    /// A group of `kind` with `people` in their roles, in `tx`.
    async fn stored_group(
        tx: &mut sqlx::PgConnection,
        kind: &str,
        facts: &GroupFacts,
        people: &[(uuid::Uuid, Actor, bool)],
    ) -> uuid::Uuid {
        let group: uuid::Uuid = sqlx::query_scalar(
            "insert into groups \
                 (name, privacy, posting, is_company, created_by, archived_at, deleted_at) \
             values ($1, $2, $3, $4, $5, case when $6 then now() end, \
                     case when $7 then now() end) returning id",
        )
        .bind(kind)
        .bind(facts.privacy.as_str())
        .bind(facts.posting.as_str())
        .bind(facts.is_company)
        .bind(people[0].0)
        .bind(facts.archived)
        .bind(facts.deleted)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
        for (person, actor, _) in people {
            if let Some(role) = actor.group_role {
                sqlx::query(
                    "insert into group_members (group_id, user_id, role) values ($1, $2, $3)",
                )
                .bind(group)
                .bind(person)
                .bind(role.as_str())
                .execute(&mut *tx)
                .await
                .unwrap();
            }
        }
        group
    }

    /// Gives `person` the subscription `state` to `post` (`None`: no row).
    async fn set_subscription(
        tx: &mut sqlx::PgConnection,
        post: uuid::Uuid,
        person: uuid::Uuid,
        state: Option<&str>,
    ) {
        sqlx::query("delete from post_subscriptions where post_id = $1 and user_id = $2")
            .bind(post)
            .bind(person)
            .execute(&mut *tx)
            .await
            .unwrap();
        if let Some(state) = state {
            sqlx::query(
                "insert into post_subscriptions (post_id, user_id, state) values ($1, $2, $3)",
            )
            .bind(post)
            .bind(person)
            .bind(state)
            .execute(&mut *tx)
            .await
            .unwrap();
        }
    }

    /// `sql_notify!`, which decides who notifications are written for, agrees with [`notify`] for
    /// every kind of group that can be stored, group role, organisation role, status and
    /// subscription, for the actor and for everyone else.
    #[sqlx::test(migrator = "crate::db::MIGRATOR")]
    #[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
    async fn the_sql_for_notifying_agrees_with_the_rule(db: sqlx::PgPool) {
        let people = everyone_in_every_role(&db).await;
        let kinds = KINDS.into_iter().filter(|kind| *kind != "company archived");
        for (kind, deleted) in kinds.flat_map(|kind| [(kind, false), (kind, true)]) {
            let facts = GroupFacts {
                deleted,
                ..group(kind, GroupPosting::Members)
            };
            let mut tx = db.begin().await.unwrap();
            let group = stored_group(&mut tx, kind, &facts, &people).await;
            let post: uuid::Uuid = sqlx::query_scalar(
                "insert into posts (group_id, author_id, body) values ($1, $2, 'Post') \
                 returning id",
            )
            .bind(group)
            .bind(people[0].0)
            .fetch_one(&mut *tx)
            .await
            .unwrap();
            for (person, actor, active) in &people {
                for state in [None, Some("following"), Some("unfollowed"), Some("muted")] {
                    set_subscription(&mut tx, post, *person, state).await;
                    for is_actor in [true, false] {
                        let acting = if is_actor { *person } else { people[0].0 };
                        let told: bool = sqlx::query_scalar(concat!(
                            "select ",
                            sql_notify!("$3"),
                            " from users u cross join posts p join groups g on g.id = p.group_id \
                             left join group_members vm on vm.group_id = g.id and vm.user_id = u.id \
                             left join post_subscriptions s on s.post_id = p.id and s.user_id = u.id \
                             where p.id = $1 and u.id = $2"
                        ))
                        .bind(post)
                        .bind(person)
                        .bind(acting)
                        .fetch_one(&mut *tx)
                        .await
                        .unwrap();
                        // The first person is the actor whenever someone else is asked about.
                        let is_actor = is_actor || *person == people[0].0;
                        let muted = state == Some("muted");
                        assert_eq!(
                            told,
                            notify(&facts, actor, is_actor, *active, muted),
                            "{kind} group, deleted {deleted}, {actor:?}, active {active}, \
                             actor {is_actor}, {state:?}"
                        );
                    }
                }
            }
            tx.rollback().await.unwrap();
        }
    }

    /// `sql_notification_visible!`, which the notification list and unread counts filter by,
    /// agrees with [`show_notification`] for every kind of group that can be stored, group role,
    /// organisation role and subscription, and for posts, comments and replies deleted or not,
    /// replies under a comment a moderator removed included (they still show). So does
    /// `sql_content_readable!`, which decides whether a dismissed report's notification links to
    /// what was reported, with [`link_moderated_content`].
    #[sqlx::test(migrator = "crate::db::MIGRATOR")]
    #[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
    async fn the_sql_for_showing_notifications_agrees_with_the_rule(db: sqlx::PgPool) {
        let people = everyone_in_every_role(&db).await;
        let author = people[0].0;
        let kinds = KINDS.into_iter().filter(|kind| *kind != "company archived");
        for (kind, deleted) in kinds.flat_map(|kind| [(kind, false), (kind, true)]) {
            let facts = GroupFacts {
                deleted,
                ..group(kind, GroupPosting::Members)
            };
            let mut tx = db.begin().await.unwrap();
            let group = stored_group(&mut tx, kind, &facts, &people).await;
            // What a notification can be about, and whether it's still there: (post deleted,
            // comment deleted, the reply's top-level comment: "live", "deleted" by its author or
            // "removed" by a moderator); `None` for no comment or no parent.
            let contents: [(bool, Option<bool>, Option<&str>); 9] = [
                (false, None, None),
                (true, None, None),
                (false, Some(false), None),
                (false, Some(true), None),
                (false, Some(false), Some("live")),
                (false, Some(false), Some("deleted")),
                (false, Some(false), Some("removed")),
                (false, Some(true), Some("removed")),
                (true, Some(false), Some("live")),
            ];
            for (post_deleted, comment, parent) in contents {
                let post: uuid::Uuid = sqlx::query_scalar(
                    "insert into posts (group_id, author_id, body, deleted_at) \
                     values ($1, $2, 'Post', case when $3 then now() end) returning id",
                )
                .bind(group)
                .bind(author)
                .bind(post_deleted)
                .fetch_one(&mut *tx)
                .await
                .unwrap();
                let parent_id: Option<uuid::Uuid> = match parent {
                    None => None,
                    Some(state) => Some(
                        sqlx::query_scalar(
                            "insert into comments \
                                 (post_id, author_id, body, deleted_at, removed_by_moderator) \
                             values ($1, $2, 'Top', case when $3 <> 'live' then now() end, \
                                     $3 = 'removed') \
                             returning id",
                        )
                        .bind(post)
                        .bind(author)
                        .bind(state)
                        .fetch_one(&mut *tx)
                        .await
                        .unwrap(),
                    ),
                };
                let comment_id: Option<uuid::Uuid> = match comment {
                    None => None,
                    Some(deleted) => Some(
                        sqlx::query_scalar(
                            "insert into comments (post_id, parent_id, author_id, body, deleted_at) \
                             values ($1, $2, $3, 'Comment', case when $4 then now() end) \
                             returning id",
                        )
                        .bind(post)
                        .bind(parent_id)
                        .bind(author)
                        .bind(deleted)
                        .fetch_one(&mut *tx)
                        .await
                        .unwrap(),
                    ),
                };
                let content_visible =
                    !post_deleted && comment != Some(true) && parent != Some("deleted");
                for (person, actor, _) in &people {
                    for state in [None, Some("following"), Some("muted")] {
                        set_subscription(&mut tx, post, *person, state).await;
                        let shown: bool = sqlx::query_scalar(concat!(
                            "select ",
                            sql_notification_visible!(sql_reads_every_group!("nr")),
                            " from posts p join groups g on g.id = p.group_id \
                             join users nr on nr.id = $2 \
                             left join group_members vm on vm.group_id = g.id and vm.user_id = $2 \
                             left join post_subscriptions s on s.post_id = p.id and s.user_id = $2 \
                             left join comments c on c.id = $3 \
                             left join comments pc on pc.id = c.parent_id \
                             where p.id = $1"
                        ))
                        .bind(post)
                        .bind(person)
                        .bind(comment_id)
                        .fetch_one(&mut *tx)
                        .await
                        .unwrap();
                        let muted = state == Some("muted");
                        assert_eq!(
                            shown,
                            show_notification(&facts, actor, content_visible, muted),
                            "{kind} group, deleted {deleted}, {actor:?}, post deleted \
                             {post_deleted}, comment {comment:?}, parent {parent:?}, {state:?}"
                        );
                        let readable: bool = sqlx::query_scalar(concat!(
                            "select ",
                            sql_content_readable!(sql_reads_every_group!("nr")),
                            " from posts p join groups g on g.id = p.group_id \
                             join users nr on nr.id = $2 \
                             left join group_members vm on vm.group_id = g.id and vm.user_id = $2 \
                             left join comments c on c.id = $3 \
                             left join comments pc on pc.id = c.parent_id \
                             where p.id = $1"
                        ))
                        .bind(post)
                        .bind(person)
                        .bind(comment_id)
                        .fetch_one(&mut *tx)
                        .await
                        .unwrap();
                        assert_eq!(
                            readable,
                            link_moderated_content(&facts, actor, true, content_visible),
                            "readable: {kind} group, deleted {deleted}, {actor:?}, post deleted \
                             {post_deleted}, comment {comment:?}, parent {parent:?}, {state:?}"
                        );
                    }
                }
            }
            tx.rollback().await.unwrap();
        }
    }

    /// `sql_sees_message!`, which every chat list, page, preview and count filters by, agrees
    /// with [`read_conversation`] and [`see_message`] for members whose history starts before,
    /// at and after a message, and for someone who isn't a member.
    #[sqlx::test(migrator = "crate::db::MIGRATOR")]
    #[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
    async fn the_sql_for_seeing_messages_agrees_with_the_rules(db: sqlx::PgPool) {
        let author: uuid::Uuid = sqlx::query_scalar(
            "insert into users (id, email, display_name, org_role) \
             values (uuidv7(), 'author@example.com', 'Author', 'member') returning id",
        )
        .fetch_one(&db)
        .await
        .unwrap();
        let conversation = uuid::Uuid::now_v7();
        sqlx::query("insert into conversations (id, kind, last_seq) values ($1, 'group', 3)")
            .bind(conversation)
            .execute(&db)
            .await
            .unwrap();
        let mut messages = Vec::new();
        for seq in 1..=3_i64 {
            let id = uuid::Uuid::now_v7();
            sqlx::query(
                "insert into chat_messages (id, conversation_id, seq, author_id, body) \
                 values ($1, $2, $3, $4, 'Hi')",
            )
            .bind(id)
            .bind(conversation)
            .bind(seq)
            .bind(author)
            .execute(&db)
            .await
            .unwrap();
            messages.push((id, seq));
        }
        const JOINED: i64 = 3;
        for history_from in [None, Some(0_i64), Some(1), Some(2), Some(3)] {
            let reader: uuid::Uuid = sqlx::query_scalar(
                "insert into users (id, email, display_name, org_role) \
                 values (uuidv7(), uuidv7() || '@example.com', 'Reader', 'member') returning id",
            )
            .fetch_one(&db)
            .await
            .unwrap();
            if let Some(from) = history_from {
                // Everyone joined at message 3, the earlier ones given the history down to
                // `from` (shared): where their history starts is what counts.
                sqlx::query(
                    "insert into conversation_members \
                         (conversation_id, user_id, role, history_from, joined_seq, \
                          last_read_seq, history) \
                     values ($1, $2, 'member', $3, $4, $4, \
                             case when $3 = $4 then 'since_joining' else 'shared' end)",
                )
                .bind(conversation)
                .bind(reader)
                .bind(from)
                .bind(JOINED)
                .execute(&db)
                .await
                .unwrap();
            }
            for &(message, seq) in &messages {
                let seen: bool = sqlx::query_scalar(concat!(
                    "select ",
                    sql_sees_message!(),
                    " from chat_messages msg \
                     left join conversation_members m \
                         on m.conversation_id = msg.conversation_id and m.user_id = $2 \
                     where msg.id = $1"
                ))
                .bind(message)
                .bind(reader)
                .fetch_one(&db)
                .await
                .unwrap();
                let member = history_from.map(|_| ChatRole::Member);
                let expected = read_conversation(member).is_ok()
                    && see_message(history_from.unwrap_or(i64::MAX), seq);
                assert_eq!(
                    seen, expected,
                    "history from {history_from:?}, message {seq}"
                );
            }
        }
    }

    /// `sql_can_read_chat_attachment!`, which `GET /media` serves chat attachments by, agrees
    /// with [`read_chat_attachment`] for members whose history starts before, at and after a
    /// message, someone who isn't a member, and messages deleted or not.
    #[sqlx::test(migrator = "crate::db::MIGRATOR")]
    #[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
    async fn the_sql_for_chat_attachments_agrees_with_the_rule(db: sqlx::PgPool) {
        let author: uuid::Uuid = sqlx::query_scalar(
            "insert into users (id, email, display_name, org_role) \
             values (uuidv7(), 'author@example.com', 'Author', 'member') returning id",
        )
        .fetch_one(&db)
        .await
        .unwrap();
        let conversation = uuid::Uuid::now_v7();
        sqlx::query("insert into conversations (id, kind, last_seq) values ($1, 'group', 4)")
            .bind(conversation)
            .execute(&db)
            .await
            .unwrap();
        // Messages 1 and 2 stay; 3 and 4 are deleted (by their author: erased).
        let mut messages = Vec::new();
        for seq in 1..=4_i64 {
            let id = uuid::Uuid::now_v7();
            let deleted = seq > 2;
            sqlx::query(
                "insert into chat_messages \
                     (id, conversation_id, seq, author_id, body, deleted_at, deleted_by) \
                 values ($1, $2, $3, $4, case when $5 then '' else 'Hi' end, \
                         case when $5 then now() end, case when $5 then $4 end)",
            )
            .bind(id)
            .bind(conversation)
            .bind(seq)
            .bind(author)
            .bind(deleted)
            .execute(&db)
            .await
            .unwrap();
            messages.push((id, seq, deleted));
        }
        const JOINED: i64 = 4;
        for history_from in [None, Some(0_i64), Some(1), Some(2), Some(3), Some(4)] {
            let reader: uuid::Uuid = sqlx::query_scalar(
                "insert into users (id, email, display_name, org_role) \
                 values (uuidv7(), uuidv7() || '@example.com', 'Reader', 'owner') returning id",
            )
            .fetch_one(&db)
            .await
            .unwrap();
            if let Some(from) = history_from {
                // Everyone joined at message 4, the earlier ones given the history down to
                // `from` (shared): where their history starts is what counts.
                sqlx::query(
                    "insert into conversation_members \
                         (conversation_id, user_id, role, history_from, joined_seq, \
                          last_read_seq, history) \
                     values ($1, $2, 'member', $3, $4, $4, \
                             case when $3 = $4 then 'since_joining' else 'shared' end)",
                )
                .bind(conversation)
                .bind(reader)
                .bind(from)
                .bind(JOINED)
                .execute(&db)
                .await
                .unwrap();
            }
            for &(message, seq, deleted) in &messages {
                let readable: bool = sqlx::query_scalar(concat!(
                    "select ",
                    sql_can_read_chat_attachment!(),
                    " from chat_messages msg \
                     left join conversation_members m \
                         on m.conversation_id = msg.conversation_id and m.user_id = $2 \
                     where msg.id = $1"
                ))
                .bind(message)
                .bind(reader)
                .fetch_one(&db)
                .await
                .unwrap();
                let member = history_from.map(|_| ChatRole::Member);
                let sees = see_message(history_from.unwrap_or(i64::MAX), seq);
                assert_eq!(
                    readable,
                    read_chat_attachment(member, sees, deleted),
                    "history from {history_from:?}, message {seq}, deleted {deleted}"
                );
            }
        }
    }
}

#[cfg(test)]
mod moderation_tests {
    //! Reporting follows reading, and moderating follows who answers for the content. Group
    //! tables have one row per kind of group and one letter per group role (admin, moderator,
    //! member, not a member): `Y` allowed, `N` not found (404), `F` forbidden (403).

    use super::*;

    const EVERYONE: [OrgRole; 3] = [OrgRole::Owner, OrgRole::Admin, OrgRole::Member];
    const ORG_ADMINS: [OrgRole; 2] = [OrgRole::Owner, OrgRole::Admin];
    const GROUP_ROLES: [Option<GroupRole>; 4] = [
        Some(GroupRole::Admin),
        Some(GroupRole::Moderator),
        Some(GroupRole::Member),
        None,
    ];
    const KINDS: [(GroupPrivacy, bool, &str); 4] = [
        (GroupPrivacy::Open, false, "open"),
        (GroupPrivacy::Closed, false, "closed"),
        (GroupPrivacy::Secret, false, "secret"),
        (GroupPrivacy::Open, true, "company"),
    ];

    fn letter(decision: Decision) -> char {
        match decision {
            Ok(()) => 'Y',
            Err(Denied::NotFound) => 'N',
            Err(Denied::Forbidden(_)) => 'F',
            Err(other) => panic!("reporting and moderating never answer {other:?}"),
        }
    }

    /// `rule`'s letters for each kind of group (archived or not, with either posting mode, and
    /// each of `org_roles`: none of them changes the answer), one per group role.
    fn table(
        org_roles: &[OrgRole],
        rule: impl Fn(&GroupFacts, &Actor) -> Decision,
    ) -> Vec<(&'static str, String)> {
        KINDS
            .iter()
            .map(|&(privacy, is_company, name)| {
                let mut answers = Vec::new();
                for archived in [false, true] {
                    for posting in [GroupPosting::Members, GroupPosting::Admins] {
                        for &org_role in org_roles {
                            let group = GroupFacts {
                                privacy,
                                posting,
                                is_company,
                                archived,
                                deleted: false,
                            };
                            let letters: String = GROUP_ROLES
                                .iter()
                                .map(|&group_role| {
                                    letter(rule(
                                        &group,
                                        &Actor {
                                            org_role,
                                            group_role,
                                        },
                                    ))
                                })
                                .collect();
                            answers.push(letters);
                        }
                    }
                }
                answers.dedup();
                assert_eq!(answers.len(), 1, "{name}: {answers:?}");
                (name, answers.remove(0))
            })
            .collect()
    }

    fn expected(rows: [(&'static str, &str); 4]) -> Vec<(&'static str, String)> {
        rows.iter()
            .map(|(kind, letters)| (*kind, letters.split_whitespace().collect()))
            .collect()
    }

    #[test]
    fn people_report_posts_they_can_read_but_not_their_own() {
        assert_eq!(
            table(&[OrgRole::Member], |group, actor| report_post(
                group, actor, false
            )),
            expected([
                ("open", "Y Y Y Y"),
                ("closed", "Y Y Y N"),
                ("secret", "Y Y Y N"),
                ("company", "Y Y Y Y"),
            ])
        );
        assert_eq!(
            table(&[OrgRole::Member], |group, actor| report_post(
                group, actor, true
            )),
            expected([
                ("open", "F F F F"),
                ("closed", "F F F N"),
                ("secret", "F F F N"),
                ("company", "F F F F"),
            ])
        );
        // Owners and admins read every group.
        assert_eq!(
            table(&ORG_ADMINS, |group, actor| report_post(group, actor, false)),
            expected([
                ("open", "Y Y Y Y"),
                ("closed", "Y Y Y Y"),
                ("secret", "Y Y Y Y"),
                ("company", "Y Y Y Y"),
            ])
        );
        assert_eq!(
            table(&ORG_ADMINS, |group, actor| report_post(group, actor, true)),
            expected([
                ("open", "F F F F"),
                ("closed", "F F F F"),
                ("secret", "F F F F"),
                ("company", "F F F F"),
            ])
        );
    }

    #[test]
    fn people_report_comments_they_can_read_but_not_their_own() {
        assert_eq!(
            table(&[OrgRole::Member], |group, actor| report_comment(
                group, actor, false
            )),
            expected([
                ("open", "Y Y Y Y"),
                ("closed", "Y Y Y N"),
                ("secret", "Y Y Y N"),
                ("company", "Y Y Y Y"),
            ])
        );
        assert_eq!(
            table(&[OrgRole::Member], |group, actor| report_comment(
                group, actor, true
            )),
            expected([
                ("open", "F F F F"),
                ("closed", "F F F N"),
                ("secret", "F F F N"),
                ("company", "F F F F"),
            ])
        );
        // Owners and admins read every group.
        assert_eq!(
            table(&ORG_ADMINS, |group, actor| report_comment(
                group, actor, false
            )),
            expected([
                ("open", "Y Y Y Y"),
                ("closed", "Y Y Y Y"),
                ("secret", "Y Y Y Y"),
                ("company", "Y Y Y Y"),
            ])
        );
        assert_eq!(
            table(&ORG_ADMINS, |group, actor| report_comment(
                group, actor, true
            )),
            expected([
                ("open", "F F F F"),
                ("closed", "F F F F"),
                ("secret", "F F F F"),
                ("company", "F F F F"),
            ])
        );
    }

    #[test]
    fn members_report_messages_in_their_history_but_not_their_own() {
        let members = [Some(ChatRole::Admin), Some(ChatRole::Member), None];
        let mut answers = Vec::new();
        for member in members {
            for sees in [true, false] {
                for is_author in [false, true] {
                    answers.push(letter(report_message(member, sees, is_author)));
                }
            }
        }
        // Per member: (sees, not author), (sees, author), (unseen, not author), (unseen, author).
        assert_eq!(
            answers.iter().collect::<String>(),
            ["YFNN", "YFNN", "NNNN"].concat()
        );
    }

    #[test]
    fn owners_and_admins_moderate_the_organisation_and_group_moderators_their_groups() {
        let scopes: Vec<(ModerationScope, ModerationScope)> = EVERYONE
            .into_iter()
            .map(|role| (moderation_scope(role, false), moderation_scope(role, true)))
            .collect();

        assert_eq!(
            scopes,
            [
                (ModerationScope::Organisation, ModerationScope::Organisation),
                (ModerationScope::Organisation, ModerationScope::Organisation),
                (ModerationScope::None, ModerationScope::Groups),
            ]
        );
        assert_eq!(letter(list_cases(ModerationScope::Organisation)), 'Y');
        assert_eq!(letter(list_cases(ModerationScope::Groups)), 'Y');
        assert_eq!(letter(list_cases(ModerationScope::None)), 'F');
    }

    /// One letter per group role (admin, moderator, member, not a member), for each
    /// organisation role (owner, admin, member).
    fn moderators(kind: ContentKind, is_author: bool) -> [String; 3] {
        moderators_of(kind, is_author, false)
    }

    /// As [`moderators`], for a group that's deleted or not.
    fn moderators_of(kind: ContentKind, is_author: bool, group_deleted: bool) -> [String; 3] {
        EVERYONE.map(|org_role| {
            GROUP_ROLES
                .iter()
                .map(|&group_role| {
                    letter(moderate_case(
                        kind,
                        org_role,
                        group_role,
                        is_author,
                        group_deleted,
                    ))
                })
                .collect()
        })
    }

    #[test]
    fn a_deleted_groups_cases_stay_with_org_admins_and_leave_its_moderators() {
        // Its moderators can't see the group while it's deleted; a restore gives them back.
        for kind in [ContentKind::Post, ContentKind::Comment] {
            assert_eq!(
                moderators_of(kind, false, true),
                ["YYYY", "YYYY", "NNNN"],
                "{kind:?}"
            );
            assert_eq!(
                moderators_of(kind, true, true),
                ["NNNN", "NNNN", "NNNN"],
                "{kind:?}"
            );
        }
    }

    #[test]
    fn posts_and_comments_are_moderated_by_org_admins_and_the_groups_admins_and_moderators() {
        for kind in [ContentKind::Post, ContentKind::Comment] {
            assert_eq!(
                moderators(kind, false),
                ["YYYY", "YYYY", "YYNN"],
                "{kind:?}"
            );
        }
    }

    #[test]
    fn chat_messages_are_moderated_by_org_owners_and_admins_only() {
        assert_eq!(
            moderators(ContentKind::Message, false),
            ["YYYY", "YYYY", "NNNN"]
        );
    }

    #[test]
    fn nobody_moderates_their_own_content() {
        for kind in [
            ContentKind::Post,
            ContentKind::Comment,
            ContentKind::Message,
        ] {
            assert_eq!(moderators(kind, true), ["NNNN", "NNNN", "NNNN"], "{kind:?}");
        }
    }

    #[test]
    fn moderators_see_a_cases_group_as_they_see_the_group() {
        let sees = |group: &GroupFacts, actor: &Actor| {
            if see_case_group(group, actor) {
                Ok(())
            } else {
                Err(Denied::NotFound)
            }
        };
        assert_eq!(
            table(&[OrgRole::Member], sees),
            expected([
                ("open", "Y Y Y Y"),
                ("closed", "Y Y Y Y"),
                ("secret", "Y Y Y N"),
                ("company", "Y Y Y Y"),
            ])
        );
        // Owners and admins see every group, so every case names its group to them.
        assert_eq!(
            table(&ORG_ADMINS, sees),
            expected([
                ("open", "Y Y Y Y"),
                ("closed", "Y Y Y Y"),
                ("secret", "Y Y Y Y"),
                ("company", "Y Y Y Y"),
            ])
        );
    }

    #[test]
    fn lists_show_what_was_reported_except_chat_messages_whose_opening_is_audited() {
        for kind in [
            ContentKind::Post,
            ContentKind::Comment,
            ContentKind::Message,
        ] {
            let message = kind == ContentKind::Message;
            assert_eq!(list_shows_case_content(kind), !message, "{kind:?}");
            assert_eq!(audit_case_view(kind), message, "{kind:?}");
        }
    }

    /// `sql_moderates_any_case!`, which lists and counts the cases of organisation owners and
    /// admins, agrees with [`moderate_case`] for them, in every kind of content, as author or not.
    #[sqlx::test(migrator = "crate::db::MIGRATOR")]
    #[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
    async fn the_sql_for_organisation_moderators_agrees_with_the_rules(db: sqlx::PgPool) {
        for kind in [
            ContentKind::Post,
            ContentKind::Comment,
            ContentKind::Message,
        ] {
            for org_role in [OrgRole::Owner, OrgRole::Admin] {
                for is_author in [false, true] {
                    let answer: bool = sqlx::query_scalar(concat!(
                        "select ",
                        sql_moderates_any_case!("$1"),
                        " from (select case when $2 then $1::uuid else uuidv7() end \
                                as author_id) mc"
                    ))
                    .bind(uuid::Uuid::now_v7())
                    .bind(is_author)
                    .fetch_one(&db)
                    .await
                    .unwrap();
                    assert_eq!(
                        answer,
                        moderate_case(kind, org_role, None, is_author, false).is_ok(),
                        "{kind:?}, {org_role:?}, author {is_author}"
                    );
                }
            }
        }
    }

    /// `sql_moderates_group_case!`, which lists a group moderator's cases, agrees with
    /// [`moderate_case`] for people whose organisation role is member, in every group role and
    /// kind of content, as author or not.
    #[sqlx::test(migrator = "crate::db::MIGRATOR")]
    #[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
    async fn the_sql_for_group_moderators_agrees_with_the_rules(db: sqlx::PgPool) {
        for kind in [
            ContentKind::Post,
            ContentKind::Comment,
            ContentKind::Message,
        ] {
            for group_role in GROUP_ROLES {
                for (is_author, deleted) in [(false, false), (true, false), (false, true)] {
                    let role = group_role.map(GroupRole::as_str);
                    let answer: bool = sqlx::query_scalar(concat!(
                        "select coalesce((select ",
                        sql_moderates_group_case!(),
                        " from (select $1::text as content_kind, \
                                       case when $3 then $4::uuid else uuidv7() end as author_id) mc \
                          join (select $4::uuid as user_id, $2::text as role) gm \
                            on gm.role is not null \
                          cross join (select case when $5 then now() end as deleted_at) mg), \
                          false)"
                    ))
                    .bind(kind.as_str())
                    .bind(role)
                    .bind(is_author)
                    .bind(uuid::Uuid::now_v7())
                    .bind(deleted)
                    .fetch_one(&db)
                    .await
                    .unwrap();
                    assert_eq!(
                        answer,
                        moderate_case(kind, OrgRole::Member, group_role, is_author, deleted)
                            .is_ok(),
                        "{kind:?}, {group_role:?}, author {is_author}, deleted {deleted}"
                    );
                }
            }
        }
    }
}
