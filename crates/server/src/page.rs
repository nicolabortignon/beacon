//! Cursor pagination for the lists added with groups and posts: page sizes, and cursors that are
//! opaque to clients (base64url-encoded JSON).

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::Serialize;
use serde::de::DeserializeOwned;
use time::format_description::well_known::Rfc3339;
use time::{OffsetDateTime, UtcOffset};

use crate::http::ApiError;

/// Longest name a cursor may carry, in characters: well over the longest name (100).
const MAX_CURSOR_NAME: usize = 200;

/// Default page size of feeds and group lists.
pub const DEFAULT_LIMIT: i64 = 20;
/// Largest page of feeds and group lists.
pub const MAX_LIMIT: i64 = 50;

/// The `limit` query parameter: `default` when absent or empty, otherwise 1 to `max`.
pub fn limit(value: Option<&str>, default: i64, max: i64) -> Result<i64, ApiError> {
    match value.map(str::trim) {
        None | Some("") => Ok(default),
        Some(limit) => limit
            .parse::<i64>()
            .ok()
            .filter(|limit| (1..=max).contains(limit))
            .ok_or_else(|| ApiError::invalid("limit", format!("Use a number from 1 to {max}."))),
    }
}

/// Where a page ends. Each list has its own cursor type, with its own field names, so a cursor
/// from one list doesn't fit another.
pub trait Cursor: Serialize + DeserializeOwned {
    fn encode(&self) -> String {
        URL_SAFE_NO_PAD.encode(serde_json::to_vec(self).expect("cursors serialize"))
    }

    /// The `cursor` query parameter: `None` when absent or empty, `validation_failed` when it
    /// isn't one of this list's cursors.
    fn decode(text: Option<&str>) -> Result<Option<Self>, ApiError> {
        let Some(text) = text.filter(|text| !text.is_empty()) else {
            return Ok(None);
        };
        URL_SAFE_NO_PAD
            .decode(text)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .map(Some)
            .ok_or_else(invalid_cursor)
    }

    /// [`Cursor::decode`] for a list whose cursors carry a sort name, which `name` gives: also
    /// `validation_failed` when it's a name nothing listed could have (see [`fits_cursor`]).
    fn decode_named(
        text: Option<&str>,
        name: impl Fn(&Self) -> &str,
    ) -> Result<Option<Self>, ApiError> {
        match Self::decode(text)? {
            Some(cursor) if !fits_cursor(name(&cursor)) => Err(invalid_cursor()),
            cursor => Ok(cursor),
        }
    }
}

/// `validation_failed` on `cursor`.
fn invalid_cursor() -> ApiError {
    ApiError::invalid("cursor", "This cursor isn't valid for this list.")
}

/// An RFC 3339 moment the database can be asked about, in UTC: `None` unless `text` is one.
///
/// RFC 3339 allows `9999-12-31T23:59:59-23:59`, which is in the year 10000 in UTC, past what the
/// server's date type holds: sending it to Postgres would panic. So a moment counts only once it
/// has a UTC equivalent.
pub fn parse_moment(text: &str) -> Option<OffsetDateTime> {
    OffsetDateTime::parse(text, &Rfc3339)
        .ok()?
        .checked_to_offset(UtcOffset::UTC)
}

/// For a cursor's times, as `#[serde(with = "page::moment")]`: written as RFC 3339, and read only
/// as what [`parse_moment`] accepts, so a tampered cursor is refused like any other bad one.
pub mod moment {
    use serde::de::Error;
    use serde::{Deserialize, Deserializer, Serializer};
    use time::OffsetDateTime;

    pub fn serialize<S: Serializer>(
        value: &OffsetDateTime,
        serializer: S,
    ) -> Result<S::Ok, S::Error> {
        time::serde::rfc3339::serialize(value, serializer)
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(
        deserializer: D,
    ) -> Result<OffsetDateTime, D::Error> {
        let text = String::deserialize(deserializer)?;
        super::parse_moment(&text).ok_or_else(|| D::Error::custom("not a moment in range"))
    }
}

/// Whether `name`, from a cursor, could be the sort name of something listed: at most 200
/// characters, without control characters, which names can't hold (and a NUL Postgres can't
/// even take). Lists that carry names in their cursors refuse others as `validation_failed`.
pub fn fits_cursor(name: &str) -> bool {
    name.chars().count() <= MAX_CURSOR_NAME && !name.chars().any(char::is_control)
}

/// Splits a page fetched with `limit + 1` rows into the page and the cursor for the next one,
/// if there is a next one.
pub fn split<T, C: Cursor>(
    mut rows: Vec<T>,
    limit: i64,
    cursor: impl Fn(&T) -> C,
) -> (Vec<T>, Option<String>) {
    let limit = usize::try_from(limit).expect("limits are positive");
    let more = rows.len() > limit;
    rows.truncate(limit);
    let next = more
        .then(|| rows.last().map(|last| cursor(last).encode()))
        .flatten();
    (rows, next)
}

#[cfg(test)]
mod tests {
    use serde::Deserialize;
    use uuid::Uuid;

    use super::*;

    #[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
    #[serde(deny_unknown_fields)]
    struct PostCursor {
        #[serde(rename = "p")]
        post: Uuid,
    }

    impl Cursor for PostCursor {}

    #[test]
    fn limits_default_and_stay_in_range() {
        assert_eq!(limit(None, 20, 50).unwrap(), 20);
        assert_eq!(limit(Some(" "), 20, 50).unwrap(), 20);
        assert_eq!(limit(Some("50"), 20, 50).unwrap(), 50);
        for bad in ["0", "51", "-1", "ten"] {
            assert!(limit(Some(bad), 20, 50).is_err(), "{bad}");
        }
    }

    #[test]
    fn cursors_round_trip_and_reject_anything_else() {
        let cursor = PostCursor {
            post: Uuid::now_v7(),
        };

        let decoded = PostCursor::decode(Some(&cursor.encode())).unwrap();

        assert_eq!(decoded, Some(cursor));
        assert_eq!(PostCursor::decode(None).unwrap(), None);
        assert_eq!(PostCursor::decode(Some("")).unwrap(), None);
        let other_list = URL_SAFE_NO_PAD.encode(br#"{"p":"x","n":"ada"}"#);
        for bad in ["not base64!", "e30", other_list.as_str()] {
            assert!(PostCursor::decode(Some(bad)).is_err(), "{bad}");
        }
    }

    #[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
    #[serde(deny_unknown_fields)]
    struct TimeCursor {
        #[serde(rename = "t", with = "moment")]
        at: OffsetDateTime,
    }

    impl Cursor for TimeCursor {}

    #[test]
    fn moments_are_rfc_3339_with_a_utc_equivalent() {
        let utc = |text| parse_moment(text).map(|at| (at, at.offset()));
        let noon = OffsetDateTime::parse("2027-01-01T12:00:00Z", &Rfc3339).unwrap();
        assert_eq!(
            utc("2027-01-01T13:00:00+01:00"),
            Some((noon, UtcOffset::UTC))
        );
        assert!(parse_moment("9999-12-31T23:59:59Z").is_some());
        assert!(parse_moment("0000-01-01T00:00:00+23:59").is_some());
        for bad in [
            "9999-12-31T23:59:59-23:59",
            "9999-12-31T23:00:00-01:00",
            "2027-01-01",
            "now",
        ] {
            assert_eq!(parse_moment(bad), None, "{bad}");
        }
    }

    #[test]
    fn cursors_with_times_out_of_range_are_refused() {
        let cursor = TimeCursor {
            at: parse_moment("2027-01-01T12:00:00Z").unwrap(),
        };
        assert_eq!(
            TimeCursor::decode(Some(&cursor.encode())).unwrap(),
            Some(cursor)
        );
        let tampered = URL_SAFE_NO_PAD.encode(br#"{"t":"9999-12-31T23:59:59-23:59"}"#);
        assert!(TimeCursor::decode(Some(&tampered)).is_err());
    }

    #[test]
    fn pages_end_with_a_cursor_only_when_more_follow() {
        let ids: Vec<Uuid> = (0..3).map(|_| Uuid::now_v7()).collect();
        let to_cursor = |id: &Uuid| PostCursor { post: *id };

        let (page, next) = split(ids.clone(), 2, to_cursor);
        assert_eq!(page, ids[..2]);
        let next = PostCursor::decode(next.as_deref()).unwrap();
        assert_eq!(next, Some(PostCursor { post: ids[1] }));

        let (page, next) = split(ids.clone(), 3, to_cursor);
        assert_eq!(page, ids);
        assert_eq!(next, None);
    }

    #[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
    #[serde(deny_unknown_fields)]
    struct NameCursor {
        #[serde(rename = "n")]
        name: String,
    }

    impl Cursor for NameCursor {}

    #[test]
    fn named_cursors_are_refused_for_names_nothing_could_have() {
        let decode = |name: &str| {
            let text = URL_SAFE_NO_PAD.encode(serde_json::json!({ "n": name }).to_string());
            NameCursor::decode_named(Some(&text), |cursor| &cursor.name)
        };

        assert_eq!(
            decode("ada lovelace").unwrap(),
            Some(NameCursor {
                name: "ada lovelace".to_owned()
            })
        );
        assert_eq!(
            NameCursor::decode_named(None, |cursor| &cursor.name).unwrap(),
            None
        );
        for unfit in ["nul\u{0}byte".to_owned(), "a".repeat(201)] {
            assert!(decode(&unfit).is_err(), "{unfit:?}");
        }
        assert!(NameCursor::decode_named(Some("e30"), |cursor| &cursor.name).is_err());
    }

    #[test]
    fn cursors_carry_only_names_something_could_have() {
        assert!(fits_cursor("ada lovelace"));
        assert!(fits_cursor(&"\u{e9}".repeat(200)), "characters, not bytes");
        assert!(!fits_cursor(&"a".repeat(201)));
        for control in ["nul\u{0}byte", "tab\there", "line\nbreak", "del\u{7f}"] {
            assert!(!fits_cursor(control), "{control:?}");
        }
    }
}
