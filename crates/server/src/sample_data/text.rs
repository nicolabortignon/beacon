//! What sample people write: posts, comments, replies and polls, in Beacon Markdown. Links only
//! ever point at `.invalid` hosts, and times are relative ("next Friday"), so backdated posts
//! still read right.

use super::generate::Dice;

/// Someone a text can mention: their display name and ID.
#[derive(Debug, Clone)]
pub(super) struct Mention {
    pub name: String,
    pub id: uuid::Uuid,
}

impl Mention {
    /// `@[Name](user:ID)`, Beacon Markdown's mention.
    pub fn markup(&self) -> String {
        format!("@[{}](user:{})", self.name, self.id)
    }
}

/// What a post is about, which decides the words it's written with.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Topic {
    /// Company-wide, from the leadership, in the company group.
    Company,
    /// A department's group: the department's name and hashtags.
    Department {
        name: &'static str,
        hashtags: &'static [&'static str],
    },
    /// An interest group, by its main hashtag.
    Interest(&'static str),
    Leadership,
    Project,
}

const PROJECTS: &[&str] = &[
    "Atlas",
    "Compass",
    "Harbour",
    "Meridian",
    "Northstar",
    "Orbit",
    "Pebble",
    "Quartz",
    "Summit",
    "Tidal",
    "Willow",
    "Juniper",
];
const DAYS: &[&str] = &["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"];
const CITIES: &[&str] = &[
    "London",
    "Manchester",
    "Dublin",
    "Lisbon",
    "Berlin",
    "New York",
    "Singapore",
];
const BOOKS: &[&str] = &[
    "The Cartographer's Daughter",
    "A Year of Small Rooms",
    "Salt and Iron",
    "The Quiet Engine",
    "North of the River",
    "The Lantern Keepers",
    "An Ocean in a Teacup",
    "The Last Tram to Alfama",
    "Seven Winters",
    "Glasshouse",
];
const PHOTO_THEMES: &[&str] = &[
    "reflections",
    "morning light",
    "street corners",
    "textures",
    "symmetry",
    "winter colours",
    "something blue",
    "doors and windows",
];
const GAMES: &[&str] = &[
    "a cooperative card game",
    "a tile-laying game",
    "a murder-mystery game",
    "a trading game",
    "a quick party game",
    "a very long strategy game",
];
const TALK_TOPICS: &[&str] = &[
    "how we test the mobile apps",
    "making search faster",
    "accessibility in practice",
    "what we learned from last month's incident",
    "designing for slow networks",
    "our new deploy pipeline",
];
const SHORT_COMMENTS: &[&str] = &[
    "Great news!",
    "Thanks for sharing.",
    "Love this.",
    "Looking forward to it.",
    "Count me in.",
    "Nice work, everyone.",
    "This is really helpful, thank you.",
    "Is there a recording for those of us in other time zones?",
    "Where can I find the slides?",
    "Brilliant 👏",
    "Congratulations to the whole team!",
    "Done, thanks for the reminder.",
    "Could we get a short summary for anyone who missed it?",
    "Agreed, this made a real difference.",
    "I'll be there.",
    "Can we do the same in the other offices?",
    "**Huge** thanks for organising this.",
    "Really good to see this written down.",
    "+1",
    "Happy to help if you need another pair of hands.",
];
const REPLIES: &[&str] = &[
    "Good question, I'll find out and come back to you.",
    "The slides are on the intranet, under this month's folder.",
    "Yes, same time next week.",
    "Agreed!",
    "Thanks, that's kind of you.",
    "I've added it to the notes.",
    "Not yet, but it's on the list.",
    "We'll record it this time.",
    "See you there!",
    "I'll send you the details.",
];

/// What colleagues say to each other in chat.
const CHAT_LINES: &[&str] = &[
    "Morning! Have you got five minutes later?",
    "Sure, after my 11 o'clock works.",
    "Thanks, that's really helpful.",
    "Did you see the notes from yesterday?",
    "Yes, I'll reply this afternoon.",
    "Can you send me the latest draft?",
    "Sent, let me know what you think.",
    "Looks good to me 👍",
    "Lunch at 12:30?",
    "Running five minutes late, sorry!",
    "No rush.",
    "I've booked a room for Thursday.",
    "Could we move it to next week?",
    "**Quick one:** who owns the release checklist now?",
    "I think it's still with the platform team.",
    "Great, I'll ask them.",
    "Nice work on the demo today.",
    "Thank you! It went better than the rehearsal.",
    "Shall I add this to Friday's agenda?",
    "Yes please.",
    "On my way.",
    "Happy to review it tomorrow morning.",
    "Here's the link: [project notes](https://notes.example.invalid/q3)",
    "Let's pick this up after the stand-up.",
    "Have a good weekend!",
];

/// Names sample group chats take, when they have one.
pub(super) const CHAT_NAMES: &[&str] = &[
    "Coffee club",
    "Launch crew",
    "Release train",
    "Friday lunch",
    "Offsite planning",
    "Book swap",
];

/// Something one colleague says to another in chat.
pub(super) fn chat_line(d: &mut Dice) -> String {
    (*d.pick(CHAT_LINES)).to_owned()
}

fn tag(tag: &str) -> String {
    format!("#{tag}")
}

/// Someone from `people` other than those listed in `not`, if there is one.
fn someone<'a>(d: &mut Dice, people: &'a [Mention], not: &[&Mention]) -> Option<&'a Mention> {
    let choices: Vec<&Mention> = people
        .iter()
        .filter(|person| not.iter().all(|other| other.id != person.id))
        .collect();
    (!choices.is_empty()).then(|| choices[d.below(choices.len())])
}

/// A post about `topic` by someone (with `people` to mention), in Beacon Markdown.
pub(super) fn post(d: &mut Dice, topic: Topic, people: &[Mention]) -> String {
    match topic {
        Topic::Company => company_post(d, people),
        Topic::Department { name, hashtags } => department_post(d, name, hashtags, people),
        Topic::Interest(hashtag) => interest_post(d, hashtag, people),
        Topic::Leadership => leadership_post(d, people),
        Topic::Project => project_post(d, people),
    }
}

fn mention_or(d: &mut Dice, people: &[Mention], fallback: &str) -> String {
    someone(d, people, &[]).map_or_else(|| fallback.to_owned(), Mention::markup)
}

fn company_post(d: &mut Dice, people: &[Mention]) -> String {
    let day = *d.pick(DAYS);
    let city = *d.pick(CITIES);
    match d.below(8) {
        0 => {
            let joined = d.range(4, 40);
            let score = d.range(82, 96);
            let project = *d.pick(PROJECTS);
            format!(
                "## This month's all-hands\n\nThank you to everyone who joined, in the room and \
                 online. The recording and slides are on the \
                 [intranet](https://intranet.sample.invalid/all-hands).\n\n**Highlights**\n\n\
                 - We welcomed {joined} new colleagues\n\
                 - Project {project} reached its first milestone\n\
                 - Customer satisfaction is up to {score}%\n\n\
                 Questions we didn't get to? Ask them in the comments. {}",
                tag("allhands")
            )
        }
        1 => format!(
            "**Office update:** the {city} office is closed on {day} for maintenance. Please \
             work from home that day, or book a desk in another office. Thanks to {} for \
             sorting it out. {}",
            mention_or(d, people, "the Operations team"),
            tag("offices")
        ),
        2 => {
            let mut text = String::from(
                "## Welcome to our new starters\n\nPlease give a warm welcome to:\n\n",
            );
            let count = d.range(2, 4);
            let mut welcomed: Vec<&Mention> = Vec::new();
            for n in 1..=count {
                let Some(person) = someone(d, people, &welcomed) else {
                    break;
                };
                welcomed.push(person);
                text.push_str(&format!(
                    "{n}. {}, who joins us in {}\n",
                    person.markup(),
                    d.pick(CITIES)
                ));
            }
            text.push_str(&format!(
                "\nSay hello if you see them around! {}",
                tag("welcome")
            ));
            text
        }
        3 => {
            let growth = d.range(8, 31);
            format!(
                "Our quarterly results are in: **revenue grew {growth}%** on the same quarter \
                 last year, and we're ahead of plan on customer retention.\n\n> None of this \
                 happens without you. Thank you.\n\nThe full write-up is in the [finance \
                 handbook](https://handbook.sample.invalid/finance/results). {}",
                tag("results")
            )
        }
        4 => format!(
            "### Benefits enrolment is open\n\nYou have until the end of the month to review \
             your benefits. What's new this year:\n\n- An extra day of leave for volunteering\n\
             - The cycle-to-work scheme in every country\n- A more generous parental leave \
             policy\n\nQuestions? Ask {} or anyone in People. {}",
            mention_or(d, people, "the People team"),
            tag("benefits")
        ),
        5 => format!(
            "Reminder: this year's **security training** is due by the end of next week. It \
             takes about 20 minutes, and it's on the [learning \
             portal](https://learning.sample.invalid/security). {}",
            tag("security")
        ),
        6 => {
            let first = someone(d, people, &[]);
            let second = first.and_then(|first| someone(d, people, &[first]));
            match (first, second) {
                (Some(first), Some(second)) => format!(
                    "Big thanks to everyone who helped at the {city} open day. Special \
                     shout-out to {} and {}, who made it all happen. {} {}",
                    first.markup(),
                    second.markup(),
                    tag("wins"),
                    tag("thanks")
                ),
                _ => format!(
                    "Big thanks to everyone who helped at the {city} open day. {}",
                    tag("thanks")
                ),
            }
        }
        _ => format!(
            "**Save the date:** our winter party is on {day} evening in every office, with \
             food, music and a quiz. Let your office coordinator know about dietary needs by \
             the end of the week. {}",
            tag("social")
        ),
    }
}

fn department_post(
    d: &mut Dice,
    department: &str,
    hashtags: &[&str],
    people: &[Mention],
) -> String {
    let hashtag = *d.pick(hashtags);
    let day = *d.pick(DAYS);
    let project = *d.pick(PROJECTS);
    match d.below(10) {
        0 => format!(
            "## Weekly update\n\n**Done**\n\n- Finished the first round of {project} reviews\n\
             - Cleared the backlog from last sprint\n\n**Next**\n\n1. Planning on {day}\n\
             2. Share the draft with stakeholders\n\nShout if anything's blocked. {}",
            tag(hashtag)
        ),
        1 => format!(
            "Please welcome {} to {department}! They're joining from {} and will be working on \
             {project}. {}",
            mention_or(d, people, "our newest colleague"),
            d.pick(CITIES),
            tag("welcome")
        ),
        2 => format!(
            "Kudos to {} for going above and beyond on {project} this week. **Thank you.** {}",
            mention_or(d, people, "the whole team"),
            tag("kudos")
        ),
        3 => format!(
            "We're planning next quarter. What should we start, stop or keep doing? Add your \
             ideas in the comments before {day}. {}",
            tag("planning")
        ),
        4 => format!(
            "Team lunch on {day} at 12:30, near the {} office. Reply here so we can book a \
             table.",
            d.pick(CITIES)
        ),
        5 => format!(
            "### Reminder\n\nThe {department} handbook has moved. The new home is the \
             [handbook site](https://handbook.sample.invalid/{}). Please update your \
             bookmarks. {}",
            department.to_lowercase(),
            tag(hashtag)
        ),
        6 => format!(
            "Draft plan for {project} is ready for comments: [read it \
             here](https://docs.sample.invalid/{}/plan). The main questions are:\n\n\
             1. Is the scope right?\n2. What are we missing?\n3. Who else should review it?\n\n\
             {}",
            project.to_lowercase(),
            tag(hashtag)
        ),
        7 => {
            let percent = d.range(10, 45);
            format!(
                "Good news: we cut the time it takes to get {project} out of the door by \
                 **{percent}%** this month. Thanks {} for the idea. {}",
                mention_or(d, people, "everyone"),
                tag(hashtag)
            )
        }
        8 => format!(
            "{} is running a short session on *{}* on {day} afternoon. Everyone's welcome, no \
             preparation needed. {}",
            mention_or(d, people, "Someone from the team"),
            d.pick(TALK_TOPICS),
            tag("learning")
        ),
        _ => format!(
            "We're hiring in {}! If you know someone who'd be a great fit for {department}, \
             send them the [open roles](https://careers.sample.invalid/{}). Referrals \
             welcome. {}",
            d.pick(CITIES),
            department.to_lowercase(),
            tag("hiring")
        ),
    }
}

fn interest_post(d: &mut Dice, hashtag: &str, people: &[Mention]) -> String {
    let day = *d.pick(DAYS);
    let city = *d.pick(CITIES);
    match hashtag {
        "running" => match d.below(3) {
            0 => format!(
                "Lunchtime run on {day}: 5 km along the river path, meeting at the {city} office \
                 at 12:15. All paces welcome. {}",
                tag(hashtag)
            ),
            1 => format!(
                "New route for the weekend: **8 km**, mostly flat, with coffee at the end. \
                 [Route map](https://maps.sample.invalid/routes/{}). {}",
                d.range(10, 99),
                tag(hashtag)
            ),
            _ => format!(
                "Well done to {} for finishing their first half marathon! {}",
                mention_or(d, people, "everyone who ran"),
                tag(hashtag)
            ),
        },
        "bookclub" => match d.below(2) {
            0 => format!(
                "This month we're reading **{}**. We'll meet on the last {day} of the month to \
                 talk about it. {}",
                d.pick(BOOKS),
                tag(hashtag)
            ),
            _ => format!(
                "Halfway through *{}* and I can't put it down. No spoilers, please! {}",
                d.pick(BOOKS),
                tag(hashtag)
            ),
        },
        "photography" => match d.below(2) {
            0 => format!(
                "This week's theme is *{}*. Post your favourite shot by {day}. {}",
                d.pick(PHOTO_THEMES),
                tag(hashtag)
            ),
            _ => format!(
                "Photo walk in {city} on Saturday morning. We'll start at 10 and finish with \
                 lunch. {}",
                tag(hashtag)
            ),
        },
        "boardgames" => format!(
            "Game night on {day} in the {city} office, from 6pm. I'm bringing {}. {}",
            d.pick(GAMES),
            tag(hashtag)
        ),
        "cycling" => match d.below(2) {
            0 => format!(
                "Ride to work week starts on Monday. Log your rides and the office with the \
                 most kilometres wins breakfast. {}",
                tag(hashtag)
            ),
            _ => format!(
                "Does anyone have tips for cycling in the rain? Asking for a very wet commute. \
                 {}",
                tag(hashtag)
            ),
        },
        _ => match d.below(2) {
            0 => format!(
                "Any tips for keeping little ones busy over the school holidays? Ideas that \
                 work for a range of ages are especially welcome. {}",
                tag(hashtag)
            ),
            _ => format!(
                "Reminder that the **parents and carers lunch** is on {day}. Bring your \
                 questions, or just come for the company. {}",
                tag(hashtag)
            ),
        },
    }
}

fn leadership_post(d: &mut Dice, people: &[Mention]) -> String {
    match d.below(3) {
        0 => format!(
            "Agenda for Monday's leadership meeting:\n\n1. Budget for next quarter\n\
             2. Hiring plan\n3. The offsite\n\nAdd anything else here. {}",
            tag("leadership")
        ),
        1 => format!(
            "Draft of next year's priorities is in the [shared \
             folder](https://docs.sample.invalid/leadership/priorities). Comments by {} please, \
             so {} can pull it together.",
            d.pick(DAYS),
            mention_or(d, people, "I")
        ),
        _ => format!(
            "**Offsite:** we've booked two days in {}. Travel details to follow. {}",
            d.pick(CITIES),
            tag("offsite")
        ),
    }
}

fn project_post(d: &mut Dice, people: &[Mention]) -> String {
    match d.below(3) {
        0 => format!(
            "## Lighthouse status\n\n- Prototype: **on track**\n- Research: 6 of 8 interviews \
             done\n- Risks: none new\n\nPlease keep this group to ourselves for now. {}",
            tag("lighthouse")
        ),
        1 => format!(
            "{} has shared the first designs for Lighthouse. Comments welcome before {}. {}",
            mention_or(d, people, "Design"),
            d.pick(DAYS),
            tag("lighthouse")
        ),
        _ => format!(
            "Lighthouse demo on {}. We'll walk through the flow end to end. {}",
            d.pick(DAYS),
            tag("lighthouse")
        ),
    }
}

/// A comment on a post written by `author`.
pub(super) fn comment(d: &mut Dice, author: &Mention) -> String {
    match d.below(10) {
        0 => format!("Thanks for sharing, {}.", author.markup()),
        1 => format!("Congratulations {}!", author.markup()),
        _ => (*d.pick(SHORT_COMMENTS)).to_owned(),
    }
}

/// A reply to a comment by `to`, starting with a mention of them, as the apps prefill it.
pub(super) fn reply(d: &mut Dice, to: &Mention) -> String {
    format!("{} {}", to.markup(), d.pick(REPLIES))
}

/// A poll: its question (the post's body), its options, and whether it takes several answers.
pub(super) struct PollText {
    pub question: String,
    pub options: Vec<&'static str>,
    pub multiple_choice: bool,
}

/// A poll about `topic`.
pub(super) fn poll(d: &mut Dice, topic: Topic) -> PollText {
    let (question, options, multiple_choice): (&str, &[&'static str], bool) = match topic {
        Topic::Interest("bookclub") => (
            "Which book should we read next? #bookclub",
            &[
                "The Cartographer's Daughter",
                "Salt and Iron",
                "North of the River",
                "Glasshouse",
            ],
            false,
        ),
        Topic::Interest("running") => (
            "What time works best for the Saturday run? #running",
            &["8:00", "9:00", "10:00"],
            false,
        ),
        Topic::Interest(_) => (
            "Which evening suits you best for a meet-up?",
            &["Tuesday", "Wednesday", "Thursday"],
            false,
        ),
        Topic::Company => match d.below(3) {
            0 => (
                "Where should we hold the summer party this year? #social",
                &[
                    "By the river",
                    "A rooftop terrace",
                    "A picnic in the park",
                    "Bowling and pizza",
                ],
                false,
            ),
            1 => (
                "How should we run the next all-hands? #allhands",
                &["In person", "Online", "Both"],
                false,
            ),
            _ => (
                "Which of these would you use most? Pick as many as you like. #benefits",
                &[
                    "Learning budget",
                    "Gym membership",
                    "Cycle-to-work scheme",
                    "Extra volunteering day",
                    "Home office allowance",
                ],
                true,
            ),
        },
        Topic::Department { .. } => match d.below(3) {
            0 => (
                "Which day works best for the team lunch?",
                &["Tuesday", "Wednesday", "Thursday", "Friday"],
                false,
            ),
            1 => (
                "What should the next learning session cover? Pick all that interest you.",
                &["Testing", "Performance", "Accessibility", "Security"],
                true,
            ),
            _ => (
                "How did the last sprint feel?",
                &["Great", "Fine", "Too busy"],
                false,
            ),
        },
        Topic::Leadership | Topic::Project => (
            "Which week works for the next review?",
            &["This week", "Next week", "The week after"],
            false,
        ),
    };
    PollText {
        question: question.to_owned(),
        options: options.to_vec(),
        multiple_choice,
    }
}
