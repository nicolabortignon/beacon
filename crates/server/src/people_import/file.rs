//! An import's files: reading the CSV an owner or admin sends, and writing the result file with
//! the new invite links.
//!
//! The file is UTF-8 CSV with a header row naming its columns in any order. Cells may be quoted
//! (a quote inside is doubled) and hold separators and line breaks; lines end in LF or CRLF; a
//! byte order mark is ignored. Spreadsheets in some languages export semicolons or tabs between
//! cells, so the first line decides the separator.

use std::borrow::Cow;

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

/// The largest file, in bytes: 1 MiB.
pub const MAX_BYTES: usize = 1024 * 1024;
/// The most people (rows after the header) one file may hold.
pub const MAX_ROWS: usize = 3000;

/// A column Beacon imports.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, ToSchema,
)]
#[serde(rename_all = "camelCase")]
#[schema(as = ImportColumn)]
pub enum Column {
    Email,
    Name,
    Title,
    Department,
    Location,
    ManagerEmail,
    Role,
}

impl Column {
    /// Every column, in the order the result and the template list them.
    pub const ALL: [Self; 7] = [
        Self::Email,
        Self::Name,
        Self::Title,
        Self::Department,
        Self::Location,
        Self::ManagerEmail,
        Self::Role,
    ];

    /// The column's heading, as a file names it.
    pub fn heading(self) -> &'static str {
        match self {
            Self::Email => "email",
            Self::Name => "name",
            Self::Title => "title",
            Self::Department => "department",
            Self::Location => "location",
            Self::ManagerEmail => "manager email",
            Self::Role => "role",
        }
    }

    fn index(self) -> usize {
        self as usize
    }

    /// The column a heading names, once [`normalise`]d, if any: its own name or a common other.
    fn named(heading: &str) -> Option<Self> {
        Some(match heading {
            "email" | "email address" => Self::Email,
            "name" | "display name" => Self::Name,
            "title" | "job title" => Self::Title,
            "department" => Self::Department,
            "location" => Self::Location,
            "manager email" | "manager email address" => Self::ManagerEmail,
            "role" => Self::Role,
            _ => return None,
        })
    }
}

/// A heading as compared: trimmed, lower case, with `_` and `-` as spaces and runs of spaces as one.
fn normalise(heading: &str) -> String {
    heading
        .to_lowercase()
        .replace(['_', '-'], " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// The most characters of a heading a message quotes; longer ones are cut, with “…”.
const QUOTED_HEADING: usize = 40;

/// A heading as a message quotes it: in quotes, trimmed, with each run of spaces as one space, and
/// cut at [`QUOTED_HEADING`] characters. So a message stays short however long the heading, and
/// a heading padded with spaces, which still names a column, is quoted as it's read.
fn quote(heading: &str) -> String {
    let mut quoted = String::from("“");
    let mut chars = heading
        .split_whitespace()
        .enumerate()
        .flat_map(|(index, word)| (index > 0).then_some(' ').into_iter().chain(word.chars()));
    quoted.extend(chars.by_ref().take(QUOTED_HEADING));
    if chars.next().is_some() {
        quoted.truncate(quoted.trim_end().len());
        quoted.push('…');
    }
    quoted.push('”');
    quoted
}

/// One person's row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Row {
    /// The file's line where the row starts (the header is on line 1, or later after blank lines).
    pub line: u64,
    /// Each column's cell, trimmed: `None` when blank, or when the file has no such column.
    cells: [Option<String>; 7],
    /// Whether the row has cells, not blank, beyond the header's columns.
    pub overflows: bool,
}

impl Row {
    /// The row's cell in `column`, if it isn't blank.
    pub fn get(&self, column: Column) -> Option<&str> {
        self.cells[column.index()].as_deref()
    }

    /// A row with these cells, for tests.
    #[cfg(test)]
    pub fn new(line: u64, cells: &[(Column, &str)]) -> Self {
        let mut row = Self {
            line,
            cells: Default::default(),
            overflows: false,
        };
        for (column, value) in cells {
            row.cells[column.index()] = Some((*value).to_owned());
        }
        row
    }
}

/// The most columns the header, or any row, may use: Beacon imports 7, and the rest is room for
/// columns a spreadsheet adds. Cells after a row's last value don't count, so a spreadsheet's
/// trailing empty columns are fine. Reading stops at the first row that uses more, so a hostile
/// file costs little.
pub const MAX_COLUMNS: usize = 64;

/// Reads the file's rows, or says what keeps it from being read as a whole: too large, empty,
/// too wide, columns that are unknown, repeated, unnamed or missing, or too many rows.
///
/// One pass through the file with one reused record: the reader holds at most the header and
/// [`MAX_ROWS`] + 1 rows, each only its known columns, and stops at the first row too many.
pub fn read(text: &str) -> Result<Vec<Row>, Vec<String>> {
    if text.len() > MAX_BYTES {
        return Err(vec![
            "The file is larger than 1 MiB. Split it into smaller files.".to_owned(),
        ]);
    }
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut records = Records::new(text);
    let mut record = csv::StringRecord::new();

    let Some((_, width)) = records.next(&mut record).map_err(|error| vec![error])? else {
        return Err(vec!["The file is empty.".to_owned()]);
    };
    let mut errors = Vec::new();
    // Which column each of the header's cells is, if any, and the unnamed ones.
    let mut columns: Vec<Option<Column>> = Vec::with_capacity(width);
    let mut unnamed = vec![false; width];
    // Each known column's first heading, and the unknown headings, as messages quote them.
    let mut first: [Option<String>; 7] = Default::default();
    let mut unknown = Vec::new();
    for (index, written) in record.iter().take(width).enumerate() {
        let heading = normalise(written);
        let column = match Column::named(&heading) {
            None if heading.is_empty() => {
                unnamed[index] = true;
                None
            }
            None => {
                unknown.push(quote(written));
                None
            }
            Some(column) => match &first[column.index()] {
                Some(earlier) => {
                    errors.push(format!(
                        "The column {} repeats {earlier}. Keep one.",
                        quote(written)
                    ));
                    None
                }
                None => {
                    first[column.index()] = Some(quote(written));
                    Some(column)
                }
            },
        };
        columns.push(column);
    }
    if !unknown.is_empty() {
        let (noun, pronoun) = if unknown.len() == 1 {
            ("column", "it")
        } else {
            ("columns", "them")
        };
        let headings: Vec<&str> = Column::ALL.iter().map(|column| column.heading()).collect();
        errors.push(format!(
            "Beacon can’t import the {noun} {}. Remove {pronoun}, or use these headings: {}.",
            and_list(&unknown),
            headings.join(", ")
        ));
    }
    if first[Column::Email.index()].is_none() {
        errors.push("The file needs an “email” column, named in its first row.".to_owned());
    }

    // The rows, each as it's read; unnamed columns with values are noticed on the way.
    let mut rows = Vec::new();
    let mut used = vec![false; width];
    let mut too_many = false;
    while let Some((line, _)) = records.next(&mut record).map_err(|error| vec![error])? {
        if rows.len() == MAX_ROWS {
            too_many = true;
            break;
        }
        let mut row = Row {
            line,
            cells: Default::default(),
            overflows: false,
        };
        for (index, cell) in record.iter().enumerate() {
            let cell = cell.trim();
            if cell.is_empty() {
                continue;
            }
            match columns.get(index) {
                Some(Some(column)) => row.cells[column.index()] = Some(cell.to_owned()),
                Some(None) => used[index] = true,
                None => row.overflows = true,
            }
        }
        rows.push(row);
    }
    let unnamed_used: Vec<String> = (0..width)
        .filter(|index| unnamed[*index] && used[*index])
        .map(|index| {
            format!(
                "Column {} has values but no heading. Name it, or remove it.",
                index + 1
            )
        })
        .collect();
    errors.splice(0..0, unnamed_used);
    if rows.is_empty() && errors.is_empty() {
        errors.push("The file has no people in it, only its header row.".to_owned());
    }
    if too_many {
        errors.push(format!(
            "The file has more than {} people. Import at most {} at a time.",
            thousands(MAX_ROWS),
            thousands(MAX_ROWS)
        ));
    }
    if errors.is_empty() {
        Ok(rows)
    } else {
        Err(errors)
    }
}

/// The file's records with something in them, read one at a time into a caller's record, with
/// the line each starts on.
struct Records<'a> {
    text: &'a [u8],
    reader: csv::Reader<&'a [u8]>,
    /// How far lines have been counted, and the line there.
    counted_to: usize,
    line: u64,
}

impl<'a> Records<'a> {
    fn new(text: &'a str) -> Self {
        Self {
            text: text.as_bytes(),
            reader: csv::ReaderBuilder::new()
                .has_headers(false)
                .flexible(true)
                .delimiter(separator(text))
                .from_reader(text.as_bytes()),
            counted_to: 0,
            line: 1,
        }
    }

    /// Reads the next record with a value in it into `record`, returning its line and how many
    /// cells it uses (up to its last value); `None` at the end. Refuses a record that uses more
    /// than [`MAX_COLUMNS`].
    fn next(&mut self, record: &mut csv::StringRecord) -> Result<Option<(u64, usize)>, String> {
        loop {
            match self.reader.read_record(record) {
                Err(_) => return Err("The file can’t be read as CSV.".to_owned()),
                Ok(false) => return Ok(None),
                Ok(true) => {}
            }
            // Lines are counted here: the reader skips blank lines without counting them, and
            // places a record after a blank line where the blank line starts.
            let mut start = record.position().map_or(0, |at| at.byte() as usize);
            while self
                .text
                .get(start)
                .is_some_and(|byte| matches!(byte, b'\r' | b'\n'))
            {
                start += 1;
            }
            if let Some(passed) = self.text.get(self.counted_to..start) {
                self.line += memchr::memchr_iter(b'\n', passed).count() as u64;
                self.counted_to = start;
            }
            let width = (0..record.len())
                .rev()
                .find(|index| {
                    record
                        .get(*index)
                        .is_some_and(|cell| !cell.trim().is_empty())
                })
                .map_or(0, |last| last + 1);
            if width > MAX_COLUMNS {
                return Err(format!(
                    "Line {} has more than {MAX_COLUMNS} columns. Beacon imports 7: remove the \
                     others.",
                    thousands(self.line as usize)
                ));
            }
            if width > 0 {
                return Ok(Some((self.line, width)));
            }
        }
    }
}

/// “A”, “A and B”, “A, B and C”.
fn and_list(items: &[String]) -> String {
    match items {
        [] => String::new(),
        [only] => only.clone(),
        [rest @ .., last] => format!("{} and {last}", rest.join(", ")),
    }
}

/// A count with thousands separated by commas: `3,001`.
pub fn thousands(count: usize) -> String {
    let digits = count.to_string();
    let mut out = String::new();
    for (index, digit) in digits.chars().enumerate() {
        if index > 0 && (digits.len() - index) % 3 == 0 {
            out.push(',');
        }
        out.push(digit);
    }
    out
}

/// The first line's most frequent separator: comma, semicolon or tab (comma when none or tied).
fn separator(text: &str) -> u8 {
    let first = text
        .lines()
        .find(|line| !line.trim().is_empty())
        .unwrap_or_default();
    let count = |c: char| first.matches(c).count();
    let mut best = (b',', count(','));
    for (byte, c) in [(b';', ';'), (b'\t', '\t')] {
        if count(c) > best.1 {
            best = (byte, count(c));
        }
    }
    best.0
}

/// What starts a formula in a spreadsheet cell.
const FORMULA: [char; 6] = ['=', '+', '-', '@', '\t', '\r'];

/// Where a spreadsheet might split a cell: spreadsheets in many languages split a `.csv` at
/// semicolons, and others at commas or tabs.
const SEPARATORS: [char; 3] = [';', ',', '\t'];

/// A cell as the result file writes it, with a `'` before anything a spreadsheet could run as a
/// formula, so it shows as text. That's `=`, `+`, `-` or `@`, or a tab or carriage return, at
/// the start of the cell or after a separator a spreadsheet might split it at (spaces between
/// allowed, as a spreadsheet may trim them): `=1+2` becomes `'=1+2`, and `Mal;=1+1` becomes
/// `Mal;'=1+1`, so split at `;` its second cell starts `'=`, which is text. [`write`] also
/// quotes every cell, which keeps such a cell whole where quotes are honoured.
pub fn guard(cell: &str) -> Cow<'_, str> {
    let mut guarded = String::new();
    let mut copied = 0;
    // Whether the next character other than a space starts a piece a spreadsheet might make a
    // cell of.
    let mut piece_starts = true;
    for (at, c) in cell.char_indices() {
        if piece_starts && c != ' ' {
            if FORMULA.contains(&c) {
                guarded.push_str(&cell[copied..at]);
                guarded.push('\'');
                copied = at;
            }
            piece_starts = false;
        }
        if SEPARATORS.contains(&c) {
            piece_starts = true;
        }
    }
    if guarded.is_empty() {
        Cow::Borrowed(cell)
    } else {
        guarded.push_str(&cell[copied..]);
        Cow::Owned(guarded)
    }
}

/// A CSV file of `rows` (the first is the header), every cell [`guard`]ed and quoted, with CRLF
/// line ends.
pub fn write(rows: &[Vec<String>]) -> String {
    let mut writer = csv::WriterBuilder::new()
        .terminator(csv::Terminator::CRLF)
        .quote_style(csv::QuoteStyle::Always)
        .from_writer(Vec::new());
    for row in rows {
        // Writing to memory can't fail.
        let _ = writer.write_record(row.iter().map(|cell| guard(cell).into_owned()));
    }
    let bytes = writer.into_inner().unwrap_or_default();
    String::from_utf8(bytes).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cells(row: &Row) -> Vec<(Column, &str)> {
        Column::ALL
            .into_iter()
            .filter_map(|column| row.get(column).map(|value| (column, value)))
            .collect()
    }

    fn one(text: &str) -> Row {
        let rows = read(text).unwrap();
        assert_eq!(rows.len(), 1, "{rows:?}");
        rows.into_iter().next().unwrap()
    }

    #[test]
    fn reads_rows_by_their_headings_in_any_order() {
        let rows = read(
            "role,Email,NAME,manager email,Title,department,location\n\
             admin,ada@example.com,Ada Lovelace,grace@example.com,Analyst,Engines,London\n\
             ,bo@example.com,,,,,\n",
        )
        .unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(
            cells(&rows[0]),
            [
                (Column::Email, "ada@example.com"),
                (Column::Name, "Ada Lovelace"),
                (Column::Title, "Analyst"),
                (Column::Department, "Engines"),
                (Column::Location, "London"),
                (Column::ManagerEmail, "grace@example.com"),
                (Column::Role, "admin"),
            ]
        );
        assert_eq!((rows[0].line, rows[1].line), (2, 3));
        assert_eq!(cells(&rows[1]), [(Column::Email, "bo@example.com")]);
    }

    #[test]
    fn headings_ignore_case_spacing_underscores_and_take_common_names() {
        let row = one(
            " Email Address ,Display_Name,JOB-TITLE,Manager_Email\nada@x.org,Ada,Analyst,g@x.org\n",
        );
        assert_eq!(
            cells(&row),
            [
                (Column::Email, "ada@x.org"),
                (Column::Name, "Ada"),
                (Column::Title, "Analyst"),
                (Column::ManagerEmail, "g@x.org"),
            ]
        );
    }

    #[test]
    fn a_byte_order_mark_crlf_and_quotes_are_read_as_spreadsheets_write_them() {
        let row = one("\u{feff}email,name,title\r\n\
             ada@x.org,\"Lovelace, Ada\",\"The \"\"first\"\" programmer\"\r\n");
        assert_eq!(row.get(Column::Email), Some("ada@x.org"));
        assert_eq!(row.get(Column::Name), Some("Lovelace, Ada"));
        assert_eq!(row.get(Column::Title), Some("The \"first\" programmer"));
    }

    #[test]
    fn a_quoted_line_break_stays_in_its_cell_and_lines_count_from_where_rows_start() {
        let rows = read("email,title\n\na@x.org,\"Two\nlines\"\n\nb@x.org,One\n").unwrap();
        assert_eq!(rows[0].get(Column::Title), Some("Two\nlines"));
        assert_eq!((rows[0].line, rows[1].line), (3, 6));
    }

    #[test]
    fn semicolons_and_tabs_separate_cells_when_the_first_line_uses_them() {
        let row = one("email;name;title\nada@x.org;Ada, Countess;Analyst\n");
        assert_eq!(row.get(Column::Name), Some("Ada, Countess"));
        let row = one("email\tname\nada@x.org\tAda Lovelace\n");
        assert_eq!(row.get(Column::Name), Some("Ada Lovelace"));
    }

    #[test]
    fn cells_are_trimmed_blank_ones_are_none_and_missing_ones_are_blank() {
        let row = one("email,name,title\n  ada@x.org  ,   ,\n");
        assert_eq!(cells(&row), [(Column::Email, "ada@x.org")]);
        let row = one("email,name,title\nada@x.org\n");
        assert_eq!(cells(&row), [(Column::Email, "ada@x.org")]);
        assert!(!row.overflows);
    }

    #[test]
    fn cells_beyond_the_header_are_noticed_unless_blank() {
        let rows = read("email,name\na@x.org,A,extra\nb@x.org,B,,\n").unwrap();
        assert!(rows[0].overflows);
        assert!(!rows[1].overflows);
    }

    #[test]
    fn unnamed_columns_are_refused_unless_they_are_empty() {
        let rows = read("email,name,\na@x.org,A,\n").unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(
            read("email,,name\na@x.org,oops,A\n").unwrap_err(),
            ["Column 2 has values but no heading. Name it, or remove it."]
        );
    }

    #[test]
    fn unknown_repeated_and_missing_columns_are_named_together() {
        assert_eq!(
            read("Phone,email,Team,EMAIL\n1,a@x.org,x,a@x.org\n").unwrap_err(),
            [
                "The column “EMAIL” repeats “email”. Keep one.",
                "Beacon can’t import the columns “Phone” and “Team”. Remove them, or use these \
                 headings: email, name, title, department, location, manager email, role.",
            ]
        );
        assert_eq!(
            read("name,title\nAda,Analyst\n").unwrap_err(),
            ["The file needs an “email” column, named in its first row."]
        );
    }

    #[test]
    fn messages_quote_headings_short_so_they_stay_small() {
        // “email”, 900,000 spaces and “address” name the email column; 63 more say “email”
        // again. Quoting the long heading in each message made 0.9 MB into 57 MB.
        let text = format!(
            "email{}address{}\na@x.org\n",
            " ".repeat(900_000),
            ",email".repeat(63)
        );
        let errors = read(&text).unwrap_err();
        assert_eq!(errors.len(), 63);
        assert_eq!(
            errors[0],
            "The column “email” repeats “email address”. Keep one."
        );
        let size: usize = errors.iter().map(String::len).sum();
        assert!(size < 8 * 1024, "{size} bytes");

        // Headings are quoted with runs of spaces as one, and cut at 40 characters.
        let long = "Phone   number ".repeat(10);
        assert_eq!(
            read(&format!("email,{long},Team\na@x.org,1,2\n")).unwrap_err(),
            [
                "Beacon can’t import the columns “Phone number Phone number Phone number P…” and \
                 “Team”. Remove them, or use these headings: email, name, title, department, \
                 location, manager email, role."
            ]
        );
        assert_eq!(
            read(&format!("{long}email,Email\na@x.org,1\n")).unwrap_err()[0],
            "Beacon can’t import the column “Phone number Phone number Phone number P…”. Remove \
             it, or use these headings: email, name, title, department, location, manager \
             email, role."
        );
        let email = format!("email{}", " ".repeat(50));
        assert_eq!(
            read(&format!("Email_Address,{email}x\na@x.org\n")).unwrap_err(),
            [
                "Beacon can’t import the column “email x”. Remove it, or use these headings: email, \
              name, title, department, location, manager email, role."
            ]
        );
        assert_eq!(quote(&"é".repeat(41)), format!("“{}…”", "é".repeat(40)));
        assert_eq!(quote(&"é".repeat(40)), format!("“{}”", "é".repeat(40)));
        assert_eq!(
            quote(&format!("{} b", "a".repeat(39))),
            format!("“{}…”", "a".repeat(39))
        );
    }

    #[test]
    fn empty_files_and_files_of_only_a_header_are_refused() {
        assert_eq!(read("").unwrap_err(), ["The file is empty."]);
        assert_eq!(
            read("\u{feff}\r\n , \n").unwrap_err(),
            ["The file is empty."]
        );
        assert_eq!(
            read("email,name\n\n").unwrap_err(),
            ["The file has no people in it, only its header row."]
        );
    }

    #[test]
    fn at_most_3000_people_and_1_mib() {
        let mut text = String::from("email\n");
        for n in 0..MAX_ROWS {
            text.push_str(&format!("p{n}@x.org\n"));
        }
        assert_eq!(read(&text).unwrap().len(), MAX_ROWS);
        text.push_str("one-more@x.org\n");
        assert_eq!(
            read(&text).unwrap_err(),
            ["The file has more than 3,000 people. Import at most 3,000 at a time."]
        );
        let big = format!("email,name\na@x.org,{}\n", "x".repeat(MAX_BYTES));
        assert_eq!(
            read(&big).unwrap_err(),
            ["The file is larger than 1 MiB. Split it into smaller files."]
        );
    }

    #[test]
    fn reading_stops_at_the_first_row_too_many() {
        // 3,001 people, then a row too wide: the reader never gets that far.
        let mut text = String::from("email\n");
        for n in 0..=MAX_ROWS {
            text.push_str(&format!("p{n}@x.org\n"));
        }
        text.push_str(&"x,".repeat(100));
        assert_eq!(
            read(&text).unwrap_err(),
            ["The file has more than 3,000 people. Import at most 3,000 at a time."]
        );
        // A whole 1 MiB of one-cell rows, about 524,000 of them.
        let mut many = String::from("email\n");
        while many.len() + 2 <= MAX_BYTES {
            many.push_str("a\n");
        }
        assert_eq!(
            read(&many).unwrap_err(),
            ["The file has more than 3,000 people. Import at most 3,000 at a time."]
        );
    }

    #[test]
    fn rows_and_headers_of_more_than_64_columns_are_refused_as_soon_as_read() {
        // 65 values.
        let wide_row = format!("email\na@x.org\n{}x\nb@x.org\n", "x,".repeat(MAX_COLUMNS));
        assert_eq!(
            read(&wide_row).unwrap_err(),
            ["Line 3 has more than 64 columns. Beacon imports 7: remove the others."]
        );
        let wide_header = format!("email,{}\na@x.org\n", "h,".repeat(MAX_COLUMNS));
        assert_eq!(
            read(&wide_header).unwrap_err(),
            ["Line 1 has more than 64 columns. Beacon imports 7: remove the others."]
        );
        // A row of 500 cells among a file of short ones, as a hostile file would have it.
        let hostile = format!(
            "email\n{}1\n{}",
            ",".repeat(499),
            "a@x.org\n".repeat(50_000)
        );
        assert_eq!(
            read(&hostile).unwrap_err(),
            ["Line 2 has more than 64 columns. Beacon imports 7: remove the others."]
        );
    }

    #[test]
    fn trailing_empty_columns_and_many_empty_headings_cost_nothing() {
        // Spreadsheets export empty columns after the last value: they don't count.
        let trailing = format!(
            "email{}\na@x.org{}\n",
            ",".repeat(10_000),
            ",".repeat(10_000)
        );
        assert_eq!(read(&trailing).unwrap().len(), 1);
        // Empty headings between named ones, with values under none of them.
        let gaps = format!(
            "email{}name\na@x.org{}Ada\n",
            ",".repeat(60),
            ",".repeat(60)
        );
        let [row] = read(&gaps).unwrap().try_into().unwrap();
        assert_eq!(row.get(Column::Name), Some("Ada"));
    }

    #[test]
    fn the_guard_keeps_spreadsheets_from_running_cells_as_formulas() {
        for cell in ["=1+2", "+44 20", "-3", "@SUM(A1)", "\tx", "\rx"] {
            assert_eq!(guard(cell), format!("'{cell}"), "{cell:?}");
        }
        for cell in [
            "ada@x.org",
            "Ada",
            "",
            "1=1",
            "a-b",
            "Ann; Lee",
            "Lee, Ann",
            "a;b=c",
        ] {
            assert_eq!(guard(cell), cell, "{cell:?}");
        }
    }

    #[test]
    fn the_guard_catches_formulas_after_a_separator_a_spreadsheet_might_split_at() {
        // A name someone chose for themselves, opened in a spreadsheet that splits at `;`: the
        // `'` goes right before the formula, so the cell it's split into starts `'=`, as text.
        for (cell, guarded) in [
            ("Mal;=1+1", "Mal;'=1+1"),
            ("Mal,=1+1", "Mal,'=1+1"),
            ("Mal; =HYPERLINK(1)", "Mal; '=HYPERLINK(1)"),
            ("x\t+1", "x\t'+1"),
            ("a;-1", "a;'-1"),
            ("a,@b", "a,'@b"),
            ("a;=1;+2", "a;'=1;'+2"),
            ("=1;=2", "'=1;'=2"),
            ("a;\t=1", "a;'\t'=1"),
            (";=1", ";'=1"),
            (" =1", " '=1"),
            ("a;", "a;"),
            ("a; ", "a; "),
        ] {
            assert_eq!(guard(cell), guarded, "{cell:?}");
        }
    }

    #[test]
    fn writes_quoted_guarded_crlf_csv() {
        let text = write(&[
            vec!["email".into(), "name".into()],
            vec!["ada@x.org".into(), "Lovelace, Ada".into()],
            vec!["=evil@x.org".into(), "Say \"hi\"\nthere".into()],
        ]);
        assert_eq!(
            text,
            "\"email\",\"name\"\r\n\"ada@x.org\",\"Lovelace, Ada\"\r\n\"'=evil@x.org\",\"Say \"\"hi\"\"\nthere\"\r\n"
        );
        // Quoted, a semicolon stays inside its cell where a spreadsheet splits at semicolons.
        assert_eq!(write(&[vec!["Mal;=1+1".into()]]), "\"Mal;'=1+1\"\r\n");
    }
}
