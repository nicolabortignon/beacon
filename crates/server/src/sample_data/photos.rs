//! Sample people's profile photos: 40 photos bundled with the server (downloaded once from Lorem
//! Picsum, under the Unsplash Licence; see `photos/CREDITS.md`), given to two thirds of sample
//! people as real profile photos, with the same rows, variants and serving as a photo someone set
//! themselves. Nothing is fetched at runtime.
//!
//! - **Chosen** with the rest of the organisation, from a stream of the seed of their own, so
//!   the rest of sample data is as it was: two thirds of the people (rounded down), at random; a
//!   photo of a woman or of a man only for someone whose first name is read that way (or either
//!   way); and for each, the photo used least so far of those that fit them, so nobody shares a
//!   photo until every one that fits them is taken.
//! - **Made** as a person's own photo is, by the media worker within the upload limits
//!   ([`processing::clean_photo`], counted against the owner adding sample data), but once a run
//!   for each bundled photo rather than once a person.
//! - **Stored** as each person's own media row and files. A local store links each person's files
//!   to those of the first person with the same photo ([`MediaStore::copy`]): objects are never
//!   changed once written, and deleting one name leaves the others whole, so no clean-up, removal
//!   or take-back can touch anyone else's photo, and 2,000 photos take the room of 40.
//! - **On record before any file is written**: the rows are committed, unattached and owned by
//!   the owner adding sample data, before the run's transaction begins, and the transaction gives
//!   each to its person and attaches it. A run that fails takes them back, rows then files; if the
//!   server stops, the clean-up deletes them, files and all, as unattached uploads a day later.
//! - **Removed** with the sample people (see `remove`): let go of in the removal's transaction
//!   (a change of no size, so it never holds `media_totals`), their rows and files deleted once it
//!   has committed ([`purge`]), or by the hourly clean-up if that's cut off.
//!
//! [`MediaStore::copy`]: crate::media::store::MediaStore::copy

use std::collections::{BTreeMap, BTreeSet};

use anyhow::Context;
use sqlx::types::Json;
use sqlx::{PgConnection, Postgres, Transaction};
use uuid::Uuid;

use super::generate::{Dice, Person, SampleOrg};
use super::names::Reading;
use super::write::{BATCH, Stage};
use super::{Progress, SampleDataStep};
use crate::media::pipeline::{ImageFormat, ProcessedImage, VariantName};
use crate::media::store::storage_key;
use crate::media::{IMAGES_PER_PERSON, Media, MediaRow, processing};
use crate::photos::PHOTO_VARIANTS;

/// Who a bundled photo may go to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Shows {
    /// A woman: people whose name is read as a woman's, or either way.
    Woman,
    /// A man: people whose name is read as a man's, or either way.
    Man,
    /// Anyone: animals, plants, food, places, and people who could be anyone.
    Anyone,
}

impl Shows {
    fn fits(self, reading: Reading) -> bool {
        match self {
            Self::Woman => reading != Reading::Masculine,
            Self::Man => reading != Reading::Feminine,
            Self::Anyone => true,
        }
    }
}

/// A photo bundled with the server: a 256 × 256 px JPEG.
pub(super) struct Bundled {
    pub bytes: &'static [u8],
    pub shows: Shows,
}

macro_rules! bundled {
    ($($file:literal: $shows:ident,)*) => {
        [$(Bundled {
            bytes: include_bytes!(concat!("photos/", $file, ".jpg")),
            shows: Shows::$shows,
        },)*]
    };
}

/// The photos, in the order of `photos/CREDITS.md`.
pub(super) const BUNDLED: [Bundled; 40] = bundled![
    "01": Woman, "02": Woman, "03": Woman, "04": Woman, "05": Woman, "06": Woman, "07": Woman,
    "08": Woman, "09": Man, "10": Man, "11": Man, "12": Man, "13": Man, "14": Man, "15": Anyone,
    "16": Anyone, "17": Anyone, "18": Anyone, "19": Anyone, "20": Anyone, "21": Anyone,
    "22": Anyone, "23": Anyone, "24": Anyone, "25": Anyone, "26": Anyone, "27": Anyone,
    "28": Anyone, "29": Anyone, "30": Anyone, "31": Anyone, "32": Anyone, "33": Anyone,
    "34": Anyone, "35": Anyone, "36": Anyone, "37": Anyone, "38": Anyone, "39": Anyone,
    "40": Anyone,
];

/// Mixed into the seed for choosing photos, so the rest of the organisation is generated from
/// the seed exactly as it was before there were photos: "photos" in ASCII.
const STREAM: u64 = 0x7068_6f74_6f73;

/// Gives two thirds of `people` (rounded down) one of the [`BUNDLED`] photos, from `seed`.
pub(super) fn choose(people: &mut [Person], seed: u64) {
    let mut d = Dice::new(seed ^ STREAM);
    let mut chosen = d.sample(people.len(), people.len() * 2 / 3);
    chosen.sort_unstable();
    let mut uses = [0_usize; BUNDLED.len()];
    for person in chosen {
        let reading = people[person].reading;
        let fitting = || (0..BUNDLED.len()).filter(|&photo| BUNDLED[photo].shows.fits(reading));
        let least = fitting()
            .map(|photo| uses[photo])
            .min()
            .expect("photos of anyone fit everyone");
        let candidates: Vec<usize> = fitting().filter(|&photo| uses[photo] == least).collect();
        let photo = *d.pick(&candidates);
        uses[photo] += 1;
        people[person].photo = Some(photo);
    }
}

/// Files written at once: each waits mostly for the disk (a link, then syncing its directory), so
/// several at a time keep it busy.
const FILES_AT_ONCE: usize = 32;

/// Makes each bundled photo that `org`'s people have, once, as anyone's own photo is made: by the
/// media worker, within the limits, counted against `owner` (the owner adding sample data), as
/// many at a time as one person's images may be processed. Reports progress through `span`.
pub(super) async fn make(
    media: &Media,
    owner: Uuid,
    org: &SampleOrg,
    progress: &mut Progress,
    span: (u8, u8),
) -> anyhow::Result<BTreeMap<usize, ProcessedImage>> {
    let used: BTreeSet<usize> = org
        .people
        .iter()
        .filter_map(|person| person.photo)
        .collect();
    let mut stage = Stage::start(progress, SampleDataStep::People, span, used.len()).await;
    let jobs = used.into_iter().map(|photo| {
        let media = media.clone();
        async move {
            let bytes = BUNDLED[photo].bytes.to_vec();
            let processed = processing::clean_photo(&media, owner, bytes, ImageFormat::Jpeg)
                .await
                .map_err(anyhow::Error::new)
                .with_context(|| format!("making bundled photo {:02}", photo + 1))?;
            Ok((photo, processed))
        }
    });
    let made = all_of(jobs, IMAGES_PER_PERSON, &mut stage).await?;
    Ok(made.into_iter().collect())
}

/// Runs `jobs`, `at_once` at a time, each in a task of its own, telling `stage` as each ends,
/// and returns what they made. At the first failure, no more start, and it returns that failure
/// once those running have ended, so none is still writing while its photos are taken back.
async fn all_of<T: Send + 'static>(
    jobs: impl IntoIterator<Item = impl Future<Output = anyhow::Result<T>> + Send + 'static>,
    at_once: usize,
    stage: &mut Stage<'_>,
) -> anyhow::Result<Vec<T>> {
    let mut jobs = jobs.into_iter();
    let mut running = tokio::task::JoinSet::new();
    let mut done = Vec::new();
    let mut failed = None;
    loop {
        while failed.is_none() && running.len() < at_once {
            let Some(job) = jobs.next() else { break };
            running.spawn(job);
        }
        let Some(ended) = running.join_next().await else {
            break;
        };
        match ended
            .context("a task storing sample people's photos")
            .and_then(|made| made)
        {
            Ok(made) => {
                done.push(made);
                stage.wrote(1).await;
            }
            Err(error) => {
                failed.get_or_insert(error);
            }
        }
    }
    match failed {
        Some(error) => Err(error),
        None => Ok(done),
    }
}

/// Sample people's photos, on record and stored, but nobody's yet: unattached, and owned by the
/// owner adding sample data, until [`Stored::attach`] gives each to its person.
pub(super) struct Stored {
    /// Each person's photo (its media ID), by their index in the organisation.
    pub by_person: Vec<Option<Uuid>>,
    /// Each photo and its person, by media ID.
    rows: Vec<(Uuid, Uuid)>,
}

/// Puts `made` on record as `org`'s people's photos, one media row each, committed on `conn`
/// (outside any transaction) before any file is written, then writes each person's files: the
/// first person with a photo gets its bytes, and the others copies ([`MediaStore::copy`], links
/// in a local store). A photo that can't be stored is taken back, with the others, before the
/// error is returned. Reports progress through `span`.
///
/// [`MediaStore::copy`]: crate::media::store::MediaStore::copy
pub(super) async fn store(
    conn: &mut PgConnection,
    media: &Media,
    owner: Uuid,
    org: &SampleOrg,
    made: &BTreeMap<usize, ProcessedImage>,
    progress: &mut Progress,
    span: (u8, u8),
) -> anyhow::Result<Stored> {
    let mut by_person = vec![None; org.people.len()];
    let mut rows = Vec::new();
    let mut media_rows = Vec::new();
    for (index, person) in org.people.iter().enumerate() {
        let Some(photo) = person.photo else { continue };
        let processed = made.get(&photo).context("a photo nobody made")?;
        let id = Uuid::now_v7();
        media_rows.push((
            photo,
            MediaRow::image(
                id,
                Some(owner),
                "photo",
                processed,
                VariantName::Large,
                &PHOTO_VARIANTS,
                storage_key(id),
            ),
        ));
        by_person[index] = Some(id);
        rows.push((id, person.id));
    }
    let stored = Stored { by_person, rows };
    let mut stage = Stage::start(progress, SampleDataStep::People, span, media_rows.len()).await;
    for batch in media_rows.chunks(BATCH) {
        if let Err(error) = insert(conn, batch.iter().map(|(_, row)| row)).await {
            stored.take_back(conn, media).await;
            return Err(error).context("recording sample people's photos");
        }
    }
    // The first person with each photo gets its bytes, then everyone else copies of theirs.
    let mut originals: BTreeMap<usize, String> = BTreeMap::new();
    let mut writes = Vec::new();
    let mut copies = Vec::new();
    for (photo, row) in &media_rows {
        let (media, key) = (media.clone(), row.storage_key.clone());
        match originals.get(photo) {
            None => {
                originals.insert(*photo, key.clone());
                let processed = made[photo].clone();
                writes.push(async move { write(&media, &processed, &key).await });
            }
            Some(original) => {
                let original = original.clone();
                copies.push(async move { copy(&media, &original, &key).await });
            }
        }
    }
    let mut written = all_of(writes, FILES_AT_ONCE, &mut stage).await;
    if written.is_ok() {
        written = all_of(copies, FILES_AT_ONCE, &mut stage).await;
    }
    if let Err(error) = written {
        stored.take_back(conn, media).await;
        return Err(error).context("storing sample people's photos");
    }
    Ok(stored)
}

/// Records `rows`, each an image of [`PHOTO_VARIANTS`], in one statement.
async fn insert(
    conn: &mut PgConnection,
    rows: impl Iterator<Item = &MediaRow> + Clone,
) -> Result<(), sqlx::Error> {
    let ids: Vec<Uuid> = rows.clone().map(|row| row.id).collect();
    let owners: Vec<Option<Uuid>> = rows.clone().map(|row| row.owner_id).collect();
    let names: Vec<&str> = rows.clone().map(|row| row.name.as_str()).collect();
    let types: Vec<&str> = rows.clone().map(|row| row.content_type.as_str()).collect();
    let variants: Vec<Json<&BTreeMap<String, String>>> =
        rows.clone().map(|row| Json(&row.variant_types.0)).collect();
    let sizes: Vec<i64> = rows.clone().map(|row| row.size).collect();
    let widths: Vec<Option<i32>> = rows.clone().map(|row| row.width).collect();
    let heights: Vec<Option<i32>> = rows.clone().map(|row| row.height).collect();
    let placeholders: Vec<Option<&str>> =
        rows.clone().map(|row| row.placeholder.as_deref()).collect();
    let keys: Vec<&str> = rows.map(|row| row.storage_key.as_str()).collect();
    sqlx::query(
        "insert into media (id, owner_id, kind, name, content_type, variant_types, size, width, \
             height, animated, placeholder, storage_key) \
         select m.id, m.owner_id, 'image', m.name, m.content_type, m.variant_types, m.size, \
             m.width, m.height, false, m.placeholder, m.storage_key \
         from unnest($1::uuid[], $2::uuid[], $3::text[], $4::text[], $5::jsonb[], $6::int8[], \
             $7::int4[], $8::int4[], $9::text[], $10::text[]) \
             as m (id, owner_id, name, content_type, variant_types, size, width, height, \
                   placeholder, storage_key)",
    )
    .bind(&ids)
    .bind(&owners)
    .bind(&names)
    .bind(&types)
    .bind(&variants)
    .bind(&sizes)
    .bind(&widths)
    .bind(&heights)
    .bind(&placeholders)
    .bind(&keys)
    .execute(conn)
    .await
    .map(drop)
}

/// Writes a photo's files under `key`.
async fn write(media: &Media, processed: &ProcessedImage, key: &str) -> anyhow::Result<()> {
    for variant in PHOTO_VARIANTS {
        let bytes = processed.variant(variant).bytes.clone();
        let object = format!("{key}/{}", variant.as_str());
        media.store().put_bytes(&object, bytes).await?;
    }
    Ok(())
}

/// Copies the photo stored under `original` to `key`.
async fn copy(media: &Media, original: &str, key: &str) -> anyhow::Result<()> {
    for variant in PHOTO_VARIANTS {
        let (from, to) = (
            format!("{original}/{}", variant.as_str()),
            format!("{key}/{}", variant.as_str()),
        );
        media.store().copy(&from, &to).await?;
    }
    Ok(())
}

impl Stored {
    /// How many photos there are.
    pub fn len(&self) -> usize {
        self.rows.len()
    }

    /// Gives each photo to its person and attaches it, in the run's transaction, once the people
    /// are written (with their `photo_media_id`).
    pub async fn attach(&self, tx: &mut Transaction<'_, Postgres>) -> Result<(), sqlx::Error> {
        for batch in self.rows.chunks(BATCH) {
            let (ids, people): (Vec<Uuid>, Vec<Uuid>) = batch.iter().copied().unzip();
            sqlx::query(
                "update media m set owner_id = a.person, attached_at = now() \
                 from unnest($1::uuid[], $2::uuid[]) as a (id, person) where m.id = a.id",
            )
            .bind(&ids)
            .bind(&people)
            .execute(&mut **tx)
            .await?;
        }
        Ok(())
    }

    /// Takes back the photos of a run that failed, rows and then files, on `conn` (the run's:
    /// the transaction the run left is rolled back first). Whatever can't be taken back stays an
    /// unattached upload of the owner's, which the clean-up deletes, files and all, a day later.
    pub async fn take_back(&self, conn: &mut PgConnection, media: &Media) {
        let ids: Vec<Uuid> = self.rows.iter().map(|(id, _)| *id).collect();
        let deleted: Result<Vec<String>, sqlx::Error> = sqlx::query_scalar(
            "delete from media where id = any($1) and attached_at is null returning storage_key",
        )
        .bind(&ids)
        .fetch_all(conn)
        .await;
        match deleted {
            Ok(keys) => delete_files(media, &keys).await,
            Err(error) => tracing::warn!(
                %error,
                "can't take back sample people's photos; the clean-up will, in a day"
            ),
        }
    }
}

/// How many photos' rows [`purge`] deletes a statement. Each statement updates `media_totals`,
/// whose one row every media row added or deleted on the instance waits for, so each stays short.
const PURGE_BATCH: usize = 500;

/// Deletes the rows of sample people's photos that a removal let go of, once it has committed,
/// on `conn` (the run's), [`PURGE_BATCH`] a statement, then their files. If a statement fails, or
/// the server stops first, the rows left are due for purging (`purge_at`), so the hourly clean-up
/// deletes them, files and all; nothing serves them meanwhile, since they're detached.
pub(super) async fn purge(conn: &mut PgConnection, media: &Media, ids: &[Uuid]) {
    for batch in ids.chunks(PURGE_BATCH) {
        let deleted: Result<Vec<String>, sqlx::Error> =
            sqlx::query_scalar("delete from media where id = any($1) returning storage_key")
                .bind(batch)
                .fetch_all(&mut *conn)
                .await;
        match deleted {
            Ok(keys) => delete_files(media, &keys).await,
            Err(error) => {
                tracing::warn!(
                    %error,
                    "can't delete sample people's photos; the clean-up will, within the hour"
                );
                return;
            }
        }
    }
}

/// Deletes the files of photos whose rows have gone. A file left behind by a failure is only
/// wasted space, as in the clean-up.
async fn delete_files(media: &Media, keys: &[String]) {
    for key in keys {
        if let Err(error) = media.store().delete_prefix(key).await {
            tracing::warn!(%error, key, "can't delete the files of a sample person's photo");
        }
    }
}

#[cfg(test)]
mod tests {
    use std::collections::{BTreeMap, BTreeSet};

    use beacon_media::{ImageFormat, probe};
    use time::OffsetDateTime;

    use super::*;
    use crate::media::pipeline::MIN_PHOTO_SIDE;
    use crate::media::store::LocalStore;
    use crate::sample_data::{SEED, SampleDataSize, generate};

    fn photos_of(people: &[Person]) -> Vec<Option<usize>> {
        people.iter().map(|person| person.photo).collect()
    }

    #[test]
    fn two_thirds_of_people_get_a_photo_the_same_one_every_time() {
        let now = OffsetDateTime::now_utc();
        for size in SampleDataSize::ALL {
            let org = generate(size, SEED, now).unwrap();
            let with = org.people.iter().filter(|p| p.photo.is_some()).count();

            assert_eq!(with, size as usize * 2 / 3, "{size} people");
            let again = generate(size, SEED, now).unwrap();
            assert_eq!(photos_of(&again.people), photos_of(&org.people), "{size}");
            let other = generate(size, SEED + 1, now).unwrap();
            assert_ne!(photos_of(&other.people), photos_of(&org.people), "{size}");
        }
    }

    #[test]
    fn choosing_photos_touches_nothing_but_the_photos() {
        let now = OffsetDateTime::now_utc();
        let mut org = generate(300, SEED, now).unwrap();
        let before = format!("{:?}", org.people);

        for person in &mut org.people {
            person.photo = None;
        }
        choose(&mut org.people, SEED);

        assert_eq!(format!("{:?}", org.people), before);
    }

    #[test]
    fn photos_of_people_fit_their_names_and_are_shared_out_evenly() {
        let org = generate(3000, SEED, OffsetDateTime::now_utc()).unwrap();
        let mut uses = [0_usize; BUNDLED.len()];
        for person in &org.people {
            if let Some(photo) = person.photo {
                assert!(
                    BUNDLED[photo].shows.fits(person.reading),
                    "{} got photo {photo}",
                    person.display_name
                );
                uses[photo] += 1;
            }
        }
        for shows in [Shows::Woman, Shows::Man, Shows::Anyone] {
            let counts: Vec<usize> = (0..BUNDLED.len())
                .filter(|&photo| BUNDLED[photo].shows == shows)
                .map(|photo| uses[photo])
                .collect();
            let (least, most) = (counts.iter().min().unwrap(), counts.iter().max().unwrap());
            assert!(*least > 0, "{shows:?}: every photo is used");
            assert!(most - least <= 1, "{shows:?}: {counts:?}");
        }
    }

    #[test]
    fn fifty_people_share_no_photo() {
        let org = generate(50, SEED, OffsetDateTime::now_utc()).unwrap();
        let photos: Vec<usize> = org.people.iter().filter_map(|p| p.photo).collect();
        let distinct: BTreeSet<usize> = photos.iter().copied().collect();

        assert_eq!(distinct.len(), photos.len(), "{photos:?}");
    }

    #[test]
    fn every_bundled_photo_is_a_square_jpeg_big_enough_for_a_profile_photo() {
        for (n, photo) in BUNDLED.iter().enumerate() {
            let dimensions = probe(photo.bytes, ImageFormat::Jpeg).unwrap();
            assert_eq!((dimensions.width, dimensions.height), (256, 256), "{n}");
            assert!(
                dimensions.width.min(dimensions.height) >= MIN_PHOTO_SIDE,
                "{n}"
            );
        }
        let total: usize = BUNDLED.iter().map(|photo| photo.bytes.len()).sum();
        assert!(total < 1024 * 1024, "{total} bytes");
    }

    /// The Picsum ID a bundled photo was downloaded as, which Picsum writes into its Exif
    /// ("Picsum ID: 64").
    fn picsum_id(jpeg: &[u8]) -> Option<String> {
        const MARK: &[u8] = b"Picsum ID: ";
        let at = jpeg.windows(MARK.len()).position(|window| window == MARK)? + MARK.len();
        let digits: String = jpeg[at..]
            .iter()
            .take_while(|byte| byte.is_ascii_digit())
            .map(|&byte| char::from(byte))
            .collect();
        (!digits.is_empty()).then_some(digits)
    }

    /// What's wrong with `credits` (the text of `photos/CREDITS.md`): every row of its table must
    /// credit the bundled photo of its place, in order and once each, with five cells: the file,
    /// the Picsum ID written into that file, the photographer, the photo's page on Unsplash (no
    /// two the same), and who it may go to, as [`BUNDLED`] says.
    fn credits_problems(credits: &str) -> Vec<String> {
        let mut problems = Vec::new();
        let rows: Vec<Vec<&str>> = credits
            .lines()
            .filter(|line| line.starts_with("| `"))
            .map(|line| line.trim_matches('|').split('|').map(str::trim).collect())
            .collect();
        if rows.len() != BUNDLED.len() {
            problems.push(format!("{} rows for {} photos", rows.len(), BUNDLED.len()));
        }
        let mut ids = BTreeSet::new();
        let mut pages = BTreeSet::new();
        for (n, (row, photo)) in rows.iter().zip(&BUNDLED).enumerate() {
            let file = format!("`{:02}.jpg`", n + 1);
            let &[named, id, photographer, source, shows] = row.as_slice() else {
                problems.push(format!("row {}: not five cells: {row:?}", n + 1));
                continue;
            };
            if named != file {
                problems.push(format!("row {}: {named}, not {file}", n + 1));
            }
            if picsum_id(photo.bytes).as_deref() != Some(id) {
                problems.push(format!("{file}: Picsum ID {id:?}, not the file's"));
            }
            if !ids.insert(id) {
                problems.push(format!("{file}: Picsum ID {id} twice"));
            }
            if photographer.is_empty() || photographer.chars().any(char::is_control) {
                problems.push(format!("{file}: photographer {photographer:?}"));
            }
            let page = source
                .strip_prefix("<https://unsplash.com/photos/")
                .and_then(|rest| rest.strip_suffix('>'))
                .filter(|page| {
                    !page.is_empty()
                        && page
                            .chars()
                            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
                });
            match page {
                None => problems.push(format!("{file}: source {source:?}")),
                Some(page) if !pages.insert(page) => {
                    problems.push(format!("{file}: source {source} twice"));
                }
                Some(_) => {}
            }
            let expected = match photo.shows {
                Shows::Woman => "a woman",
                Shows::Man => "a man",
                Shows::Anyone => "anyone",
            };
            if shows != expected {
                problems.push(format!("{file}: for {shows:?}, not {expected:?}"));
            }
        }
        if !credits.contains("https://unsplash.com/license") {
            problems.push("no link to the Unsplash Licence".to_owned());
        }
        problems
    }

    #[test]
    fn the_credits_name_every_photo_its_photographer_its_source_and_who_it_may_go_to() {
        let credits = include_str!("photos/CREDITS.md");
        assert_eq!(credits_problems(credits), Vec::<String>::new());

        // And the check refuses credits with a row twice, or a cell wrong.
        let row = |file: &str| {
            credits
                .lines()
                .find(|line| line.starts_with(&format!("| `{file}.jpg`")))
                .unwrap()
        };
        let (second, third) = (row("02"), row("03"));
        let changed = |from: &str, to: &str| credits.replacen(from, to, 1);
        for (what, wrong) in [
            (
                "a row twice",
                changed(second, &format!("{second}\n{second}")),
            ),
            ("a row in place of another", changed(third, second)),
            ("a row missing", changed(&format!("{second}\n"), "")),
            ("another Picsum ID", changed("| 633 |", "| 634 |")),
            ("no photographer", changed("| Doug Robichaud |", "|  |")),
            (
                "another site",
                changed(
                    "<https://unsplash.com/photos/C4ny6HRtBZI>",
                    "<https://example.com/>",
                ),
            ),
            (
                "a source twice",
                changed(
                    "<https://unsplash.com/photos/C4ny6HRtBZI>",
                    "<https://unsplash.com/photos/AHBiSKaENwc>",
                ),
            ),
            ("a cell missing", changed("| Doug Robichaud ", "")),
            (
                "the wrong people",
                changed("| a woman |\n| `03.jpg`", "| anyone |\n| `03.jpg`"),
            ),
        ] {
            assert_ne!(wrong, credits, "{what}: the change applies");
            assert!(!credits_problems(&wrong).is_empty(), "{what}");
        }
    }

    /// What the media worker would make of a bundled photo, without the worker: two squares.
    fn made_without_a_worker(org: &SampleOrg) -> BTreeMap<usize, ProcessedImage> {
        let square = |name: VariantName, side: u32, photo: usize| beacon_media::Variant {
            name,
            content_type: "image/jpeg",
            width: side,
            height: side,
            bytes: format!("photo {photo} at {side} px").into_bytes(),
        };
        org.people
            .iter()
            .filter_map(|person| person.photo)
            .map(|photo| {
                let processed = ProcessedImage {
                    width: 256,
                    height: 256,
                    animated: false,
                    placeholder: "AAAA".to_owned(),
                    variants: vec![
                        square(VariantName::Large, 256, photo),
                        square(VariantName::Thumb, 128, photo),
                    ],
                };
                (photo, processed)
            })
            .collect()
    }

    fn files_in(root: &std::path::Path) -> usize {
        fn count(dir: &std::path::Path) -> usize {
            std::fs::read_dir(dir).map_or(0, |entries| {
                entries
                    .map(|entry| entry.unwrap().path())
                    .map(|path| if path.is_dir() { count(&path) } else { 1 })
                    .sum()
            })
        }
        count(&root.join("objects"))
    }

    /// The owner adding sample data, a store in `root`, and 50 people's photos on record and
    /// stored, as a run leaves them just before its transaction.
    async fn stored_for_50(
        db: &sqlx::PgPool,
        root: &tempfile::TempDir,
    ) -> (Media, PgConnection, Stored, Uuid) {
        let owner: Uuid = sqlx::query_scalar(
            "insert into users (email, display_name, org_role) \
             values ('olive@example.com', 'Olive', 'owner') returning id",
        )
        .fetch_one(db)
        .await
        .unwrap();
        let media = Media::new(LocalStore::open(root.path()).unwrap(), 1);
        let org = generate(50, SEED, OffsetDateTime::now_utc()).unwrap();
        let made = made_without_a_worker(&org);
        let mut progress = Progress::new(db.clone());
        let mut conn = db.acquire().await.unwrap().detach();
        let stored = store(&mut conn, &media, owner, &org, &made, &mut progress, (4, 7))
            .await
            .unwrap();
        (media, conn, stored, owner)
    }

    #[sqlx::test(migrator = "crate::db::MIGRATOR")]
    #[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
    async fn photos_are_on_record_as_the_owners_uploads_before_any_file_is_written(
        db: sqlx::PgPool,
    ) {
        let root = tempfile::tempdir().unwrap();
        let (_media, _conn, stored, owner) = stored_for_50(&db, &root).await;

        let rows: Vec<(Option<Uuid>, bool)> = sqlx::query_as(
            "select owner_id, attached_at is null and detached_at is null from media",
        )
        .fetch_all(&db)
        .await
        .unwrap();
        assert_eq!(rows.len(), 33);
        assert_eq!(stored.len(), 33);
        assert!(
            rows.iter().all(|row| *row == (Some(owner), true)),
            "{rows:?}"
        );
        assert_eq!(files_in(root.path()), 66);
    }

    #[sqlx::test(migrator = "crate::db::MIGRATOR")]
    #[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
    async fn a_failed_runs_photos_are_taken_back_rows_and_files(db: sqlx::PgPool) {
        let root = tempfile::tempdir().unwrap();
        let (media, mut conn, stored, _) = stored_for_50(&db, &root).await;

        stored.take_back(&mut conn, &media).await;

        let rows: i64 = sqlx::query_scalar("select count(*) from media")
            .fetch_one(&db)
            .await
            .unwrap();
        assert_eq!((rows, files_in(root.path())), (0, 0));
    }

    #[sqlx::test(migrator = "crate::db::MIGRATOR")]
    #[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
    async fn photos_of_a_run_cut_off_go_with_the_clean_up_a_day_later_files_and_all(
        db: sqlx::PgPool,
    ) {
        let root = tempfile::tempdir().unwrap();
        // The server stops here: nobody attaches them, and nobody takes them back.
        let (media, conn, _stored, _) = stored_for_50(&db, &root).await;
        drop(conn);

        let soon = crate::cleanup::run(&db, &media).await.unwrap().unwrap();
        assert_eq!(soon.unattached_uploads, 0, "uploads of a moment ago stay");
        sqlx::query("update media set created_at = now() - interval '25 hours'")
            .execute(&db)
            .await
            .unwrap();
        let later = crate::cleanup::run(&db, &media).await.unwrap().unwrap();

        assert_eq!(later.unattached_uploads, 33);
        let rows: i64 = sqlx::query_scalar("select count(*) from media")
            .fetch_one(&db)
            .await
            .unwrap();
        assert_eq!((rows, files_in(root.path())), (0, 0));
    }

    #[test]
    fn photos_of_women_and_men_go_to_names_read_that_way_or_either_way() {
        assert!(Shows::Woman.fits(Reading::Feminine));
        assert!(Shows::Woman.fits(Reading::Either));
        assert!(!Shows::Woman.fits(Reading::Masculine));
        assert!(Shows::Man.fits(Reading::Masculine));
        assert!(Shows::Man.fits(Reading::Either));
        assert!(!Shows::Man.fits(Reading::Feminine));
        for reading in [Reading::Feminine, Reading::Masculine, Reading::Either] {
            assert!(Shows::Anyone.fits(reading));
        }
    }
}
