//! What importing a file would do, row by row: a pure function of the file, the people it names
//! as they are now, the reporting lines above them, and who's importing. The preview shows it;
//! applying carries it out, once it has no problems.

use std::collections::HashMap;

use serde::Serialize;
use utoipa::ToSchema;
use uuid::Uuid;

use super::file::{Column, Row, thousands};
use crate::invites::InviteRole;
use crate::policy::{self, ImportScope};
use crate::users::{OrgRole, UserStatus};
use crate::validate;

/// Someone already in Beacon whom the file names, as a person or as a manager.
#[derive(Debug, Clone)]
pub struct Person {
    pub id: Uuid,
    pub email: String,
    /// The email address as the database compares it (`lower()` of the `citext`).
    pub key: String,
    /// Empty for an invited person without a name yet.
    pub display_name: String,
    pub job_title: Option<String>,
    pub department: Option<String>,
    pub location: Option<String>,
    pub manager_id: Option<Uuid>,
    pub org_role: OrgRole,
    pub status: UserStatus,
    pub is_sample: bool,
    /// For invited people: whether a link of theirs still works (not used, revoked or expired,
    /// from someone active who may still send it).
    pub link_works: bool,
}

/// Someone on a reporting line above the people the file names, and their manager.
#[derive(Debug, Clone)]
pub struct Line {
    pub id: Uuid,
    pub email: String,
    /// The email address as the database compares it.
    pub key: String,
    pub manager_id: Option<Uuid>,
}

/// What would happen to a row.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
#[schema(as = ImportOutcome)]
pub enum Outcome {
    /// Someone new, invited.
    Create,
    /// Someone already in Beacon, changed, or given a new invite link.
    Update,
    Unchanged,
    /// Something in the row must be fixed before the file can be imported.
    Problem,
}

/// Something in a row that must be fixed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
#[schema(as = ImportProblem)]
pub struct Problem {
    /// The cell at fault; `null` for the row as a whole.
    #[schema(required = true)]
    pub column: Option<Column>,
    pub message: String,
}

/// A row of the file, and what importing it would do.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ImportRow {
    /// The file's line where the row starts (the header is line 1).
    #[schema(minimum = 1, example = 2)]
    pub line: u64,
    /// As the file gives it.
    #[schema(example = "ada@example.com")]
    pub email: String,
    /// The name the row gives, or the person's own.
    #[schema(required = true, example = "Ada Lovelace")]
    pub name: Option<String>,
    pub outcome: Outcome,
    /// What it sets on someone new, or changes on someone already in Beacon.
    pub changes: Vec<Column>,
    /// Whether they get a new invite link: everyone new, and invited people whose role changes
    /// or whose link no longer works.
    pub new_link: bool,
    pub problems: Vec<Problem>,
    /// What the row says that's left as it is, and why.
    pub notes: Vec<String>,
}

/// How many rows have each outcome.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
#[schema(as = ImportCounts)]
pub struct Counts {
    pub create: usize,
    pub update: usize,
    pub unchanged: usize,
    pub problem: usize,
}

/// Someone new, as their invited person is created.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewPerson {
    pub email: String,
    /// Their email address as the database compares it, which [`Manager::New`] names them by.
    pub key: String,
    pub name: Option<String>,
    pub job_title: Option<String>,
    pub department: Option<String>,
    pub location: Option<String>,
    pub role: InviteRole,
}

/// Changes to someone already in Beacon: each field that changes, with its new value.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Update {
    pub name: Option<String>,
    pub job_title: Option<String>,
    pub department: Option<String>,
    pub location: Option<String>,
    pub role: Option<InviteRole>,
}

/// What applying a row changes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Change {
    Nothing,
    Create(NewPerson),
    Update { id: Uuid, fields: Update },
}

/// Someone's new manager: someone already in Beacon, or someone new in the same file (by their
/// email address as the database compares it).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Manager {
    Person(Uuid),
    New(String),
}

/// A row, and what applying it does.
#[derive(Debug, Clone)]
pub struct Planned {
    pub row: ImportRow,
    pub change: Change,
    /// A manager to link, once everyone exists.
    pub manager: Option<Manager>,
    /// A new invite link, as this role.
    pub link_as: Option<InviteRole>,
}

/// What importing a file would do.
#[derive(Debug, Clone)]
pub struct Plan {
    pub rows: Vec<Planned>,
}

impl Plan {
    pub fn counts(&self) -> Counts {
        let mut counts = Counts::default();
        for planned in &self.rows {
            match planned.row.outcome {
                Outcome::Create => counts.create += 1,
                Outcome::Update => counts.update += 1,
                Outcome::Unchanged => counts.unchanged += 1,
                Outcome::Problem => counts.problem += 1,
            }
        }
        counts
    }

    pub fn rows(&self) -> Vec<ImportRow> {
        self.rows
            .iter()
            .map(|planned| planned.row.clone())
            .collect()
    }
}

const OWNER_ROLE: &str =
    "Owners can’t be imported: make someone an owner from People once they’ve joined.";
const NAME_KEPT: &str = "Name left as it is: people who have joined choose their own.";
const ROLE_KEPT: &str = "Role left as it is: change it from their actions in People.";
const DEACTIVATED: &str = "Deactivated, so left as they are: reactivate them in People first.";
const SAMPLE: &str = "A sample person, so left as they are.";

/// A row's cells, checked.
struct Cells {
    /// The email address as given, and in lower case, when valid.
    email: Option<(String, String)>,
    name: Option<String>,
    job_title: Option<String>,
    department: Option<String>,
    location: Option<String>,
    /// The manager's email address as given, and in lower case, when valid.
    manager: Option<(String, String)>,
    role: Option<InviteRole>,
    problems: Vec<Problem>,
}

fn problem(column: Option<Column>, message: impl Into<String>) -> Problem {
    Problem {
        column,
        message: message.into(),
    }
}

/// How an email address is compared: as the database folds its `citext`. Applying passes the
/// database's own `lower()` of each address in the file; tests may pass `str::to_lowercase`.
pub type Fold<'a> = &'a dyn Fn(&str) -> String;

fn check(row: &Row, fold: Fold) -> Cells {
    let mut problems = Vec::new();
    let email = match row.get(Column::Email) {
        None => {
            problems.push(problem(Some(Column::Email), "Enter an email address."));
            None
        }
        Some(value) => match validate::email(value) {
            Ok(email) => {
                let key = fold(&email);
                Some((email, key))
            }
            Err(message) => {
                problems.push(problem(Some(Column::Email), message));
                None
            }
        },
    };
    let name = row.get(Column::Name).and_then(|value| {
        match validate::required_line(value, validate::MAX_LINE) {
            Ok(name) => Some(name),
            Err(message) => {
                problems.push(problem(Some(Column::Name), message));
                None
            }
        }
    });
    let mut line = |column| {
        row.get(column).and_then(
            |value| match validate::optional_line(value, validate::MAX_LINE) {
                Ok(value) => value,
                Err(message) => {
                    problems.push(problem(Some(column), message));
                    None
                }
            },
        )
    };
    let job_title = line(Column::Title);
    let department = line(Column::Department);
    let location = line(Column::Location);
    let manager = row
        .get(Column::ManagerEmail)
        .and_then(|value| match validate::email(value) {
            Err(_) => {
                problems.push(problem(
                    Some(Column::ManagerEmail),
                    "Enter the manager’s email address, such as name@example.com.",
                ));
                None
            }
            Ok(manager) => {
                let key = fold(&manager);
                if email.as_ref().is_some_and(|(_, own)| *own == key) {
                    problems.push(problem(
                        Some(Column::ManagerEmail),
                        "Someone can’t be their own manager.",
                    ));
                    None
                } else {
                    Some((manager, key))
                }
            }
        });
    let role = row
        .get(Column::Role)
        .and_then(|value| match value.to_lowercase().as_str() {
            "member" => Some(InviteRole::Member),
            "admin" => Some(InviteRole::Admin),
            "owner" => {
                problems.push(problem(Some(Column::Role), OWNER_ROLE));
                None
            }
            _ => {
                problems.push(problem(Some(Column::Role), "Use member or admin."));
                None
            }
        });
    if row.overflows {
        problems.push(problem(
            None,
            "This row has more cells than the file has columns.",
        ));
    }
    Cells {
        email,
        name,
        job_title,
        department,
        location,
        manager,
        role,
        problems,
    }
}

/// `new` when it's given and differs from `now`.
fn changed(new: &Option<String>, now: Option<&str>) -> Option<String> {
    new.as_ref()
        .filter(|new| Some(new.as_str()) != now)
        .cloned()
}

/// “line 7”, “lines 7 and 9”, “lines 7, 9 and 12”, and with `more` others, “lines 7, 9, 12 and
/// 40 more”.
fn lines_list(lines: &[u64], more: usize) -> String {
    let mut numbers: Vec<String> = lines.iter().map(|line| thousands(*line as usize)).collect();
    if more > 0 {
        numbers.push(format!("{} more", thousands(more)));
    }
    match numbers.as_slice() {
        [only] => format!("line {only}"),
        [rest @ .., last] => format!("lines {} and {last}", rest.join(", ")),
        [] => String::new(),
    }
}

/// What importing `rows` would do, as `actor`, given the `people` already in Beacon whom the
/// file names (as people or managers), the reporting `lines` above them, and how the database
/// compares email addresses (`fold`).
pub fn plan(rows: &[Row], people: &[Person], lines: &[Line], actor: OrgRole, fold: Fold) -> Plan {
    let by_email: HashMap<&str, &Person> = people
        .iter()
        .map(|person| (person.key.as_str(), person))
        .collect();
    let cells: Vec<Cells> = rows.iter().map(|row| check(row, fold)).collect();

    // Each address once.
    let mut lines_of: HashMap<&str, Vec<u64>> = HashMap::new();
    for (row, cells) in rows.iter().zip(&cells) {
        if let Some((_, key)) = &cells.email {
            lines_of.entry(key.as_str()).or_default().push(row.line);
        }
    }
    let mut duplicates: HashMap<usize, String> = HashMap::new();
    for (index, (row, cells)) in rows.iter().zip(&cells).enumerate() {
        if let Some((_, key)) = &cells.email
            && let Some(all) = lines_of.get(key.as_str()).filter(|all| all.len() > 1)
        {
            // Up to three other lines, and how many more: the message stays short however
            // often an address repeats.
            let others: Vec<u64> = all
                .iter()
                .copied()
                .filter(|line| *line != row.line)
                .take(3)
                .collect();
            duplicates.insert(
                index,
                format!(
                    "This email address is also on {}.",
                    lines_list(&others, all.len() - 1 - others.len())
                ),
            );
        }
    }
    // The first row for each address, for managers named in the file.
    let mut in_file: HashMap<&str, usize> = HashMap::new();
    for (index, cells) in cells.iter().enumerate() {
        if let Some((_, key)) = &cells.email {
            in_file.entry(key.as_str()).or_insert(index);
        }
    }

    let mut planned: Vec<Planned> = Vec::with_capacity(rows.len());
    let mut found: Vec<Option<&Person>> = Vec::with_capacity(rows.len());
    for (index, (row, cells)) in rows.iter().zip(cells.iter()).enumerate() {
        let mut problems = cells.problems.clone();
        if let Some(message) = duplicates.remove(&index) {
            problems.push(problem(Some(Column::Email), message));
        }
        let mut notes = Vec::new();
        let mut columns = Vec::new();
        let mut new_link = false;
        let mut link_as = None;
        let person = cells
            .email
            .as_ref()
            .and_then(|(_, key)| by_email.get(key.as_str()))
            .copied();
        let scope = person.map(|person| policy::import_scope(person.status, person.is_sample));
        let change = match (person, scope) {
            (None, _) => {
                let role = cells.role.unwrap_or(InviteRole::Member);
                if !policy::can_invite_as(actor, role) {
                    problems.push(problem(
                        Some(Column::Role),
                        "Only owners can import admins.",
                    ));
                }
                for (column, given) in [
                    (Column::Name, cells.name.is_some()),
                    (Column::Title, cells.job_title.is_some()),
                    (Column::Department, cells.department.is_some()),
                    (Column::Location, cells.location.is_some()),
                    (Column::Role, cells.role.is_some()),
                ] {
                    if given {
                        columns.push(column);
                    }
                }
                new_link = true;
                link_as = Some(role);
                match &cells.email {
                    Some((email, key)) => Change::Create(NewPerson {
                        email: email.clone(),
                        key: key.clone(),
                        name: cells.name.clone(),
                        job_title: cells.job_title.clone(),
                        department: cells.department.clone(),
                        location: cells.location.clone(),
                        role,
                    }),
                    None => Change::Nothing,
                }
            }
            (Some(person), Some(ImportScope::Nothing) | None) => {
                notes.push(
                    if person.is_sample {
                        SAMPLE
                    } else {
                        DEACTIVATED
                    }
                    .to_owned(),
                );
                Change::Nothing
            }
            (Some(person), Some(scope)) => {
                let mut fields = Update {
                    job_title: changed(&cells.job_title, person.job_title.as_deref()),
                    department: changed(&cells.department, person.department.as_deref()),
                    location: changed(&cells.location, person.location.as_deref()),
                    ..Update::default()
                };
                let name = changed(&cells.name, Some(person.display_name.as_str()));
                if scope == ImportScope::Everything {
                    let current =
                        InviteRole::for_org_role(person.org_role).unwrap_or(InviteRole::Member);
                    let role = cells.role.filter(|role| *role != current);
                    let to = role.unwrap_or(current);
                    fields.name = name;
                    fields.role = role;
                    new_link = role.is_some() || !person.link_works;
                    if new_link {
                        link_as = Some(to);
                    }
                    if role.is_some() && !policy::can_reinvite_as(actor, current, to) {
                        problems.push(problem(
                            Some(Column::Role),
                            if current == InviteRole::Admin {
                                "Only owners can change an invited admin’s role."
                            } else {
                                "Only owners can import admins."
                            },
                        ));
                    } else if new_link && !policy::can_reinvite_as(actor, current, to) {
                        problems.push(problem(
                            None,
                            "Their invite link no longer works, and only owners can give an \
                             admin a new one.",
                        ));
                    }
                } else {
                    if name.is_some() {
                        notes.push(NAME_KEPT.to_owned());
                    }
                    let given = cells.role.map(InviteRole::org_role);
                    if given.is_some_and(|given| given != person.org_role) {
                        notes.push(ROLE_KEPT.to_owned());
                    }
                }
                for (column, changes) in [
                    (Column::Name, fields.name.is_some()),
                    (Column::Title, fields.job_title.is_some()),
                    (Column::Department, fields.department.is_some()),
                    (Column::Location, fields.location.is_some()),
                    (Column::Role, fields.role.is_some()),
                ] {
                    if changes {
                        columns.push(column);
                    }
                }
                Change::Update {
                    id: person.id,
                    fields,
                }
            }
        };
        planned.push(Planned {
            row: ImportRow {
                line: row.line,
                email: row.get(Column::Email).unwrap_or_default().to_owned(),
                name: cells.name.clone().or_else(|| {
                    person
                        .map(|person| person.display_name.clone())
                        .filter(|name| !name.is_empty())
                }),
                outcome: Outcome::Unchanged,
                changes: columns,
                new_link,
                problems,
                notes,
            },
            change,
            manager: None,
            link_as,
        });
        found.push(person);
    }

    // Managers, for rows whose manager may change: someone in the file, or already in Beacon.
    for (index, cells) in cells.iter().enumerate() {
        let Some((given, key)) = &cells.manager else {
            continue;
        };
        if planned[index].change == Change::Nothing {
            continue;
        }
        let target = match in_file.get(key.as_str()) {
            Some(&other) => found[other],
            None => by_email.get(key.as_str()).copied(),
        };
        let manager = match target {
            Some(person) if person.is_sample => {
                Err(format!("{given} is a sample person: choose someone real."))
            }
            Some(person) if person.status == UserStatus::Deactivated => Err(format!(
                "{given} is deactivated: choose someone active, or reactivate them first."
            )),
            Some(person) => Ok(Manager::Person(person.id)),
            None if in_file.contains_key(key.as_str()) => Ok(Manager::New(key.clone())),
            None => Err(format!(
                "No one with the email address {given} is in Beacon or in this file."
            )),
        };
        let row = &mut planned[index];
        match manager {
            Err(message) => row
                .row
                .problems
                .push(problem(Some(Column::ManagerEmail), message)),
            Ok(manager) => {
                let current = found[index].and_then(|person| person.manager_id);
                if !matches!(manager, Manager::Person(id) if Some(id) == current) {
                    row.row.changes.push(Column::ManagerEmail);
                    row.manager = Some(manager);
                }
            }
        }
    }

    // Reporting loops, on the lines as they'd be after the import.
    let mut key_of: HashMap<Uuid, String> = HashMap::new();
    for line in lines {
        key_of.insert(line.id, line.key.clone());
    }
    for person in people {
        key_of.insert(person.id, person.key.clone());
    }
    let mut manager_of: HashMap<String, String> = HashMap::new();
    let current = lines
        .iter()
        .map(|line| (line.id, line.manager_id))
        .chain(people.iter().map(|person| (person.id, person.manager_id)));
    for (id, manager) in current {
        if let (Some(key), Some(manager)) =
            (key_of.get(&id), manager.and_then(|id| key_of.get(&id)))
        {
            manager_of.insert(key.clone(), manager.clone());
        }
    }
    for (index, cells) in cells.iter().enumerate() {
        let (Some((_, key)), Some(manager)) = (&cells.email, &planned[index].manager) else {
            continue;
        };
        let manager = match manager {
            Manager::Person(id) => key_of.get(id).cloned(),
            Manager::New(key) => Some(key.clone()),
        };
        if let Some(manager) = manager {
            manager_of.insert(key.clone(), manager);
        }
    }
    let mut reporting = Lines::new(&manager_of);
    for (index, cells) in cells.iter().enumerate() {
        let Some((_, start)) = &cells.email else {
            continue;
        };
        if planned[index].manager.is_none() {
            continue;
        }
        if let Some(text) = reporting.loop_from(start) {
            planned[index].row.problems.push(problem(
                Some(Column::ManagerEmail),
                format!("This makes a reporting loop: {text}."),
            ));
        }
    }

    for planned in &mut planned {
        let row = &mut planned.row;
        row.changes.sort();
        row.outcome = if !row.problems.is_empty() {
            Outcome::Problem
        } else if matches!(planned.change, Change::Create(_)) {
            Outcome::Create
        } else if !row.changes.is_empty() || row.new_link {
            Outcome::Update
        } else {
            Outcome::Unchanged
        };
    }
    Plan { rows: planned }
}

/// Where someone's reporting line leads.
#[derive(Debug, Clone, Copy)]
enum Reaches {
    /// To someone without a manager: no loop.
    Top,
    /// Round to them again: they're at `offset` in loop `index` of [`Lines::loops`].
    Loop { index: usize, offset: usize },
    /// Into a loop they aren't on.
    IntoLoop,
}

/// Reporting lines (each person's manager, by folded address), checked for loops. Each walk up a
/// line stops at what earlier walks learned and records where everyone it passed leads, so each
/// person is stepped from once at most, and each loop is kept once: the check is linear in time
/// and memory, which matters as importing runs it under the console's lock.
struct Lines<'a> {
    manager_of: &'a HashMap<String, String>,
    known: HashMap<&'a str, Reaches>,
    /// Each loop found, its people in order, each followed by their manager.
    loops: Vec<Vec<&'a str>>,
    /// The steps up a line taken, all told.
    #[cfg(test)]
    steps: usize,
}

impl<'a> Lines<'a> {
    fn new(manager_of: &'a HashMap<String, String>) -> Self {
        Self {
            manager_of,
            known: HashMap::new(),
            loops: Vec::new(),
            #[cfg(test)]
            steps: 0,
        }
    }

    /// The loop `person`'s line makes, from them round to them again, if they're on one.
    fn loop_from(&mut self, person: &'a str) -> Option<String> {
        if !self.known.contains_key(person) {
            self.walk(person);
        }
        match self.known.get(person) {
            Some(&Reaches::Loop { index, offset }) => Some(loop_text(&self.loops[index], offset)),
            _ => None,
        }
    }

    /// Walks up from `start` until the line ends, meets someone already known, or comes round to
    /// someone met on the way, and records where everyone on the way leads.
    fn walk(&mut self, start: &'a str) {
        let mut path: Vec<&'a str> = vec![start];
        let mut at: HashMap<&'a str, usize> = HashMap::from([(start, 0)]);
        let reaches = loop {
            #[cfg(test)]
            {
                self.steps += 1;
            }
            let last = path[path.len() - 1];
            let Some(next) = self.manager_of.get(last).map(String::as_str) else {
                break Reaches::Top;
            };
            match self.known.get(next) {
                Some(Reaches::Top) => break Reaches::Top,
                Some(Reaches::Loop { .. } | Reaches::IntoLoop) => break Reaches::IntoLoop,
                None => {}
            }
            if let Some(&from) = at.get(next) {
                // Round again: everyone from `next` on is on the loop, and anyone before leads
                // into it.
                let cycle = path.split_off(from);
                let index = self.loops.len();
                for (offset, person) in cycle.iter().enumerate() {
                    self.known.insert(person, Reaches::Loop { index, offset });
                }
                self.loops.push(cycle);
                break Reaches::IntoLoop;
            }
            at.insert(next, path.len());
            path.push(next);
        };
        for person in path {
            self.known.insert(person, reaches);
        }
    }
}

/// A loop's people from the one at `offset` in `cycle`, in order and back to them: “a → b → a”,
/// shortened in the middle when it's long.
fn loop_text(cycle: &[&str], offset: usize) -> String {
    let count = cycle.len();
    let names = |steps: std::ops::Range<usize>| {
        steps
            .map(|step| cycle[(offset + step) % count])
            .collect::<Vec<_>>()
            .join(" → ")
    };
    if count < 6 {
        names(0..count + 1)
    } else {
        format!("{} → … → {}", names(0..4), names(count - 1..count + 1))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use Column::*;

    fn lower(email: &str) -> String {
        email.to_lowercase()
    }

    fn person(email: &str, status: UserStatus, role: OrgRole) -> Person {
        Person {
            id: Uuid::now_v7(),
            email: email.to_owned(),
            key: email.to_lowercase(),
            display_name: if status == UserStatus::Invited {
                String::new()
            } else {
                email.split('@').next().unwrap_or_default().to_owned()
            },
            job_title: None,
            department: None,
            location: None,
            manager_id: None,
            org_role: role,
            status,
            is_sample: false,
            link_works: true,
        }
    }

    fn active(email: &str) -> Person {
        person(email, UserStatus::Active, OrgRole::Member)
    }

    fn invited(email: &str) -> Person {
        person(email, UserStatus::Invited, OrgRole::Member)
    }

    fn rows(cells: &[&[(Column, &str)]]) -> Vec<Row> {
        cells
            .iter()
            .enumerate()
            .map(|(index, cells)| Row::new(index as u64 + 2, cells))
            .collect()
    }

    fn owner_plans(cells: &[&[(Column, &str)]], people: &[Person]) -> Vec<Planned> {
        plan(&rows(cells), people, &[], OrgRole::Owner, &lower).rows
    }

    fn messages(planned: &Planned) -> Vec<(Option<Column>, &str)> {
        planned
            .row
            .problems
            .iter()
            .map(|problem| (problem.column, problem.message.as_str()))
            .collect()
    }

    #[test]
    fn someone_new_is_invited_with_what_the_row_gives() {
        let [new] = owner_plans(
            &[&[
                (Email, "Ada@X.org"),
                (Name, "Ada"),
                (Title, "Analyst"),
                (Location, "London"),
            ]],
            &[],
        )
        .try_into()
        .unwrap();
        assert_eq!(new.row.outcome, Outcome::Create);
        assert_eq!(new.row.changes, [Name, Title, Location]);
        assert!(new.row.new_link);
        assert_eq!(new.link_as, Some(InviteRole::Member));
        assert_eq!(
            new.change,
            Change::Create(NewPerson {
                email: "Ada@X.org".into(),
                key: "ada@x.org".into(),
                name: Some("Ada".into()),
                job_title: Some("Analyst".into()),
                department: None,
                location: Some("London".into()),
                role: InviteRole::Member,
            })
        );
    }

    #[test]
    fn only_owners_import_admins() {
        let cells: &[&[(Column, &str)]] = &[&[(Email, "a@x.org"), (Role, "Admin")]];
        let [by_owner] = owner_plans(cells, &[]).try_into().unwrap();
        assert_eq!(by_owner.link_as, Some(InviteRole::Admin));
        assert_eq!(by_owner.row.outcome, Outcome::Create);
        let [by_admin] = plan(&rows(cells), &[], &[], OrgRole::Admin, &lower)
            .rows
            .try_into()
            .unwrap();
        assert_eq!(
            messages(&by_admin),
            [(Some(Role), "Only owners can import admins.")]
        );
        assert_eq!(by_admin.row.outcome, Outcome::Problem);
    }

    #[test]
    fn invited_people_take_every_change_and_a_new_link_when_theirs_must_change() {
        let mut ivy = invited("ivy@x.org");
        ivy.job_title = Some("Analyst".into());
        let mut dead = invited("dead@x.org");
        dead.link_works = false;
        let planned = owner_plans(
            &[
                &[(Email, "ivy@x.org"), (Name, "Ivy"), (Title, "Analyst")],
                &[(Email, "ivy2@x.org")],
                &[(Email, "dead@x.org")],
            ],
            &[ivy.clone(), invited("ivy2@x.org"), dead],
        );
        assert_eq!(planned[0].row.outcome, Outcome::Update);
        assert_eq!(planned[0].row.changes, [Name]);
        assert!(!planned[0].row.new_link);
        assert_eq!(
            planned[0].change,
            Change::Update {
                id: ivy.id,
                fields: Update {
                    name: Some("Ivy".into()),
                    ..Update::default()
                },
            }
        );
        assert_eq!(planned[1].row.outcome, Outcome::Unchanged);
        assert_eq!(planned[2].row.outcome, Outcome::Update);
        assert!(planned[2].row.new_link);
        assert_eq!(planned[2].link_as, Some(InviteRole::Member));

        let [promoted] = owner_plans(&[&[(Email, "ivy@x.org"), (Role, "admin")]], &[ivy])
            .try_into()
            .unwrap();
        assert_eq!(promoted.row.changes, [Role]);
        assert!(promoted.row.new_link);
        assert_eq!(promoted.link_as, Some(InviteRole::Admin));
    }

    #[test]
    fn admins_leave_invited_admins_invites_to_owners() {
        let mut ada = person("ada@x.org", UserStatus::Invited, OrgRole::Admin);
        let as_admin = |cells: &[(Column, &str)], ada: &Person| {
            let [planned] = plan(
                &rows(&[cells]),
                std::slice::from_ref(ada),
                &[],
                OrgRole::Admin,
                &lower,
            )
            .rows
            .try_into()
            .unwrap();
            planned
        };
        let titled = as_admin(&[(Email, "ada@x.org"), (Title, "Lead")], &ada);
        assert_eq!(titled.row.outcome, Outcome::Update);
        let demoted = as_admin(&[(Email, "ada@x.org"), (Role, "member")], &ada);
        assert_eq!(
            messages(&demoted),
            [(
                Some(Role),
                "Only owners can change an invited admin’s role."
            )]
        );
        ada.link_works = false;
        let renewed = as_admin(&[(Email, "ada@x.org")], &ada);
        assert_eq!(
            messages(&renewed),
            [(
                None,
                "Their invite link no longer works, and only owners can give an admin a new one."
            )]
        );
    }

    #[test]
    fn active_people_keep_their_names_and_roles() {
        let mut bo = person("bo@x.org", UserStatus::Active, OrgRole::Owner);
        bo.department = Some("Engines".into());
        let [planned] = owner_plans(
            &[&[
                (Email, "bo@x.org"),
                (Name, "Someone Else"),
                (Title, "Chief"),
                (Department, "Engines"),
                (Role, "member"),
            ]],
            &[bo.clone()],
        )
        .try_into()
        .unwrap();
        assert_eq!(planned.row.outcome, Outcome::Update);
        assert_eq!(planned.row.changes, [Title]);
        assert!(!planned.row.new_link);
        assert_eq!(planned.row.name.as_deref(), Some("Someone Else"));
        assert_eq!(planned.row.notes, [NAME_KEPT, ROLE_KEPT]);
        assert_eq!(
            planned.change,
            Change::Update {
                id: bo.id,
                fields: Update {
                    job_title: Some("Chief".into()),
                    ..Update::default()
                },
            }
        );
        let [same] = owner_plans(&[&[(Email, "bo@x.org"), (Role, "owner")]], &[bo])
            .try_into()
            .unwrap();
        // Asking to make someone an owner is a problem whoever they are.
        assert_eq!(same.row.outcome, Outcome::Problem);
    }

    #[test]
    fn deactivated_and_sample_people_are_left_alone() {
        let gone = person("gone@x.org", UserStatus::Deactivated, OrgRole::Member);
        let mut sam = active("sam@x.org");
        sam.is_sample = true;
        let planned = owner_plans(
            &[
                &[(Email, "gone@x.org"), (Title, "New")],
                &[(Email, "sam@x.org"), (Title, "New")],
            ],
            &[gone, sam],
        );
        for (planned, note) in planned.iter().zip([DEACTIVATED, SAMPLE]) {
            assert_eq!(planned.row.outcome, Outcome::Unchanged);
            assert_eq!(planned.row.notes, [note]);
            assert_eq!(planned.change, Change::Nothing);
            assert!(planned.row.changes.is_empty());
        }
    }

    #[test]
    fn every_cell_is_checked_and_each_address_comes_once() {
        let mut overflowing = Row::new(9, &[(Email, "o@x.org")]);
        overflowing.overflows = true;
        let mut file = rows(&[
            &[(Name, "Nobody")],
            &[(Email, "not-an-email")],
            &[
                (Email, "a@x.org"),
                (Name, "A\u{202e}B"),
                (Title, &"x".repeat(101)),
            ],
            &[(Email, "b@x.org"), (Role, "owner")],
            &[(Email, "c@x.org"), (Role, "boss"), (ManagerEmail, "nope")],
            &[(Email, "A@x.org")],
            &[(Email, "a@X.org")],
        ]);
        file.push(overflowing);
        let planned = plan(&file, &[], &[], OrgRole::Owner, &lower).rows;
        assert_eq!(
            messages(&planned[0]),
            [(Some(Email), "Enter an email address.")]
        );
        assert_eq!(
            messages(&planned[1]),
            [(
                Some(Email),
                "Enter a valid email address, such as name@example.com."
            )]
        );
        assert_eq!(
            messages(&planned[2]),
            [
                (Some(Name), "Remove invisible formatting characters."),
                (Some(Title), "Use at most 100 characters."),
                (Some(Email), "This email address is also on lines 7 and 8."),
            ]
        );
        assert_eq!(messages(&planned[3]), [(Some(Role), OWNER_ROLE)]);
        assert_eq!(
            messages(&planned[4]),
            [
                (
                    Some(ManagerEmail),
                    "Enter the manager’s email address, such as name@example.com."
                ),
                (Some(Role), "Use member or admin."),
            ]
        );
        assert_eq!(
            messages(&planned[6]),
            [(Some(Email), "This email address is also on lines 4 and 7.")]
        );
        assert_eq!(
            messages(&planned[7]),
            [(None, "This row has more cells than the file has columns.")]
        );
        assert!(
            planned
                .iter()
                .all(|planned| planned.row.outcome == Outcome::Problem)
        );
    }

    #[test]
    fn an_address_repeated_3000_times_gets_short_messages() {
        let cells: Vec<Vec<(Column, &str)>> = (0..3000).map(|_| vec![(Email, "a@x.org")]).collect();
        let cells: Vec<&[(Column, &str)]> = cells.iter().map(Vec::as_slice).collect();
        let planned = owner_plans(&cells, &[]);
        assert_eq!(
            messages(&planned[0]),
            [(
                Some(Email),
                "This email address is also on lines 3, 4, 5 and 2,996 more."
            )]
        );
        assert_eq!(
            messages(&planned[2999]),
            [(
                Some(Email),
                "This email address is also on lines 2, 3, 4 and 2,996 more."
            )]
        );
        let total: usize = planned
            .iter()
            .flat_map(|planned| &planned.row.problems)
            .map(|problem| problem.message.len())
            .sum();
        assert!(total < 3000 * 80, "{total}");
    }

    #[test]
    fn addresses_are_compared_as_the_database_folds_them() {
        // Say the database folds the Turkish dotted capital I to a plain i.
        let fold = |email: &str| email.replace('İ', "i").to_lowercase();
        let mut ida = active("ida@x.org");
        ida.key = "ida@x.org".into();
        let file = rows(&[
            &[(Email, "İda@x.org"), (Title, "T")],
            &[(Email, "new@x.org"), (ManagerEmail, "İDA@x.org")],
        ]);
        let planned = plan(&file, &[ida.clone()], &[], OrgRole::Owner, &fold).rows;
        assert_eq!(planned[0].row.outcome, Outcome::Update);
        assert_eq!(planned[1].manager, Some(Manager::Person(ida.id)));
    }

    #[test]
    fn a_3000_long_reporting_line_is_checked_quickly() {
        let emails: Vec<String> = (0..3000).map(|n| format!("p{n}@x.org")).collect();
        let cells: Vec<Vec<(Column, &str)>> = emails
            .iter()
            .enumerate()
            .map(|(n, email)| match n {
                0 => vec![(Email, email.as_str())],
                _ => vec![
                    (Email, email.as_str()),
                    (ManagerEmail, emails[n - 1].as_str()),
                ],
            })
            .collect();
        let cells: Vec<&[(Column, &str)]> = cells.iter().map(Vec::as_slice).collect();
        let started = std::time::Instant::now();
        let planned = owner_plans(&cells, &[]);
        assert!(
            planned
                .iter()
                .all(|planned| planned.row.problems.is_empty())
        );
        // Linear: well under a second even in a debug build (it took seconds when each row
        // walked the whole line).
        assert!(
            started.elapsed() < std::time::Duration::from_secs(1),
            "{:?}",
            started.elapsed()
        );

        // Closing it into one loop of 3,000 gives every row the loop, each from itself.
        let mut looped = cells.clone();
        let first = [
            (Email, emails[0].as_str()),
            (ManagerEmail, emails[2999].as_str()),
        ];
        looped[0] = &first;
        let planned = owner_plans(&looped, &[]);
        assert!(
            planned
                .iter()
                .all(|planned| planned.row.outcome == Outcome::Problem)
        );
        assert_eq!(
            messages(&planned[1])[0].1,
            "This makes a reporting loop: p1@x.org → p0@x.org → p2999@x.org → p2998@x.org → … \
             → p2@x.org → p1@x.org."
        );
    }

    #[test]
    fn a_long_line_into_someone_elses_loop_is_checked_quickly() {
        // p0 → p1 → … → p2997 → a → b → a: 2,998 people leading into a loop of 2.
        let mut emails: Vec<String> = (0..2998).map(|n| format!("p{n}@x.org")).collect();
        emails.extend(["a@x.org".to_owned(), "b@x.org".to_owned()]);
        let cells: Vec<Vec<(Column, &str)>> = emails
            .iter()
            .enumerate()
            .map(|(n, email)| {
                let manager = if n == 2999 { 2998 } else { n + 1 };
                vec![
                    (Email, email.as_str()),
                    (ManagerEmail, emails[manager].as_str()),
                ]
            })
            .collect();
        let cells: Vec<&[(Column, &str)]> = cells.iter().map(Vec::as_slice).collect();
        let started = std::time::Instant::now();
        let planned = owner_plans(&cells, &[]);
        // Linear: well under a second even in a debug build (3.9 s when each of the 2,998
        // walked all the way to the loop again).
        assert!(
            started.elapsed() < std::time::Duration::from_secs(1),
            "{:?}",
            started.elapsed()
        );
        // Only the loop's two are told; the people leading into it aren't on it.
        assert!(
            planned[..2998]
                .iter()
                .all(|planned| planned.row.problems.is_empty())
        );
        assert_eq!(
            messages(&planned[2998]),
            [(
                Some(ManagerEmail),
                "This makes a reporting loop: a@x.org → b@x.org → a@x.org."
            )]
        );
        assert_eq!(
            messages(&planned[2999]),
            [(
                Some(ManagerEmail),
                "This makes a reporting loop: b@x.org → a@x.org → b@x.org."
            )]
        );
    }

    #[test]
    fn each_line_is_walked_once_and_each_loop_kept_once() {
        // 2,998 people leading into a loop of 2, then a loop of 3,000.
        let mut manager_of: HashMap<String, String> = HashMap::new();
        for n in 0..2998 {
            let manager = if n == 2997 {
                "a".to_owned()
            } else {
                format!("p{}", n + 1)
            };
            manager_of.insert(format!("p{n}"), manager);
        }
        manager_of.insert("a".into(), "b".into());
        manager_of.insert("b".into(), "a".into());
        for n in 0..3000 {
            manager_of.insert(format!("q{n}"), format!("q{}", (n + 1) % 3000));
        }
        let chain: Vec<String> = (0..2998).map(|n| format!("p{n}")).collect();
        let pair = ["a".to_owned(), "b".to_owned()];
        let ring: Vec<String> = (0..3000).map(|n| format!("q{n}")).collect();
        let mut lines = Lines::new(&manager_of);
        let mut looped = Vec::new();
        for person in chain.iter().chain(&pair).chain(&ring) {
            if let Some(text) = lines.loop_from(person) {
                looped.push((person.as_str(), text));
            }
        }
        // One step up from each of the 6,000 people, wherever the walks began.
        assert_eq!(lines.steps, 6000);
        // Each loop once, not a copy for each of its people.
        let kept: Vec<usize> = lines.loops.iter().map(Vec::len).collect();
        assert_eq!(kept, [2, 3000]);
        assert_eq!(looped.len(), 3002);
        assert_eq!(looped[0], ("a", "a → b → a".to_owned()));
        assert_eq!(looped[1], ("b", "b → a → b".to_owned()));
        assert_eq!(
            looped[3],
            ("q1", "q1 → q2 → q3 → q4 → … → q0 → q1".to_owned())
        );
        assert_eq!(
            looped[3001],
            (
                "q2999",
                "q2999 → q0 → q1 → q2 → … → q2998 → q2999".to_owned()
            )
        );
    }

    #[test]
    fn managers_come_from_the_file_or_from_beacon() {
        let mut bo = active("bo@x.org");
        let cy = invited("cy@x.org");
        let gone = person("gone@x.org", UserStatus::Deactivated, OrgRole::Member);
        let mut sam = active("sam@x.org");
        sam.is_sample = true;
        bo.manager_id = Some(cy.id);
        let planned = owner_plans(
            &[
                &[(Email, "new@x.org"), (ManagerEmail, "Boss@x.org")],
                &[(Email, "boss@x.org")],
                &[(Email, "bo@x.org"), (ManagerEmail, "cy@x.org")],
                &[(Email, "dee@x.org"), (ManagerEmail, "bo@x.org")],
                &[(Email, "e@x.org"), (ManagerEmail, "who@x.org")],
                &[(Email, "f@x.org"), (ManagerEmail, "gone@x.org")],
                &[(Email, "g@x.org"), (ManagerEmail, "sam@x.org")],
                &[(Email, "h@x.org"), (ManagerEmail, "H@x.org")],
            ],
            &[bo.clone(), cy, gone, sam],
        );
        assert_eq!(planned[0].manager, Some(Manager::New("boss@x.org".into())));
        assert_eq!(planned[0].row.changes, [ManagerEmail]);
        // Bo already reports to Cy.
        assert_eq!(planned[2].manager, None);
        assert_eq!(planned[2].row.outcome, Outcome::Unchanged);
        assert_eq!(planned[3].manager, Some(Manager::Person(bo.id)));
        assert_eq!(
            messages(&planned[4]),
            [(
                Some(ManagerEmail),
                "No one with the email address who@x.org is in Beacon or in this file."
            )]
        );
        assert_eq!(
            messages(&planned[5]),
            [(
                Some(ManagerEmail),
                "gone@x.org is deactivated: choose someone active, or reactivate them first."
            )]
        );
        assert_eq!(
            messages(&planned[6]),
            [(
                Some(ManagerEmail),
                "sam@x.org is a sample person: choose someone real."
            )]
        );
        assert_eq!(
            messages(&planned[7]),
            [(Some(ManagerEmail), "Someone can’t be their own manager.")]
        );
    }

    #[test]
    fn reporting_loops_are_found_through_the_file_and_beyond_it() {
        // In the file alone.
        let planned = owner_plans(
            &[
                &[(Email, "a@x.org"), (ManagerEmail, "b@x.org")],
                &[(Email, "b@x.org"), (ManagerEmail, "a@x.org")],
            ],
            &[],
        );
        assert_eq!(
            messages(&planned[0]),
            [(
                Some(ManagerEmail),
                "This makes a reporting loop: a@x.org → b@x.org → a@x.org."
            )]
        );
        assert_eq!(planned[1].row.outcome, Outcome::Problem);

        // Through people the file doesn't list: Cy reports to Dee, who reports to Ann.
        let ann = active("ann@x.org");
        let mut cy = active("cy@x.org");
        let dee_id = Uuid::now_v7();
        cy.manager_id = Some(dee_id);
        let lines = [Line {
            id: dee_id,
            email: "dee@x.org".into(),
            key: "dee@x.org".into(),
            manager_id: Some(ann.id),
        }];
        let file = rows(&[&[(Email, "ann@x.org"), (ManagerEmail, "cy@x.org")]]);
        let [looped] = plan(
            &file,
            &[ann.clone(), cy.clone()],
            &lines,
            OrgRole::Owner,
            &lower,
        )
        .rows
        .try_into()
        .unwrap();
        assert_eq!(
            messages(&looped),
            [(
                Some(ManagerEmail),
                "This makes a reporting loop: ann@x.org → cy@x.org → dee@x.org → ann@x.org."
            )]
        );
        // Moving Ann's line elsewhere first breaks it: the file's lines are the ones that count.
        let file = rows(&[
            &[(Email, "ann@x.org"), (ManagerEmail, "cy@x.org")],
            &[(Email, "cy@x.org"), (ManagerEmail, "new@x.org")],
            &[(Email, "new@x.org")],
        ]);
        let planned = plan(&file, &[ann, cy], &lines, OrgRole::Owner, &lower).rows;
        assert!(
            planned
                .iter()
                .all(|planned| planned.row.problems.is_empty())
        );
    }

    #[test]
    fn long_loops_are_shortened_in_the_middle() {
        let cycle = ["a", "b", "c", "d", "e", "f", "g"];
        assert_eq!(loop_text(&cycle, 0), "a → b → c → d → … → g → a");
        assert_eq!(loop_text(&cycle, 2), "c → d → e → f → … → b → c");
        assert_eq!(loop_text(&cycle[..5], 4), "e → a → b → c → d → e");
        assert_eq!(loop_text(&cycle[..6], 1), "b → c → d → e → … → a → b");
    }

    #[test]
    fn counts_add_up_the_outcomes() {
        let planned = plan(
            &rows(&[
                &[(Email, "new@x.org")],
                &[(Email, "bo@x.org"), (Title, "T")],
                &[(Email, "cy@x.org")],
                &[(Email, "bad")],
            ]),
            &[active("bo@x.org"), active("cy@x.org")],
            &[],
            OrgRole::Owner,
            &lower,
        );
        assert_eq!(
            planned.counts(),
            Counts {
                create: 1,
                update: 1,
                unchanged: 1,
                problem: 1
            }
        );
    }
}
