//! Generating a sample organisation: pure and deterministic, from a seed and the time of the
//! run. Nothing here touches the database; `write` stores the result.
//!
//! - **People** form one reporting tree: a chief executive, 8 executives, then directors,
//!   managers and individual contributors, each manager with 4–9 direct reports where the
//!   headcount allows.
//! - **Groups:** a closed group per department, open interest groups, and secret groups.
//! - **Posts** over the last 30 days, in working hours, in those groups and the company group,
//!   with views, comments and replies, reactions and a few polls by the groups' members.
//! - **Chats** over the last two weeks: one-to-ones between colleagues and small team groups, and
//!   a few with the owner adding sample data, so chat has something to show.
//!
//! Every body is checked with the server's own checks, so nothing is stored that the API would
//! refuse.

use std::collections::{HashMap, HashSet};

use anyhow::{Context, bail};
use rand::rngs::Xoshiro256PlusPlus;
use rand::seq::index;
use rand::{Rng, RngExt, SeedableRng};
use time::{Duration, OffsetDateTime, PrimitiveDateTime, Time, Weekday};
use uuid::Uuid;

use super::SampleDataCounts;
use super::names::{
    CITIES, DEPARTMENTS, Department, EMAIL_DOMAIN, FIRST_NAMES, HELP_WITH, HOBBIES,
    INTEREST_GROUPS, REPORTS_TO_DEPARTMENT, Reading, SAMPLE_GROUP_JOIN_NOTE, SAMPLE_GROUP_NOTE,
    SURNAMES, pronouns,
};
use super::photos;
use super::text::{self, Mention, Topic};
use crate::{chat, comments, posts, search};

/// The seed every run uses, so runs are reproducible.
pub const SEED: u64 = 0x0BEA_C0DE_5A3F_1E01;

/// The most direct reports a manager has, where the headcount allows.
pub const MAX_SPAN: usize = 9;
/// The fewest direct reports a manager of managers gives each of their managers.
pub const MIN_SPAN: usize = 4;

/// Seeded randomness, and the few shapes of it sample data needs.
pub(super) struct Dice {
    rng: Xoshiro256PlusPlus,
}

impl Dice {
    pub fn new(seed: u64) -> Self {
        Self {
            rng: Xoshiro256PlusPlus::seed_from_u64(seed),
        }
    }

    /// A number from 0 to `n - 1`.
    pub fn below(&mut self, n: usize) -> usize {
        self.rng.random_range(0..n)
    }

    /// A number from `low` to `high`, both included.
    pub fn range(&mut self, low: u32, high: u32) -> u32 {
        self.rng.random_range(low..=high)
    }

    /// True with probability `p`.
    pub fn chance(&mut self, p: f64) -> bool {
        self.rng.random_bool(p.clamp(0.0, 1.0))
    }

    /// A number from `low` to `high`.
    pub fn between(&mut self, low: f64, high: f64) -> f64 {
        low + (high - low) * self.rng.random::<f64>()
    }

    pub fn pick<'a, T>(&mut self, items: &'a [T]) -> &'a T {
        &items[self.below(items.len())]
    }

    /// An index into `weights`, each chosen in proportion to its weight.
    pub fn weighted(&mut self, weights: &[u32]) -> usize {
        let total: u32 = weights.iter().sum();
        let mut roll = self.rng.random_range(0..total);
        for (i, weight) in weights.iter().enumerate() {
            if roll < *weight {
                return i;
            }
            roll -= weight;
        }
        weights.len() - 1
    }

    /// `amount` different indices below `length`, in random order.
    pub fn sample(&mut self, length: usize, amount: usize) -> Vec<usize> {
        index::sample(&mut self.rng, length, amount.min(length)).into_vec()
    }

    /// A UUIDv7 for something created `at`, so ordering by ID follows time, as feeds and
    /// comments do.
    pub fn id_at(&mut self, at: OffsetDateTime) -> Uuid {
        let millis = u64::try_from(at.unix_timestamp_nanos() / 1_000_000).unwrap_or(0);
        let mut random = [0; 10];
        self.rng.fill_bytes(&mut random);
        uuid::Builder::from_unix_timestamp_millis(millis, &random).into_uuid()
    }

    /// A moment after `at`, about `mean` later on average (exponentially distributed), in whole
    /// seconds and never later than `latest`.
    pub fn after(
        &mut self,
        at: OffsetDateTime,
        mean: Duration,
        latest: OffsetDateTime,
    ) -> OffsetDateTime {
        let u: f64 = self.rng.random::<f64>();
        let seconds = (-(1.0 - u).ln() * mean.as_seconds_f64()).min(1e9) as i64 + 1;
        (at + Duration::seconds(seconds)).min(latest)
    }
}

/// A role in a group.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Role {
    Admin,
    Moderator,
    Member,
}

impl Role {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Admin => "admin",
            Self::Moderator => "moderator",
            Self::Member => "member",
        }
    }
}

/// A sample person.
#[derive(Debug, Clone)]
pub struct Person {
    pub id: Uuid,
    pub display_name: String,
    pub email: String,
    pub job_title: String,
    pub department: &'static str,
    pub location: &'static str,
    pub time_zone: &'static str,
    /// Hours from UTC in winter, for working hours.
    pub utc_offset: i64,
    pub pronouns: Option<&'static str>,
    pub bio: Option<String>,
    /// Their manager, by index; every manager comes before the people who report to them.
    pub manager: Option<usize>,
    pub created_at: OffsetDateTime,
    /// How their first name is usually read, so a photo of someone fits it.
    pub(super) reading: Reading,
    /// Their profile photo, by index into the photos bundled with the server
    /// ([`super::photos::BUNDLED`]); two thirds of people have one.
    pub photo: Option<usize>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Privacy {
    Open,
    Closed,
    Secret,
}

impl Privacy {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::Closed => "closed",
            Self::Secret => "secret",
        }
    }
}

/// A sample group.
#[derive(Debug, Clone)]
pub struct Group {
    pub id: Uuid,
    pub name: String,
    pub description: String,
    pub privacy: Privacy,
    /// Who created it, by index: its first admin.
    pub created_by: usize,
    pub created_at: OffsetDateTime,
    /// Its members by index, each once, with their roles.
    pub members: Vec<(usize, Role)>,
    pub(super) topic: Topic,
    pub last_post_at: Option<OffsetDateTime>,
}

/// Where a post is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Place {
    /// The real company group, "Everyone", which every sample person joins.
    Company,
    /// A sample group, by index.
    Group(usize),
}

#[derive(Debug, Clone)]
pub struct Post {
    pub id: Uuid,
    pub place: Place,
    pub author: usize,
    /// As stored: checked with `posts::check_body`.
    pub body: String,
    /// Its reader's text, as posting stores it for search.
    pub plain_text: String,
    pub created_at: OffsetDateTime,
    /// Who it mentions and the hashtags it uses, as posting extracts them.
    pub mentions: Vec<Uuid>,
    pub hashtags: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct Poll {
    /// Its post, by index.
    pub post: usize,
    pub multiple_choice: bool,
    pub closes_at: Option<OffsetDateTime>,
    /// When its author closed it by hand.
    pub closed_at: Option<OffsetDateTime>,
    pub options: Vec<(Uuid, String)>,
}

#[derive(Debug, Clone)]
pub struct Comment {
    pub id: Uuid,
    pub post: usize,
    /// The top-level comment it replies to, by index.
    pub parent: Option<usize>,
    pub author: usize,
    /// As stored: checked as comments are.
    pub body: String,
    /// Its reader's text, as commenting stores it for search.
    pub plain_text: String,
    pub created_at: OffsetDateTime,
    pub mentions: Vec<Uuid>,
}

/// A reaction to a post or comment (`target`, by index).
#[derive(Debug, Clone)]
pub struct Reaction {
    pub target: usize,
    pub person: usize,
    pub kind: &'static str,
    pub at: OffsetDateTime,
}

#[derive(Debug, Clone)]
pub struct Vote {
    pub poll: usize,
    pub option: usize,
    pub person: usize,
    pub at: OffsetDateTime,
}

#[derive(Debug, Clone)]
pub struct View {
    pub post: usize,
    pub person: usize,
    pub at: OffsetDateTime,
}

/// A generated organisation, ready to be written. Indices refer to the vectors here.
#[derive(Debug, Clone, Default)]
pub struct SampleOrg {
    /// Managers before the people who report to them; the chief executive first.
    pub people: Vec<Person>,
    pub groups: Vec<Group>,
    pub posts: Vec<Post>,
    pub polls: Vec<Poll>,
    /// Top-level comments before their replies.
    pub comments: Vec<Comment>,
    pub post_reactions: Vec<Reaction>,
    pub comment_reactions: Vec<Reaction>,
    pub votes: Vec<Vote>,
    pub views: Vec<View>,
    pub chats: Vec<Chat>,
    /// Every chat's messages, each chat's in order.
    pub chat_messages: Vec<ChatMessage>,
    /// Reactions to chat messages (`target` is a message), by sample people in their chats.
    pub chat_reactions: Vec<Reaction>,
}

impl SampleOrg {
    pub fn counts(&self) -> SampleDataCounts {
        let count = |n: usize| i64::try_from(n).unwrap_or(i64::MAX);
        SampleDataCounts {
            people: count(self.people.len()),
            groups: count(self.groups.len()),
            posts: count(self.posts.len()),
            polls: count(self.polls.len()),
            comments: count(self.comments.len()),
            reactions: count(self.post_reactions.len() + self.comment_reactions.len()),
            votes: count(self.votes.len()),
            views: count(self.views.len()),
            conversations: count(self.chats.len()),
            messages: count(self.chat_messages.len()),
        }
    }
}

/// Who is in a sample chat, or wrote in one: a sample person, or the owner adding sample data.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Talker {
    Person(usize),
    Owner,
}

/// A sample chat: a one-to-one (`name` is `None` and there are two members) or a group.
#[derive(Debug, Clone)]
pub struct Chat {
    pub id: Uuid,
    pub direct: bool,
    pub name: Option<String>,
    /// Everyone in it; a group's first member is its admin.
    pub members: Vec<Talker>,
    /// How many of its messages each member (in `members`' order) has read.
    pub read: Vec<i64>,
    pub created_at: OffsetDateTime,
}

/// A message in a sample chat.
#[derive(Debug, Clone)]
pub struct ChatMessage {
    pub id: Uuid,
    pub chat: usize,
    /// Its number in the chat, from 1.
    pub seq: i64,
    /// Never the owner: sample data doesn't put words in a real person's mouth.
    pub author: Talker,
    /// Empty once it's deleted.
    pub body: String,
    pub created_at: OffsetDateTime,
    /// The earlier message of its chat it quotes, by index.
    pub reply_to: Option<usize>,
    /// When its author edited it.
    pub edited_at: Option<OffsetDateTime>,
    /// When its author deleted it: a tombstone, with nothing else.
    pub deleted_at: Option<OffsetDateTime>,
}

/// The reactions, with how often each is chosen.
const REACTIONS: [(&str, u32); 7] = [
    ("like", 50),
    ("love", 12),
    ("celebrate", 12),
    ("thanks", 9),
    ("insightful", 8),
    ("funny", 6),
    ("sad", 3),
];

/// Local hours people post in, with how often.
const WORKING_HOURS: [(u8, u32); 11] = [
    (8, 4),
    (9, 10),
    (10, 12),
    (11, 10),
    (12, 6),
    (13, 7),
    (14, 10),
    (15, 10),
    (16, 8),
    (17, 5),
    (18, 2),
];

/// Generates an organisation of `people` sample people (at least 20) from `seed`, with posts
/// over the 30 days before `now`.
pub fn generate(people: u32, seed: u64, now: OffsetDateTime) -> anyhow::Result<SampleOrg> {
    if people < 20 {
        bail!("sample data needs at least 20 people");
    }
    let now = now.replace_nanosecond(0).unwrap_or(now);
    let mut d = Dice::new(seed);
    let mut org = SampleOrg::default();
    let structure = build_people(&mut d, &mut org, people as usize, now);
    build_groups(&mut d, &mut org, &structure, now);
    build_posts(&mut d, &mut org, &structure, now)?;
    build_engagement(&mut d, &mut org, now)?;
    build_chats(&mut d, &mut org, &structure, now);
    build_chat_extras(&mut d, &mut org, now);
    photos::choose(&mut org.people, seed);
    Ok(org)
}

/// Who leads what, for groups and authors.
struct Structure {
    /// Index of the chief executive.
    ceo: usize,
    /// Each department's people by index, its head first, with the department.
    departments: Vec<(&'static Department, Vec<usize>)>,
    /// Department heads by index.
    heads: Vec<usize>,
    /// Whether each person manages anyone.
    manages: Vec<bool>,
}

/// Splits `total` in proportion to `weights` (largest remainders), giving each at least
/// `minimum` when there's enough to go round.
fn apportion(total: usize, weights: &[u32], minimum: usize) -> Vec<usize> {
    let sum: u32 = weights.iter().sum();
    let floor = minimum.min(total / weights.len().max(1));
    let rest = total - floor * weights.len();
    let exact: Vec<f64> = weights
        .iter()
        .map(|weight| rest as f64 * f64::from(*weight) / f64::from(sum))
        .collect();
    let mut shares: Vec<usize> = exact.iter().map(|share| *share as usize).collect();
    let mut left = rest - shares.iter().sum::<usize>();
    let mut order: Vec<usize> = (0..weights.len()).collect();
    order.sort_by(|a, b| {
        let fraction = |i: usize| exact[i] - exact[i].floor();
        fraction(*b).total_cmp(&fraction(*a)).then(a.cmp(b))
    });
    for i in order {
        if left == 0 {
            break;
        }
        shares[i] += 1;
        left -= 1;
    }
    shares.iter().map(|share| share + floor).collect()
}

fn build_people(d: &mut Dice, org: &mut SampleOrg, total: usize, now: OffsetDateTime) -> Structure {
    let mut names = NamePicker::default();
    let mut new_person =
        |d: &mut Dice, org: &mut SampleOrg, department: &'static str, manager: Option<usize>| {
            let city =
                &CITIES[d.weighted(&CITIES.iter().map(|city| city.weight).collect::<Vec<_>>())];
            let (display_name, email, reading) = names.next(d);
            let created_at = now
                - Duration::days(i64::from(d.range(35, 730)))
                - Duration::seconds(i64::from(d.range(0, 86_399)));
            let pronouns = d.chance(0.4).then(|| pronouns(reading, d.range(0, 9)));
            org.people.push(Person {
                id: d.id_at(created_at),
                display_name,
                email,
                job_title: String::new(),
                department,
                location: city.name,
                time_zone: city.time_zone,
                utc_offset: city.utc_offset,
                pronouns,
                bio: None,
                manager,
                created_at,
                reading,
                photo: None,
            });
            org.people.len() - 1
        };

    let ceo = new_person(d, org, "Leadership", None);
    let weights: Vec<u32> = DEPARTMENTS
        .iter()
        .map(|department| department.weight)
        .collect();
    let sizes = apportion(total - 1, &weights, 2);

    // Heads who report to the chief executive first, then those who report to another head, so
    // every manager comes before their reports.
    let mut head_of: HashMap<&str, usize> = HashMap::new();
    let reports_to = |name: &str| {
        REPORTS_TO_DEPARTMENT
            .iter()
            .find(|(department, _)| *department == name)
            .map(|(_, to)| *to)
    };
    for pass in [false, true] {
        for department in DEPARTMENTS {
            if reports_to(department.name).is_some() != pass {
                continue;
            }
            let manager = match reports_to(department.name) {
                Some(to) => head_of[to],
                None => ceo,
            };
            let head = new_person(d, org, department.name, Some(manager));
            head_of.insert(department.name, head);
        }
    }

    // Each department's tree below its head, breadth first.
    let mut departments = Vec::new();
    for (department, size) in DEPARTMENTS.iter().zip(&sizes) {
        let head = head_of[department.name];
        // Heads with another head reporting to them keep a place for them.
        let reserved = REPORTS_TO_DEPARTMENT
            .iter()
            .filter(|(_, to)| *to == department.name)
            .count();
        let mut members = vec![head];
        let mut queue = std::collections::VecDeque::from([(head, size - 1, MAX_SPAN - reserved)]);
        while let Some((manager, below, span)) = queue.pop_front() {
            for (share, is_manager) in split(d, below, span) {
                let person = new_person(d, org, department.name, Some(manager));
                members.push(person);
                if is_manager {
                    queue.push_back((person, share, MAX_SPAN));
                }
            }
        }
        departments.push((department, members));
    }

    let mut manages = vec![false; org.people.len()];
    for person in &org.people {
        if let Some(manager) = person.manager {
            manages[manager] = true;
        }
    }
    let heads: Vec<usize> = DEPARTMENTS
        .iter()
        .map(|department| head_of[department.name])
        .collect();
    name_roles(d, org, ceo, &departments, &manages);
    write_bios(d, org);
    Structure {
        ceo,
        departments,
        heads,
        manages,
    }
}

/// How `below` people are placed under a manager who may have up to `span` direct reports:
/// for each direct report, how many people go below them and whether they manage (a manager
/// gets at least [`MIN_SPAN`] people below them).
fn split(d: &mut Dice, below: usize, span: usize) -> Vec<(usize, bool)> {
    if below <= span {
        return vec![(0, false); below];
    }
    // Direct reports, leaving at least MIN_SPAN people to go below them.
    let most = span.min(8).min(below - MIN_SPAN).max(MIN_SPAN);
    let reports = d.range(MIN_SPAN as u32, most as u32) as usize;
    let rest = below - reports;
    let managers = (rest / MIN_SPAN).clamp(1, reports);
    // Share the rest among the managers as evenly as possible, with a little unevenness that
    // never takes anyone below MIN_SPAN.
    let mut shares = vec![rest / managers; managers];
    for share in shares.iter_mut().take(rest % managers) {
        *share += 1;
    }
    for _ in 0..managers {
        let from = d.below(managers);
        let to = d.below(managers);
        let amount = shares[from].saturating_sub(MIN_SPAN) / 5;
        shares[from] -= amount;
        shares[to] += amount;
    }
    let mut plan: Vec<(usize, bool)> = shares.into_iter().map(|share| (share, true)).collect();
    plan.extend(std::iter::repeat_n((0, false), reports - managers));
    plan
}

/// Job titles from where people sit in the tree.
fn name_roles(
    d: &mut Dice,
    org: &mut SampleOrg,
    ceo: usize,
    departments: &[(&'static Department, Vec<usize>)],
    manages: &[bool],
) {
    let mut manages_managers = vec![false; org.people.len()];
    for (index, person) in org.people.iter().enumerate() {
        if let Some(manager) = person.manager
            && manages[index]
        {
            manages_managers[manager] = true;
        }
    }
    org.people[ceo].job_title = "Chief Executive Officer".to_owned();
    for (department, members) in departments {
        let head = members[0];
        org.people[head].job_title = department.head_title.to_owned();
        for &person in &members[1..] {
            let noun = department.manager_noun;
            let title = if manages_managers[person] {
                if org.people[person].manager == Some(head) {
                    format!("{noun} Director")
                } else {
                    format!("Senior {noun} Manager")
                }
            } else if manages[person] {
                format!("{noun} Manager")
            } else {
                (*d.pick(department.roles)).to_owned()
            };
            org.people[person].job_title = title;
        }
    }
}

fn write_bios(d: &mut Dice, org: &mut SampleOrg) {
    for person in &mut org.people {
        if !d.chance(0.7) {
            continue;
        }
        let hobby = *d.pick(HOBBIES);
        let help = *d.pick(HELP_WITH);
        person.bio = Some(match d.below(3) {
            0 => format!(
                "{} in {}, based in {}. Outside work: {hobby}.",
                person.job_title, person.department, person.location
            ),
            1 => format!(
                "I work in {} from our {} office. Happy to help with {help}.",
                person.department, person.location
            ),
            _ => format!(
                "Based in {}. Ask me about {hobby}, or {help}.",
                person.location
            ),
        });
    }
}

/// Fictional names, each email address once.
#[derive(Default)]
struct NamePicker {
    emails: HashSet<String>,
}

impl NamePicker {
    fn next(&mut self, d: &mut Dice) -> (String, String, Reading) {
        let (first, first_ascii, reading) = *d.pick(FIRST_NAMES);
        let (surname, surname_ascii) = *d.pick(SURNAMES);
        let local = format!("{first_ascii}.{surname_ascii}");
        let mut email = format!("{local}@{EMAIL_DOMAIN}");
        let mut n = 2;
        while !self.emails.insert(email.clone()) {
            email = format!("{local}{n}@{EMAIL_DOMAIN}");
            n += 1;
        }
        (format!("{first} {surname}"), email, reading)
    }
}

fn build_groups(d: &mut Dice, org: &mut SampleOrg, structure: &Structure, now: OffsetDateTime) {
    let latest = now - Duration::days(31);
    let created = |d: &mut Dice, org: &SampleOrg, by: usize| {
        (org.people[by].created_at + Duration::hours(i64::from(d.range(1, 72)))).min(latest)
    };

    // A closed group per department: the head is admin, directors are moderators.
    for (department, members) in &structure.departments {
        let head = members[0];
        let roles = members
            .iter()
            .map(|&person| {
                let role = if person == head {
                    Role::Admin
                } else if org.people[person].manager == Some(head) && structure.manages[person] {
                    Role::Moderator
                } else {
                    Role::Member
                };
                (person, role)
            })
            .collect();
        let created_at = created(d, org, head);
        org.groups.push(Group {
            id: d.id_at(created_at),
            name: department.name.to_owned(),
            description: format!(
                "{} {SAMPLE_GROUP_NOTE} {SAMPLE_GROUP_JOIN_NOTE}",
                department.description
            ),
            privacy: Privacy::Closed,
            created_by: head,
            created_at,
            members: roles,
            topic: Topic::Department {
                name: department.name,
                hashtags: department.hashtags,
            },
            last_post_at: None,
        });
    }

    // Open interest groups: whoever likes the idea joins; one of them runs it.
    let interests = match org.people.len() {
        ..=100 => 3,
        101..=1000 => 5,
        _ => INTEREST_GROUPS.len(),
    };
    for &(name, description, hashtag, share) in &INTEREST_GROUPS[..interests] {
        let mut joined: Vec<usize> = (0..org.people.len())
            .filter(|_| d.chance(f64::from(share) / 100.0))
            .collect();
        while joined.len() < 3 {
            let person = d.below(org.people.len());
            if !joined.contains(&person) {
                joined.push(person);
            }
        }
        let admin = joined[d.below(joined.len())];
        let moderators = match joined.len() {
            ..=19 => 0,
            20..=99 => 1,
            _ => 2,
        };
        let mut roles: Vec<(usize, Role)> = joined
            .iter()
            .map(|&person| {
                (
                    person,
                    if person == admin {
                        Role::Admin
                    } else {
                        Role::Member
                    },
                )
            })
            .collect();
        let mut made = 0;
        while made < moderators {
            let pick = d.below(roles.len());
            if roles[pick].1 == Role::Member {
                roles[pick].1 = Role::Moderator;
                made += 1;
            }
        }
        let created_at = created(d, org, admin);
        org.groups.push(Group {
            id: d.id_at(created_at),
            name: name.to_owned(),
            description: format!("{description} {SAMPLE_GROUP_NOTE}"),
            privacy: Privacy::Open,
            created_by: admin,
            created_at,
            members: roles,
            topic: Topic::Interest(hashtag),
            last_post_at: None,
        });
    }

    // Secret groups: the leadership team, and (from 300 people) a project kept quiet for now.
    let mut leadership = vec![(structure.ceo, Role::Admin)];
    leadership.extend(structure.heads.iter().map(|&head| (head, Role::Member)));
    let created_at = created(d, org, structure.ceo);
    org.groups.push(Group {
        id: d.id_at(created_at),
        name: "Leadership team".to_owned(),
        description: format!(
            "The chief executive and the department heads: agendas, drafts and decisions in \
             progress. {SAMPLE_GROUP_NOTE}"
        ),
        privacy: Privacy::Secret,
        created_by: structure.ceo,
        created_at,
        members: leadership,
        topic: Topic::Leadership,
        last_post_at: None,
    });
    if org.people.len() >= 300 {
        let lead = structure.heads[DEPARTMENTS
            .iter()
            .position(|department| department.name == "Product")
            .unwrap_or(0)];
        let mut members = vec![(lead, Role::Admin)];
        for (department, people) in &structure.departments {
            if !["Engineering", "Design", "Product", "Marketing"].contains(&department.name) {
                continue;
            }
            let wanted = if department.name == "Engineering" {
                5
            } else {
                2
            };
            for i in d.sample(people.len() - 1, wanted) {
                let person = people[i + 1];
                if person != lead {
                    members.push((person, Role::Member));
                }
            }
        }
        let created_at = created(d, org, lead);
        org.groups.push(Group {
            id: d.id_at(created_at),
            name: "Project Lighthouse".to_owned(),
            description: format!(
                "A new product we're exploring. Please keep it to ourselves for now. \
                 {SAMPLE_GROUP_NOTE}"
            ),
            privacy: Privacy::Secret,
            created_by: lead,
            created_at,
            members,
            topic: Topic::Project,
            last_post_at: None,
        });
    }
}

/// A moment in the last 30 days when someone `utc_offset` hours from UTC would post: mostly
/// weekdays, in working hours.
fn working_time(d: &mut Dice, now: OffsetDateTime, utc_offset: i64) -> OffsetDateTime {
    let hours: Vec<u32> = WORKING_HOURS.iter().map(|(_, weight)| *weight).collect();
    for _ in 0..1000 {
        let day = (now - Duration::days(d.below(30) as i64)).date();
        let weekend = matches!(day.weekday(), Weekday::Saturday | Weekday::Sunday);
        if weekend && !d.chance(0.1) {
            continue;
        }
        let hour = WORKING_HOURS[d.weighted(&hours)].0;
        let time =
            Time::from_hms(hour, d.below(60) as u8, d.below(60) as u8).unwrap_or(Time::MIDNIGHT);
        let at = PrimitiveDateTime::new(day, time).assume_utc() - Duration::hours(utc_offset);
        if at < now - Duration::minutes(10) && at > now - Duration::days(30) {
            return at;
        }
    }
    now - Duration::hours(1)
}

/// The members of where a post is, by index.
fn members_of(org: &SampleOrg, place: Place) -> Vec<usize> {
    match place {
        Place::Company => (0..org.people.len()).collect(),
        Place::Group(group) => org.groups[group]
            .members
            .iter()
            .map(|(person, _)| *person)
            .collect(),
    }
}

fn mention(org: &SampleOrg, person: usize) -> Mention {
    Mention {
        name: org.people[person].display_name.clone(),
        id: org.people[person].id,
    }
}

fn build_posts(
    d: &mut Dice,
    org: &mut SampleOrg,
    structure: &Structure,
    now: OffsetDateTime,
) -> anyhow::Result<()> {
    let total = org.people.len() / 2;
    let company = (total * 8 / 100).max(2);
    let secret = (total * 5 / 100).max(1);
    let interest = total * 27 / 100;
    let departments = total - company - secret - interest;

    // Where each post goes.
    let mut places: Vec<Place> = vec![Place::Company; company];
    let sizes: Vec<u32> = structure
        .departments
        .iter()
        .map(|(_, members)| members.len() as u32)
        .collect();
    for (group, count) in apportion(departments, &sizes, 0).into_iter().enumerate() {
        places.extend(std::iter::repeat_n(Place::Group(group), count));
    }
    let interest_groups: Vec<usize> = (0..org.groups.len())
        .filter(|&group| org.groups[group].privacy == Privacy::Open)
        .collect();
    let secret_groups: Vec<usize> = (0..org.groups.len())
        .filter(|&group| org.groups[group].privacy == Privacy::Secret)
        .collect();
    for n in 0..interest {
        places.push(Place::Group(interest_groups[n % interest_groups.len()]));
    }
    for n in 0..secret {
        places.push(Place::Group(secret_groups[n % secret_groups.len()]));
    }

    // A few of them are polls.
    let poll_count = match org.people.len() {
        ..=100 => 2,
        101..=1000 => 5,
        _ => 12,
    };
    let mut poll_posts: HashSet<usize> = HashSet::new();
    poll_posts.insert(0); // one in the company group
    while poll_posts.len() < poll_count.min(places.len()) {
        let candidate = d.below(places.len());
        let secret = matches!(places[candidate], Place::Group(g) if org.groups[g].privacy == Privacy::Secret);
        if !secret {
            poll_posts.insert(candidate);
        }
    }

    let leaders: Vec<usize> = std::iter::once(structure.ceo)
        .chain(structure.heads.iter().copied())
        .collect();
    let mut drafts = Vec::with_capacity(places.len());
    for (n, place) in places.into_iter().enumerate() {
        let members = members_of(org, place);
        let (topic, author) = match place {
            Place::Company => (Topic::Company, *d.pick(&leaders)),
            Place::Group(group) => {
                let g = &org.groups[group];
                // Admins, moderators and managers post more often.
                let weights: Vec<u32> = g
                    .members
                    .iter()
                    .map(|&(person, role)| match role {
                        Role::Admin | Role::Moderator => 4,
                        Role::Member if structure.manages[person] => 3,
                        Role::Member => 1,
                    })
                    .collect();
                (g.topic, g.members[d.weighted(&weights)].0)
            }
        };
        let others: Vec<Mention> = d
            .sample(members.len(), 12)
            .into_iter()
            .map(|i| members[i])
            .filter(|&person| person != author)
            .map(|person| mention(org, person))
            .collect();
        let poll = poll_posts.contains(&n).then(|| text::poll(d, topic));
        let raw = match &poll {
            Some(poll) => poll.question.clone(),
            None => text::post(d, topic, &others),
        };
        let (body, extracted) = posts::check_body(&raw).map_err(|error| {
            anyhow::anyhow!("a sample post fails the body check: {error:?}: {raw:?}")
        })?;
        let created_at = working_time(d, now, org.people[author].utc_offset);
        drafts.push((
            Post {
                id: d.id_at(created_at),
                place,
                author,
                body,
                plain_text: search::stored_text(&extracted.plain_text),
                created_at,
                mentions: extracted.mentions,
                hashtags: extracted.hashtags,
            },
            poll,
        ));
    }
    // Oldest first, as they were written.
    drafts.sort_by_key(|(post, _)| (post.created_at, post.id));

    // The company group's first poll stays open, so everyone (real people too) can vote in it.
    let mut open_company_poll = false;
    for (post, poll) in drafts {
        let index = org.posts.len();
        if let Place::Group(group) = post.place {
            let last = &mut org.groups[group].last_post_at;
            *last = Some(last.map_or(post.created_at, |last| last.max(post.created_at)));
        }
        if let Some(poll) = poll {
            let keep_open = post.place == Place::Company && !open_company_poll;
            open_company_poll |= keep_open;
            let closes_at = match d.below(5) {
                _ if keep_open => None,
                0 | 1 => None,
                2 | 3 => Some(post.created_at + Duration::days(7)),
                _ => Some(post.created_at + Duration::days(3)),
            };
            let by_hand = post.created_at + Duration::days(2);
            let closed_at = (!keep_open
                && closes_at.is_none()
                && by_hand < now - Duration::hours(1)
                && d.chance(0.3))
            .then_some(by_hand);
            let options = poll
                .options
                .iter()
                .map(|option| (d.id_at(post.created_at), (*option).to_owned()))
                .collect();
            org.polls.push(Poll {
                post: index,
                multiple_choice: poll.multiple_choice,
                closes_at,
                closed_at,
                options,
            });
        }
        org.posts.push(post);
    }
    Ok(())
}

/// Chats over the two weeks before `now`: one-to-ones between colleagues in a department and
/// between people and their managers, groups of a manager and their team, and three one-to-ones
/// and a group with the owner adding sample data, whose messages they haven't read.
fn build_chats(d: &mut Dice, org: &mut SampleOrg, structure: &Structure, now: OffsetDateTime) {
    let mut pairs: HashSet<(usize, usize)> = HashSet::new();
    let mut directs: Vec<(usize, usize)> = Vec::new();
    let mut pair = |a: usize, b: usize, directs: &mut Vec<(usize, usize)>| {
        if a != b && pairs.insert((a.min(b), a.max(b))) {
            directs.push((a, b));
        }
    };
    for (_, people) in &structure.departments {
        for &person in people {
            if people.len() > 1 && d.chance(0.5) {
                let other = people[d.below(people.len())];
                pair(person, other, &mut directs);
            }
            if let Some(manager) = org.people[person].manager
                && d.chance(0.3)
            {
                pair(person, manager, &mut directs);
            }
        }
    }
    for (a, b) in directs {
        let members = vec![Talker::Person(a), Talker::Person(b)];
        add_chat(d, org, true, None, members, now);
    }
    let mut teams: HashMap<usize, Vec<usize>> = HashMap::new();
    for (person, p) in org.people.iter().enumerate() {
        if let Some(manager) = p.manager {
            teams.entry(manager).or_default().push(person);
        }
    }
    let mut managers: Vec<usize> = teams.keys().copied().collect();
    managers.sort_unstable();
    for manager in managers {
        let team = &teams[&manager];
        if team.len() < 2 || !d.chance(0.5) {
            continue;
        }
        let mut members = vec![Talker::Person(manager)];
        members.extend(
            team.iter()
                .take(chat::MAX_MEMBERS - 1)
                .map(|&p| Talker::Person(p)),
        );
        let name = d
            .chance(0.6)
            .then(|| (*d.pick(text::CHAT_NAMES)).to_owned());
        add_chat(d, org, false, name, members, now);
    }

    // The owner's: the chief executive and two others say hello, and a small group welcomes them.
    let mut others: Vec<usize> = d
        .sample(org.people.len(), 6)
        .into_iter()
        .filter(|&p| p != structure.ceo)
        .collect();
    others.truncate(5);
    for person in std::iter::once(structure.ceo).chain(others.iter().copied().take(2)) {
        add_chat(
            d,
            org,
            true,
            None,
            vec![Talker::Person(person), Talker::Owner],
            now,
        );
    }
    let mut welcome = vec![Talker::Person(structure.ceo), Talker::Owner];
    welcome.extend(others.iter().skip(2).map(|&p| Talker::Person(p)));
    add_chat(d, org, false, Some("Welcome crew".to_owned()), welcome, now);
}

/// Adds a chat of `members` with 3 to 12 messages by its sample people, started in the last two
/// weeks. Its sample people have read most of it, and at least up to their own last message
/// (sending marks a chat read); the owner has read none of it.
fn add_chat(
    d: &mut Dice,
    org: &mut SampleOrg,
    direct: bool,
    name: Option<String>,
    members: Vec<Talker>,
    now: OffsetDateTime,
) {
    let latest = now - Duration::seconds(30);
    let created_at = now
        - Duration::days(i64::from(d.range(1, 14)))
        - Duration::seconds(i64::from(d.range(0, 86_399)));
    let chat = org.chats.len();
    let authors: Vec<Talker> = members
        .iter()
        .copied()
        .filter(|talker| *talker != Talker::Owner)
        .collect();
    let count = d.range(3, 12);
    let mut last_own: HashMap<Talker, i64> = HashMap::new();
    let mut at = created_at;
    for seq in 1..=i64::from(count) {
        at = d.after(at, Duration::minutes(45), latest);
        let author = *d.pick(&authors);
        last_own.insert(author, seq);
        org.chat_messages.push(ChatMessage {
            id: d.id_at(at),
            chat,
            seq,
            author,
            body: text::chat_line(d),
            created_at: at,
            reply_to: None,
            edited_at: None,
            deleted_at: None,
        });
    }
    let total = i64::from(count);
    let read = members
        .iter()
        .map(|talker| {
            let read = match talker {
                Talker::Owner => 0,
                Talker::Person(_) if d.chance(0.7) => total,
                Talker::Person(_) => i64::from(d.range(0, count)),
            };
            read.max(last_own.get(talker).copied().unwrap_or(0))
        })
        .collect();
    org.chats.push(Chat {
        id: d.id_at(created_at),
        direct,
        name,
        members,
        read,
        created_at,
    });
}

/// What chats do besides talking (Bellatrix), so the apps have every state to show: in the
/// owner's group, its first message edited, its second-to-last deleted (a tombstone) and its last
/// a reply to the first; a reply in about one other chat in five; and reactions from the chat's
/// other sample people on about one message in five. Nothing in the owner's name.
fn build_chat_extras(d: &mut Dice, org: &mut SampleOrg, now: OffsetDateTime) {
    let latest = now - Duration::seconds(30);
    let mut by_chat: Vec<Vec<usize>> = vec![Vec::new(); org.chats.len()];
    for (index, message) in org.chat_messages.iter().enumerate() {
        by_chat[message.chat].push(index);
    }
    let owners_group = org
        .chats
        .iter()
        .position(|chat| !chat.direct && chat.members.contains(&Talker::Owner));
    for (chat, messages) in by_chat.iter().enumerate() {
        if Some(chat) == owners_group && messages.len() >= 3 {
            let (first, deleted, last) = (
                messages[0],
                messages[messages.len() - 2],
                messages[messages.len() - 1],
            );
            let sent = org.chat_messages[first].created_at;
            org.chat_messages[first].edited_at = Some(d.after(sent, Duration::minutes(5), latest));
            let sent = org.chat_messages[deleted].created_at;
            let message = &mut org.chat_messages[deleted];
            message.deleted_at = Some(d.after(sent, Duration::minutes(10), latest));
            message.body = String::new();
            if last != deleted {
                org.chat_messages[last].reply_to = Some(first);
            }
        } else if messages.len() >= 2 && d.chance(0.2) {
            let at = 1 + d.below(messages.len() - 1);
            let quoted = messages[d.below(at)];
            org.chat_messages[messages[at]].reply_to = Some(quoted);
        }
    }
    let weights: Vec<u32> = REACTIONS.iter().map(|(_, weight)| *weight).collect();
    for (index, message) in org.chat_messages.iter().enumerate() {
        if message.deleted_at.is_some() || !d.chance(0.2) {
            continue;
        }
        let others: Vec<usize> = org.chats[message.chat]
            .members
            .iter()
            .filter(|talker| **talker != message.author)
            .filter_map(|talker| match talker {
                Talker::Person(person) => Some(*person),
                Talker::Owner => None,
            })
            .collect();
        if others.is_empty() {
            continue;
        }
        let count = 1 + d.below(others.len().min(3));
        for chosen in d.sample(others.len(), count) {
            org.chat_reactions.push(Reaction {
                target: index,
                person: others[chosen],
                kind: REACTIONS[d.weighted(&weights)].0,
                at: d.after(message.created_at, Duration::hours(1), latest),
            });
        }
    }
}

fn build_engagement(d: &mut Dice, org: &mut SampleOrg, now: OffsetDateTime) -> anyhow::Result<()> {
    let latest = now - Duration::seconds(30);
    let reaction_weights: Vec<u32> = REACTIONS.iter().map(|(_, weight)| *weight).collect();
    let polls_by_post: HashMap<usize, usize> = org
        .polls
        .iter()
        .enumerate()
        .map(|(poll, p)| (p.post, poll))
        .collect();

    for post in 0..org.posts.len() {
        let (place, author, created_at) = {
            let p = &org.posts[post];
            (p.place, p.author, p.created_at)
        };
        let members: Vec<usize> = members_of(org, place)
            .into_iter()
            .filter(|&person| person != author)
            .collect();
        if members.is_empty() {
            continue;
        }

        // Who has seen it: a share of the members, smaller in bigger groups and for newer posts.
        let mut share = match members.len() {
            ..=30 => d.between(0.55, 0.9),
            31..=300 => d.between(0.35, 0.7),
            _ => d.between(0.15, 0.4),
        };
        let age_hours = (now - created_at).whole_hours();
        if age_hours < 48 {
            share *= 0.5 + 0.5 * age_hours as f64 / 48.0;
        }
        let seen_count = ((members.len() as f64 * share).round() as usize).max(1);
        let mut viewers: Vec<(usize, OffsetDateTime)> = d
            .sample(members.len(), seen_count)
            .into_iter()
            .map(|i| (members[i], d.after(created_at, Duration::hours(8), latest)))
            .collect();
        viewers.sort_by_key(|(person, at)| (*at, *person));
        for &(person, at) in &viewers {
            org.views.push(View { post, person, at });
        }

        // Reactions from some of those who saw it.
        let reacting =
            ((viewers.len() as f64 * d.between(0.1, 0.35)).round() as usize).min(viewers.len());
        for i in d.sample(viewers.len(), reacting) {
            let (person, seen) = viewers[i];
            org.post_reactions.push(Reaction {
                target: post,
                person,
                kind: REACTIONS[d.weighted(&reaction_weights)].0,
                at: d.after(seen, Duration::minutes(20), latest),
            });
        }

        // Comments, with one level of replies.
        let most = (2.0 + (members.len() as f64).sqrt() / 4.0).min(12.0) as usize;
        let count = d.below(most + 1).min(viewers.len());
        let author_mention = mention(org, author);
        for i in d.sample(viewers.len(), count) {
            let (person, seen) = viewers[i];
            let raw = text::comment(d, &author_mention);
            let at = d.after(seen, Duration::minutes(40), latest);
            let parent = push_comment(org, d, post, None, person, &raw, at)?;
            if !d.chance(0.35) {
                continue;
            }
            let mut last = (person, at);
            for _ in 0..d.range(1, 3) {
                let (replier, replier_seen) = viewers[d.below(viewers.len())];
                if replier == last.0 {
                    continue;
                }
                let to = mention(org, last.0);
                let raw = text::reply(d, &to);
                let at = d.after(last.1.max(replier_seen), Duration::hours(2), latest);
                push_comment(org, d, post, Some(parent), replier, &raw, at)?;
                last = (replier, at);
            }
        }

        // A vote from some of those who saw it, while the poll was open.
        if let Some(&poll) = polls_by_post.get(&post) {
            let (multiple, options, closes) = {
                let p = &org.polls[poll];
                let closed = [p.closed_at, p.closes_at.filter(|at| *at < now)]
                    .into_iter()
                    .flatten()
                    .min();
                (
                    p.multiple_choice,
                    p.options.len(),
                    closed.unwrap_or(latest).min(latest),
                )
            };
            let favourites: Vec<u32> = (0..options).map(|_| d.range(1, 6)).collect();
            let voting =
                ((viewers.len() as f64 * d.between(0.3, 0.7)).round() as usize).min(viewers.len());
            for i in d.sample(viewers.len(), voting) {
                let (person, seen) = viewers[i];
                if seen >= closes {
                    continue;
                }
                let at = d.after(seen, Duration::minutes(30), closes - Duration::seconds(1));
                let chosen: Vec<usize> = if multiple {
                    let wanted = d.range(1, 3.min(options as u32)) as usize;
                    d.sample(options, wanted)
                } else {
                    vec![d.weighted(&favourites)]
                };
                for option in chosen {
                    org.votes.push(Vote {
                        poll,
                        option,
                        person,
                        at,
                    });
                }
            }
        }
    }

    // Reactions to comments, from people who saw the post.
    let mut seen_by: HashMap<usize, Vec<(usize, OffsetDateTime)>> = HashMap::new();
    for view in &org.views {
        seen_by
            .entry(view.post)
            .or_default()
            .push((view.person, view.at));
    }
    for comment in 0..org.comments.len() {
        let (post, author, at) = {
            let c = &org.comments[comment];
            (c.post, c.author, c.created_at)
        };
        let Some(viewers) = seen_by.get(&post) else {
            continue;
        };
        let count = d.below(5).min(viewers.len());
        for i in d.sample(viewers.len(), count) {
            let (person, seen) = viewers[i];
            if person == author {
                continue;
            }
            org.comment_reactions.push(Reaction {
                target: comment,
                person,
                kind: REACTIONS[d.weighted(&reaction_weights)].0,
                at: d.after(at.max(seen), Duration::hours(1), latest),
            });
        }
    }
    Ok(())
}

/// Adds a comment after checking its body as the API does, returning its index.
fn push_comment(
    org: &mut SampleOrg,
    d: &mut Dice,
    post: usize,
    parent: Option<usize>,
    author: usize,
    raw: &str,
    at: OffsetDateTime,
) -> anyhow::Result<usize> {
    let (body, extracted) = posts::check_markdown(raw, comments::MAX_BODY, "comment")
        .map_err(|error| {
            anyhow::anyhow!("a sample comment fails the body check: {error:?}: {raw:?}")
        })
        .context("generating comments")?;
    org.comments.push(Comment {
        id: d.id_at(at),
        post,
        parent,
        author,
        body,
        plain_text: search::stored_text(&extracted.plain_text),
        created_at: at,
        mentions: extracted.mentions,
    });
    Ok(org.comments.len() - 1)
}

#[cfg(test)]
mod tests {
    use std::collections::{HashMap, HashSet};

    use super::*;

    /// 2027-01-01 12:00 UTC, a Friday.
    #[allow(non_snake_case)]
    fn NOW() -> OffsetDateTime {
        OffsetDateTime::from_unix_timestamp(1_798_804_800).expect("a valid time")
    }

    /// The organisation of each size, generated once for all the tests.
    fn org(people: u32) -> SampleOrg {
        static ORGS: std::sync::LazyLock<std::sync::Mutex<HashMap<u32, SampleOrg>>> =
            std::sync::LazyLock::new(Default::default);
        let mut orgs = ORGS
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        orgs.entry(people)
            .or_insert_with(|| generate(people, SEED, NOW()).expect("sample data generates"))
            .clone()
    }

    #[test]
    #[ignore = "prints what each size generates"]
    fn print_counts() {
        for size in [50, 300, 3000] {
            let started = std::time::Instant::now();
            let org = generate(size, SEED, NOW()).unwrap();
            println!("{size}: {:?} in {:?}", org.counts(), started.elapsed());
        }
    }

    /// Each person's distance from the root, following managers.
    fn depths(org: &SampleOrg) -> Vec<usize> {
        let mut depths = vec![0; org.people.len()];
        for (index, person) in org.people.iter().enumerate() {
            if let Some(manager) = person.manager {
                assert!(manager < index, "a manager comes before their reports");
                depths[index] = depths[manager] + 1;
            }
        }
        depths
    }

    #[test]
    fn every_size_forms_one_reporting_tree() {
        for size in [50, 300, 3000] {
            let org = org(size);
            assert_eq!(org.people.len(), size as usize);
            let roots: Vec<usize> = (0..org.people.len())
                .filter(|&i| org.people[i].manager.is_none())
                .collect();
            assert_eq!(roots, [0], "one root, the chief executive ({size})");
            assert_eq!(org.people[0].job_title, "Chief Executive Officer");
            // Managers always come first, so following managers always ends at the root:
            // there can't be a cycle.
            let depths = depths(&org);
            let mut reports: HashMap<usize, usize> = HashMap::new();
            for person in &org.people {
                if let Some(manager) = person.manager {
                    *reports.entry(manager).or_default() += 1;
                }
            }
            assert_eq!(reports[&0], 8, "8 executives report to the chief executive");
            assert!(
                reports.values().all(|&n| n <= MAX_SPAN),
                "{size}: {reports:?}"
            );
            let deepest = depths.iter().max().copied().unwrap_or(0);
            match size {
                3000 => {
                    assert!(
                        (5..=6).contains(&deepest),
                        "3,000 people: {deepest} levels below the root"
                    );
                    let in_range = reports
                        .values()
                        .filter(|&&n| (MIN_SPAN..=MAX_SPAN).contains(&n))
                        .count();
                    assert!(
                        in_range * 100 >= reports.len() * 95,
                        "most managers have 4–9 reports: {in_range} of {}",
                        reports.len()
                    );
                }
                300 => assert!((3..=5).contains(&deepest), "300 people: {deepest}"),
                _ => assert!((2..=4).contains(&deepest), "50 people: {deepest}"),
            }
        }
    }

    #[test]
    fn department_heads_report_to_the_chief_executive_or_their_division() {
        let org = org(300);
        let head = |title: &str| {
            org.people
                .iter()
                .position(|person| person.job_title == title)
                .unwrap_or_else(|| panic!("no {title}"))
        };
        assert_eq!(
            org.people[head("Head of Design")].manager,
            Some(head("Chief Product Officer"))
        );
        assert_eq!(
            org.people[head("General Counsel")].manager,
            Some(head("Chief Financial Officer"))
        );
        assert_eq!(
            org.people[head("Chief Technology Officer")].manager,
            Some(0)
        );
        let departments: HashSet<&str> =
            org.people.iter().map(|person| person.department).collect();
        for department in DEPARTMENTS {
            assert!(departments.contains(department.name), "{}", department.name);
        }
    }

    #[test]
    fn people_have_sample_addresses_and_every_profile_field() {
        let org = org(3000);
        let emails: HashSet<&str> = org
            .people
            .iter()
            .map(|person| person.email.as_str())
            .collect();
        assert_eq!(emails.len(), org.people.len(), "every email address once");
        for person in &org.people {
            assert!(
                person.email.ends_with("@sample.invalid"),
                "{}",
                person.email
            );
            let local = person.email.split('@').next().unwrap_or_default();
            assert!(
                local
                    .chars()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '.'),
                "{}",
                person.email
            );
            assert!(!person.display_name.trim().is_empty());
            assert!(!person.job_title.is_empty(), "{}", person.display_name);
            assert!(person.created_at < NOW() - Duration::days(31));
        }
        assert!(org.people.iter().any(|person| person.pronouns.is_some()));
        assert!(org.people.iter().any(|person| person.bio.is_some()));
        let cities: HashSet<&str> = org.people.iter().map(|person| person.location).collect();
        assert_eq!(cities.len(), CITIES.len());
    }

    #[test]
    fn groups_follow_the_org_chart() {
        let org = org(3000);
        let by_name = |name: &str| {
            org.groups
                .iter()
                .find(|group| group.name == name)
                .unwrap_or_else(|| panic!("no {name}"))
        };
        let engineering = by_name("Engineering");
        assert_eq!(engineering.privacy, Privacy::Closed);
        let cto = org
            .people
            .iter()
            .position(|p| p.job_title == "Chief Technology Officer");
        assert_eq!(Some(engineering.created_by), cto);
        assert!(
            engineering
                .members
                .iter()
                .all(|&(p, _)| org.people[p].department == "Engineering")
        );
        assert_eq!(
            engineering.members.len(),
            org.people
                .iter()
                .filter(|p| p.department == "Engineering")
                .count()
        );
        assert!(
            engineering
                .members
                .contains(&(engineering.created_by, Role::Admin))
        );
        assert!(
            engineering
                .members
                .iter()
                .any(|&(_, role)| role == Role::Moderator)
        );
        assert_eq!(by_name("Running club").privacy, Privacy::Open);
        assert_eq!(by_name("Leadership team").privacy, Privacy::Secret);
        assert_eq!(by_name("Project Lighthouse").privacy, Privacy::Secret);
        for group in &org.groups {
            let members: HashSet<usize> = group.members.iter().map(|(p, _)| *p).collect();
            assert_eq!(
                members.len(),
                group.members.len(),
                "{}: each member once",
                group.name
            );
            assert!(
                group.members.contains(&(group.created_by, Role::Admin)),
                "{}",
                group.name
            );
            // Each says it's temporary; closed ones also say nobody will answer a request.
            let note = "This is a sample group. It and everything in it are deleted when the \
                        sample data is removed.";
            let ending = if group.privacy == Privacy::Closed {
                format!("{note} Its admins are made up, so requests to join aren't answered.")
            } else {
                note.to_owned()
            };
            assert!(
                group.description.ends_with(&ending),
                "{}: {}",
                group.name,
                group.description
            );
            assert!(group.description.chars().count() <= crate::groups::MAX_DESCRIPTION);
            assert!(group.created_at < NOW() - Duration::days(30));
        }
        assert_eq!(
            org.groups
                .iter()
                .filter(|g| g.privacy == Privacy::Open)
                .count(),
            6
        );
        let small = self::org(50);
        assert_eq!(
            small
                .groups
                .iter()
                .filter(|g| g.privacy == Privacy::Open)
                .count(),
            3
        );
        assert_eq!(
            small
                .groups
                .iter()
                .filter(|g| g.privacy == Privacy::Secret)
                .count(),
            1
        );
    }

    #[test]
    fn every_body_passes_the_servers_checks() {
        for size in [50, 300, 3000] {
            let org = org(size);
            for post in &org.posts {
                let (body, extracted) = posts::check_body(&post.body).expect("a valid post body");
                assert_eq!(body, post.body, "stored as the API would store it");
                assert_eq!(extracted.mentions, post.mentions);
                assert_eq!(extracted.hashtags, post.hashtags);
                for link in &extracted.links {
                    let host = link
                        .split_once("://")
                        .map(|(_, rest)| rest.split(['/', '?', '#']).next().unwrap_or_default())
                        .unwrap_or_default();
                    assert!(
                        host.ends_with(".invalid") || host.ends_with(".test"),
                        "{link}"
                    );
                }
            }
            for comment in &org.comments {
                let (body, extracted) =
                    posts::check_markdown(&comment.body, comments::MAX_BODY, "comment")
                        .expect("a valid comment body");
                assert_eq!(body, comment.body);
                assert_eq!(extracted.mentions, comment.mentions);
            }
            for message in &org.chat_messages {
                if message.deleted_at.is_some() {
                    assert_eq!(message.body, "", "a tombstone says nothing");
                    continue;
                }
                let (body, _) =
                    posts::check_markdown(&message.body, chat::messages::MAX_BODY, "message")
                        .expect("a valid message body");
                assert_eq!(body, message.body);
            }
            for poll in &org.polls {
                assert!((2..=10).contains(&poll.options.len()));
                let distinct: HashSet<String> = poll
                    .options
                    .iter()
                    .map(|(_, text)| text.to_lowercase())
                    .collect();
                assert_eq!(distinct.len(), poll.options.len());
                assert!(
                    poll.options
                        .iter()
                        .all(|(_, text)| (1..=100).contains(&text.chars().count()))
                );
            }
        }
    }

    #[test]
    fn posts_mention_sample_people_and_use_markdown() {
        let org = org(300);
        let ids: HashSet<Uuid> = org.people.iter().map(|person| person.id).collect();
        assert!(org.posts.iter().any(|post| !post.mentions.is_empty()));
        assert!(
            org.posts
                .iter()
                .all(|post| post.mentions.iter().all(|id| ids.contains(id)))
        );
        assert!(
            org.comments
                .iter()
                .all(|c| c.mentions.iter().all(|id| ids.contains(id)))
        );
        assert!(org.posts.iter().any(|post| !post.hashtags.is_empty()));
        assert!(
            org.posts.iter().any(|post| post.body.contains("## ")),
            "headings"
        );
        assert!(
            org.posts.iter().any(|post| post.body.contains("\n- ")),
            "lists"
        );
        assert!(
            org.posts.iter().any(|post| post.body.contains("**")),
            "bold"
        );
    }

    #[test]
    fn posts_fill_the_last_30_days_in_groups_and_the_company_group() {
        let org = org(3000);
        assert_eq!(org.posts.len(), 1500);
        assert!(org.posts.iter().any(|post| post.place == Place::Company));
        for post in &org.posts {
            assert!(post.created_at > NOW() - Duration::days(30) && post.created_at < NOW());
            match post.place {
                Place::Company => {}
                Place::Group(group) => {
                    let group = &org.groups[group];
                    assert!(
                        group.members.iter().any(|(p, _)| *p == post.author),
                        "the author is a member"
                    );
                    assert!(
                        group
                            .last_post_at
                            .is_some_and(|last| last >= post.created_at)
                    );
                }
            }
        }
        let weekdays = org
            .posts
            .iter()
            .filter(|post| {
                !matches!(
                    post.created_at.weekday(),
                    Weekday::Saturday | Weekday::Sunday
                )
            })
            .count();
        assert!(weekdays * 10 >= org.posts.len() * 8, "mostly on weekdays");
        let ids: Vec<Uuid> = org.posts.iter().map(|post| post.id).collect();
        let mut sorted = ids.clone();
        sorted.sort();
        assert_eq!(ids, sorted, "IDs follow time, as feeds are ordered by ID");
    }

    /// Who is a member of where each post is.
    fn members(org: &SampleOrg) -> Vec<HashSet<usize>> {
        let mut by_place: HashMap<Place, HashSet<usize>> = HashMap::new();
        org.posts
            .iter()
            .map(|post| {
                by_place
                    .entry(post.place)
                    .or_insert_with(|| members_of(org, post.place).into_iter().collect())
                    .clone()
            })
            .collect()
    }

    #[test]
    fn engagement_follows_the_rules() {
        let org = org(3000);
        let members = members(&org);
        let mut seen: HashMap<(usize, usize), OffsetDateTime> = HashMap::new();
        for view in &org.views {
            let post = &org.posts[view.post];
            assert_ne!(view.person, post.author, "authors don't count as views");
            assert!(
                members[view.post].contains(&view.person),
                "only members see it"
            );
            assert!(view.at > post.created_at && view.at < NOW());
            assert!(
                seen.insert((view.post, view.person), view.at).is_none(),
                "one view each"
            );
        }
        let mut reacted = HashSet::new();
        for reaction in &org.post_reactions {
            assert!(
                reacted.insert((reaction.target, reaction.person)),
                "one reaction each"
            );
            let at = seen
                .get(&(reaction.target, reaction.person))
                .expect("reactors saw the post");
            assert!(reaction.at >= *at);
        }
        let kinds: HashSet<&str> = org.post_reactions.iter().map(|r| r.kind).collect();
        assert_eq!(kinds.len(), 7, "every reaction type is used");
        for comment in &org.comments {
            assert!(
                seen.contains_key(&(comment.post, comment.author)),
                "commenters saw the post"
            );
            assert!(
                comment.created_at > org.posts[comment.post].created_at
                    && comment.created_at < NOW()
            );
            if let Some(parent) = comment.parent {
                let parent = &org.comments[parent];
                assert_eq!(parent.parent, None, "one level of replies");
                assert_eq!(
                    parent.post, comment.post,
                    "replies are on their parent's post"
                );
            }
        }
        assert!(org.comments.iter().any(|comment| comment.parent.is_some()));
        let mut comment_reacted = HashSet::new();
        for reaction in &org.comment_reactions {
            let comment = &org.comments[reaction.target];
            assert_ne!(reaction.person, comment.author);
            assert!(comment_reacted.insert((reaction.target, reaction.person)));
            assert!(seen.contains_key(&(comment.post, reaction.person)));
        }
        let mut votes: HashMap<(usize, usize), Vec<usize>> = HashMap::new();
        for vote in &org.votes {
            let poll = &org.polls[vote.poll];
            assert!(
                seen.contains_key(&(poll.post, vote.person)),
                "voters saw the poll"
            );
            let closed = [poll.closed_at, poll.closes_at.filter(|at| *at < NOW())]
                .into_iter()
                .flatten()
                .min();
            assert!(
                closed.is_none_or(|closed| vote.at < closed),
                "votes come while it's open"
            );
            votes
                .entry((vote.poll, vote.person))
                .or_default()
                .push(vote.option);
        }
        for ((poll, _), options) in &votes {
            let distinct: HashSet<&usize> = options.iter().collect();
            assert_eq!(distinct.len(), options.len(), "one vote per option");
            if !org.polls[*poll].multiple_choice {
                assert_eq!(options.len(), 1, "single choice");
            }
        }
        assert_eq!(org.polls.len(), 12);
        assert!(
            org.polls
                .iter()
                .any(|poll| org.posts[poll.post].place == Place::Company
                    && poll.closes_at.is_none()
                    && poll.closed_at.is_none()),
            "an open poll in the company group"
        );
        assert!(org.polls.iter().any(|poll| poll.multiple_choice) || org.polls.len() < 3);
    }

    #[test]
    fn chats_follow_the_rules() {
        for size in [50, 300, 3000] {
            let org = org(size);
            let mut pairs = HashSet::new();
            let mut owners = (0, 0);
            for chat in &org.chats {
                let distinct: HashSet<Talker> = chat.members.iter().copied().collect();
                assert_eq!(distinct.len(), chat.members.len(), "nobody twice");
                assert_eq!(chat.read.len(), chat.members.len());
                if chat.direct {
                    assert_eq!(chat.members.len(), 2);
                    assert_eq!(chat.name, None);
                    let mut pair = chat.members.clone();
                    pair.sort_by_key(|talker| match talker {
                        Talker::Person(index) => *index,
                        Talker::Owner => usize::MAX,
                    });
                    assert!(pairs.insert(pair), "one one-to-one per pair");
                } else {
                    assert!((2..=chat::MAX_MEMBERS).contains(&chat.members.len()));
                }
                if chat.members.contains(&Talker::Owner) {
                    if chat.direct {
                        owners.0 += 1;
                    } else {
                        owners.1 += 1;
                    }
                }
            }
            assert_eq!(
                owners,
                (3, 1),
                "three one-to-ones and a group with the owner"
            );
            assert!(org.chats.len() > size as usize / 4, "{}", org.chats.len());
            let mut next = vec![1_i64; org.chats.len()];
            let mut last_at = vec![None; org.chats.len()];
            let mut last_own: HashMap<(usize, Talker), i64> = HashMap::new();
            for message in &org.chat_messages {
                let chat = &org.chats[message.chat];
                assert_ne!(message.author, Talker::Owner, "nothing in the owner's name");
                assert!(chat.members.contains(&message.author));
                assert_eq!(message.seq, next[message.chat], "numbered 1, 2, 3...");
                next[message.chat] += 1;
                assert!(message.created_at > chat.created_at && message.created_at < NOW());
                assert!(last_at[message.chat].is_none_or(|at| at <= message.created_at));
                last_at[message.chat] = Some(message.created_at);
                last_own.insert((message.chat, message.author), message.seq);
            }
            for (index, chat) in org.chats.iter().enumerate() {
                let count = next[index] - 1;
                assert!((3..=12).contains(&count));
                for (member, read) in chat.members.iter().zip(&chat.read) {
                    assert!((0..=count).contains(read));
                    let own = last_own.get(&(index, *member)).copied().unwrap_or(0);
                    assert!(*read >= own, "sending marks a chat read");
                    if *member == Talker::Owner {
                        assert_eq!(*read, 0, "the owner has read none of it");
                    }
                }
            }
        }
    }

    #[test]
    fn chats_show_reactions_replies_edits_and_a_deletion() {
        for size in [50, 300, 3000] {
            let org = org(size);
            let owners_group = org
                .chats
                .iter()
                .position(|chat| !chat.direct && chat.members.contains(&Talker::Owner))
                .expect("the owner's group");
            let in_group = |test: &dyn Fn(&ChatMessage) -> bool| {
                org.chat_messages
                    .iter()
                    .filter(|message| message.chat == owners_group && test(message))
                    .count()
            };
            assert_eq!(in_group(&|m| m.edited_at.is_some()), 1, "one edited");
            assert_eq!(in_group(&|m| m.deleted_at.is_some()), 1, "one deleted");
            assert_eq!(in_group(&|m| m.reply_to.is_some()), 1, "one reply");
            let replies = org
                .chat_messages
                .iter()
                .filter(|m| m.reply_to.is_some())
                .count();
            assert!(replies > org.chats.len() / 10, "{replies} replies");
            for message in &org.chat_messages {
                if let Some(quoted) = message.reply_to {
                    let quoted = &org.chat_messages[quoted];
                    assert_eq!(quoted.chat, message.chat, "the same chat");
                    assert!(quoted.seq < message.seq, "an earlier message");
                    assert!(quoted.deleted_at.is_none() && message.deleted_at.is_none());
                }
                if let Some(at) = message.edited_at.or(message.deleted_at) {
                    assert!(at >= message.created_at && at < NOW());
                }
                assert!(message.edited_at.is_none() || message.deleted_at.is_none());
            }
            assert!(org.chat_reactions.len() > org.chat_messages.len() / 10);
            let mut once = HashSet::new();
            for reaction in &org.chat_reactions {
                let message = &org.chat_messages[reaction.target];
                let chat = &org.chats[message.chat];
                assert!(message.deleted_at.is_none(), "none on a tombstone");
                assert!(chat.members.contains(&Talker::Person(reaction.person)));
                assert_ne!(message.author, Talker::Person(reaction.person));
                assert!(once.insert((reaction.target, reaction.person)), "one each");
                assert!(REACTIONS.iter().any(|(kind, _)| *kind == reaction.kind));
                assert!(reaction.at >= message.created_at && reaction.at < NOW());
            }
        }
    }

    #[test]
    fn the_same_seed_gives_the_same_organisation() {
        let (a, b) = (org(300), generate(300, SEED, NOW()).unwrap());
        let summary = |org: &SampleOrg| {
            (
                org.people
                    .iter()
                    .map(|p| (p.id, p.display_name.clone(), p.manager, p.job_title.clone()))
                    .collect::<Vec<_>>(),
                org.posts
                    .iter()
                    .map(|p| (p.id, p.body.clone()))
                    .collect::<Vec<_>>(),
                org.comments
                    .iter()
                    .map(|c| (c.id, c.body.clone()))
                    .collect::<Vec<_>>(),
                org.chat_messages
                    .iter()
                    .map(|m| (m.id, m.body.clone()))
                    .collect::<Vec<_>>(),
                org.counts(),
            )
        };
        assert_eq!(summary(&a), summary(&b));
        let other = generate(300, SEED + 1, NOW()).unwrap();
        assert_ne!(
            summary(&a).0,
            summary(&other).0,
            "another seed, another organisation"
        );
    }

    #[test]
    fn sizes_scale() {
        let counts: Vec<SampleDataCounts> = [50, 300, 3000].map(|size| org(size).counts()).to_vec();
        for pair in counts.windows(2) {
            assert!(
                pair[1].posts > pair[0].posts && pair[1].views > pair[0].views,
                "{counts:?}"
            );
        }
        assert_eq!(counts[0].posts, 25);
        assert_eq!(counts[1].posts, 150);
        assert_eq!(counts[2].polls, 12);
    }

    #[test]
    fn splitting_gives_managers_at_least_four_people() {
        let mut d = Dice::new(1);
        for below in 0..2000 {
            for span in [8, 9] {
                let plan = split(&mut d, below, span);
                let placed: usize = plan.iter().map(|(share, _)| share + 1).sum();
                assert_eq!(placed, below, "{below}");
                assert!(plan.len() <= span);
                if below > span {
                    assert!(plan.len() >= MIN_SPAN, "{below}");
                }
                assert!(
                    plan.iter()
                        .all(|&(share, manages)| !manages || share >= MIN_SPAN)
                );
            }
        }
    }
}
