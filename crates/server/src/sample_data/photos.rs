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

use super::generate::{Dice, Person};
use super::names::Reading;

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

#[cfg(test)]
mod tests {
    use std::collections::{BTreeMap, BTreeSet};

    use beacon_media::{ImageFormat, probe};
    use time::OffsetDateTime;

    use super::*;
    use crate::media::pipeline::MIN_PHOTO_SIDE;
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
            assert!(256 >= MIN_PHOTO_SIDE);
        }
        let total: usize = BUNDLED.iter().map(|photo| photo.bytes.len()).sum();
        assert!(total < 1024 * 1024, "{total} bytes");
    }

    #[test]
    fn the_credits_name_every_photo_and_who_it_may_go_to() {
        let credits = include_str!("photos/CREDITS.md");
        let rows: BTreeMap<String, String> = credits
            .lines()
            .filter_map(|line| {
                let cells: Vec<&str> = line.split('|').map(str::trim).collect();
                let file = cells.get(1)?.strip_prefix('`')?.strip_suffix(".jpg`")?;
                Some((file.to_owned(), (*cells.get(5)?).to_owned()))
            })
            .collect();

        assert_eq!(rows.len(), BUNDLED.len(), "{rows:?}");
        for (n, photo) in BUNDLED.iter().enumerate() {
            let expected = match photo.shows {
                Shows::Woman => "a woman",
                Shows::Man => "a man",
                Shows::Anyone => "anyone",
            };
            assert_eq!(rows[&format!("{:02}", n + 1)], expected, "photo {}", n + 1);
        }
        assert!(credits.contains("https://unsplash.com/license"));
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
