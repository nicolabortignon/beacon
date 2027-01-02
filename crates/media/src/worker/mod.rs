//! The media worker: one image job in a short-lived process of its own, as defence in depth
//! against bugs in the decoders.
//!
//! The server runs `beacon-media-worker` (a thin binary over [`main`]) once per job:
//!
//! 1. the job comes on the command line ([`Job`]);
//! 2. the worker sets its limits ([`Limits`], and no core dumps, no file writes, 16 descriptors,
//!    no new processes) before it reads a byte of input;
//! 3. it reads exactly [`Job::input_bytes`] of image from stdin;
//! 4. it writes one answer ([`Response`]) to stdout and exits 0, or exits with one of the
//!    [`exit`] codes. Anything else, a panic or a signal, is a crash.
//!
//! The server reads the answer with [`decode`], as hostile: a worker a decoder bug has taken over
//! can write anything.

mod job;
mod limits;
mod protocol;

use std::ffi::OsString;
use std::io::{self, BufWriter, Read, Write};
use std::process::ExitCode;
use std::time::Instant;

pub use job::{Job, Limits, Operation};
pub use limits::{OPEN_FILES, shield_server, shielded};
pub use protocol::{
    CheckReport, Expected, ExpectedVariant, IMAGE_VARIANTS, LOGO_VARIANTS, MAGIC, MAX_PLACEHOLDER,
    MAX_TEXT, PHOTO_VARIANTS, ProtocolError, Response, STILL_BYTES_PER_PIXEL, answer_limit, decode,
    write,
};

use crate::{ImageLimits, probe, process_image, process_logo, process_photo};

/// The worker's exit codes, other than 0 for an answer written (a refusal included).
pub mod exit {
    /// The command line can't be read.
    pub const USAGE: u8 = 2;
    /// A limit couldn't be set.
    pub const LIMITS: u8 = 3;
    /// Stdin ended before `--input-bytes`, or couldn't be read.
    pub const INPUT: u8 = 4;
    /// The answer couldn't be written.
    pub const OUTPUT: u8 = 5;
}

/// The worker binary's `main`.
pub fn main() -> ExitCode {
    let args: Vec<OsString> = std::env::args_os().skip(1).collect();
    let job = match Job::parse(&args) {
        Ok(job) => job,
        Err(error) => return fail(exit::USAGE, &error),
    };
    if let Err(error) = limits::apply(&job.limits) {
        return fail(exit::LIMITS, &format!("can't set limits: {error}"));
    }
    if let Some(inherited) = limits::inherited_descriptors() {
        return fail(exit::LIMITS, &inherited);
    }
    // The deadline counts from here: waiting for a turn took nothing from it.
    let started = Instant::now();
    let input = match read_input(io::stdin().lock(), job.input_bytes) {
        Ok(input) => input,
        Err(error) => return fail(exit::INPUT, &format!("can't read the input: {error}")),
    };
    let response = run(&job, &input, started);
    drop(input);
    let mut out = BufWriter::new(io::stdout().lock());
    if let Err(error) = write(&response, &mut out).and_then(|()| out.flush()) {
        return fail(exit::OUTPUT, &format!("can't write the answer: {error}"));
    }
    ExitCode::SUCCESS
}

fn fail(code: u8, message: &str) -> ExitCode {
    // Nothing to be done if stderr is gone too.
    let _ = writeln!(io::stderr(), "beacon-media-worker: {message}");
    ExitCode::from(code)
}

/// Reads exactly `len` bytes, and no more.
fn read_input(input: impl Read, len: u64) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    let capacity = usize::try_from(len).map_err(|_| io::ErrorKind::OutOfMemory)?;
    bytes
        .try_reserve_exact(capacity)
        .map_err(|_| io::ErrorKind::OutOfMemory)?;
    input.take(len).read_to_end(&mut bytes)?;
    if bytes.len() != capacity {
        return Err(io::Error::new(
            io::ErrorKind::UnexpectedEof,
            format!("{} bytes of {len}", bytes.len()),
        ));
    }
    Ok(bytes)
}

/// Does `job` on `input`, once the worker's limits are set, `started` being when they were.
pub fn run(job: &Job, input: &[u8], started: Instant) -> Response {
    let answer = match job.operation {
        Operation::Probe { format } => probe(input, format).map(Response::Probed),
        Operation::Image { format, deadline } => {
            let limits = ImageLimits {
                deadline: Some(started + deadline),
                ..ImageLimits::default()
            };
            process_image(input, format, &limits).map(Response::Processed)
        }
        Operation::Logo { format, deadline } => {
            let limits = ImageLimits {
                deadline: Some(started + deadline),
                ..ImageLimits::default()
            };
            process_logo(input, format, &limits).map(Response::Processed)
        }
        Operation::Photo { format, deadline } => {
            let limits = ImageLimits {
                deadline: Some(started + deadline),
                ..ImageLimits::default()
            };
            process_photo(input, format, &limits).map(Response::Processed)
        }
        Operation::Check => Ok(Response::Checked(limits::report(&job.limits))),
    };
    answer.unwrap_or_else(Response::Refused)
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;
    use crate::{ImageFormat, MediaError, VariantName};

    const LIMITS: Limits = Limits {
        address_space: 256 << 20,
        cpu_seconds: 20,
    };

    /// A 96 × 64 PNG, opaque, of a gradient.
    fn png() -> Vec<u8> {
        let (width, height) = (96u32, 64u32);
        let pixels: Vec<u8> = (0..width * height)
            .flat_map(|i| {
                let (x, y) = (i % width, i / width);
                [(x * 2) as u8, (y * 3) as u8, 128]
            })
            .collect();
        let mut out = Vec::new();
        let mut encoder = png::Encoder::new(&mut out, width, height);
        encoder.set_color(png::ColorType::Rgb);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(&pixels).unwrap();
        writer.finish().unwrap();
        out
    }

    fn job(operation: Operation, input: &[u8]) -> Job {
        Job {
            operation,
            input_bytes: input.len() as u64,
            limits: LIMITS,
        }
    }

    #[test]
    fn a_probe_answers_what_probe_gives() {
        let png = png();
        let probe_job = job(
            Operation::Probe {
                format: ImageFormat::Png,
            },
            &png,
        );
        assert_eq!(
            run(&probe_job, &png, Instant::now()),
            Response::Probed(probe(&png, ImageFormat::Png).unwrap())
        );
    }

    #[test]
    fn an_image_answers_what_process_image_gives() {
        let png = png();
        let image = Operation::Image {
            format: ImageFormat::Png,
            deadline: Duration::from_secs(60),
        };
        let Response::Processed(processed) = run(&job(image, &png), &png, Instant::now()) else {
            panic!("the image is processed");
        };
        let in_process = process_image(&png, ImageFormat::Png, &ImageLimits::default()).unwrap();
        assert_eq!(processed, in_process);
        assert_eq!(
            processed.variant(VariantName::Thumb).width,
            96,
            "nothing is scaled up"
        );
        // And what the worker writes, the server reads back whole.
        let mut out = Vec::new();
        write(&Response::Processed(processed.clone()), &mut out).unwrap();
        assert_eq!(
            decode(out.clone(), Expected::Processed(&IMAGE_VARIANTS)),
            Ok(Response::Processed(processed))
        );
    }

    #[test]
    fn a_logo_answers_what_process_logo_gives_and_the_server_reads_it_back() {
        let png = png();
        let logo = Operation::Logo {
            format: ImageFormat::Png,
            deadline: Duration::from_secs(60),
        };
        let Response::Processed(processed) = run(&job(logo, &png), &png, Instant::now()) else {
            panic!("the logo is processed");
        };
        let in_process = process_logo(&png, ImageFormat::Png, &ImageLimits::default()).unwrap();
        assert_eq!(processed, in_process);
        let mut out = Vec::new();
        write(&Response::Processed(processed.clone()), &mut out).unwrap();
        assert!(out.len() as u64 <= answer_limit(192, 192, 1, png.len() as u64, &LOGO_VARIANTS));
        assert_eq!(
            decode(out.clone(), Expected::Processed(&LOGO_VARIANTS)),
            Ok(Response::Processed(processed))
        );
        // An image's variants aren't a logo's.
        assert!(decode(out, Expected::Processed(&IMAGE_VARIANTS)).is_err());
        let gif_logo = Operation::Logo {
            format: ImageFormat::Gif,
            deadline: Duration::from_secs(60),
        };
        assert!(matches!(
            run(&job(gif_logo, b"GIF89a"), b"GIF89a", Instant::now()),
            Response::Refused(MediaError::Unreadable { .. })
        ));
    }

    /// A `width` × `height` PNG, opaque, of a gradient.
    fn gradient_png(width: u32, height: u32) -> Vec<u8> {
        let pixels: Vec<u8> = (0..width * height)
            .flat_map(|i| {
                let (x, y) = (i % width, i / width);
                [(x % 256) as u8, (y % 256) as u8, 128]
            })
            .collect();
        let mut out = Vec::new();
        let mut encoder = png::Encoder::new(&mut out, width, height);
        encoder.set_color(png::ColorType::Rgb);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(&pixels).unwrap();
        writer.finish().unwrap();
        out
    }

    #[test]
    fn a_photo_answers_what_process_photo_gives_and_the_server_reads_it_back() {
        let png = gradient_png(300, 200);
        let photo = Operation::Photo {
            format: ImageFormat::Png,
            deadline: Duration::from_secs(60),
        };
        let Response::Processed(processed) = run(&job(photo, &png), &png, Instant::now()) else {
            panic!("the photo is processed");
        };
        let in_process = process_photo(&png, ImageFormat::Png, &ImageLimits::default()).unwrap();
        assert_eq!(processed, in_process);
        let mut out = Vec::new();
        write(&Response::Processed(processed.clone()), &mut out).unwrap();
        assert!(out.len() as u64 <= answer_limit(300, 200, 1, png.len() as u64, &PHOTO_VARIANTS));
        assert_eq!(
            decode(out.clone(), Expected::Processed(&PHOTO_VARIANTS)),
            Ok(Response::Processed(processed))
        );
        // A photo's variants are neither an image's nor a logo's.
        assert!(decode(out.clone(), Expected::Processed(&IMAGE_VARIANTS)).is_err());
        assert!(decode(out, Expected::Processed(&LOGO_VARIANTS)).is_err());

        let small = gradient_png(100, 400);
        assert_eq!(
            run(&job(photo, &small), &small, Instant::now()),
            Response::Refused(MediaError::TooSmall {
                width: 100,
                height: 400,
                min_side: 128
            })
        );
    }

    #[test]
    fn a_photo_of_noise_stays_within_its_limit() {
        for (width, height) in [(1600, 1200), (600, 600)] {
            let png = noise_png(width, height, 3);
            let photo = process_photo(&png, ImageFormat::Png, &ImageLimits::default()).unwrap();
            let mut answer = Vec::new();
            write(&Response::Processed(photo), &mut answer).unwrap();
            let limit = answer_limit(width, height, 1, png.len() as u64, &PHOTO_VARIANTS);
            assert!((answer.len() as u64) <= limit, "{} > {limit}", answer.len());
        }
    }

    #[test]
    fn a_logo_of_noise_stays_within_its_limit() {
        for channels in [3, 4] {
            let png = noise_png(400, 100, channels);
            let logo = process_logo(&png, ImageFormat::Png, &ImageLimits::default()).unwrap();
            let mut answer = Vec::new();
            write(&Response::Processed(logo), &mut answer).unwrap();
            let limit = answer_limit(192, 192, 1, png.len() as u64, &LOGO_VARIANTS);
            assert!((answer.len() as u64) <= limit, "{} > {limit}", answer.len());
        }
    }

    /// A PNG of `channels` channels of noise, which no encoder compresses: the largest answers.
    fn noise_png(width: u32, height: u32, channels: usize) -> Vec<u8> {
        let mut state = 0x9E37_79B9_7F4A_7C15_u64;
        let pixels: Vec<u8> = (0..width as usize * height as usize * channels)
            .map(|_| {
                state ^= state << 13;
                state ^= state >> 7;
                state ^= state << 17;
                (state >> 24) as u8
            })
            .collect();
        let mut out = Vec::new();
        let mut encoder = png::Encoder::new(&mut out, width, height);
        encoder.set_color(if channels == 4 {
            png::ColorType::Rgba
        } else {
            png::ColorType::Rgb
        });
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(&pixels).unwrap();
        writer.finish().unwrap();
        out
    }

    #[test]
    fn answers_stay_within_their_limit_even_for_noise() {
        for channels in [3, 4] {
            let (width, height) = (480, 360);
            let png = noise_png(width, height, channels);
            let image = process_image(&png, ImageFormat::Png, &ImageLimits::default()).unwrap();
            let mut answer = Vec::new();
            write(&Response::Processed(image), &mut answer).unwrap();
            let limit = answer_limit(width, height, 1, png.len() as u64, &IMAGE_VARIANTS);
            assert!(
                (answer.len() as u64) <= limit,
                "{channels} channels: {} > {limit}",
                answer.len()
            );
        }
    }

    #[test]
    fn refusals_are_answers() {
        let garbage = b"\x89PNG\r\n\x1a\nnot really";
        let probe_job = job(
            Operation::Probe {
                format: ImageFormat::Png,
            },
            garbage,
        );
        assert!(matches!(
            run(&probe_job, garbage, Instant::now()),
            Response::Refused(MediaError::Unreadable { .. })
        ));
        let png = png();
        let image = Operation::Image {
            format: ImageFormat::Png,
            deadline: Duration::ZERO,
        };
        assert_eq!(
            run(&job(image, &png), &png, Instant::now()),
            Response::Refused(MediaError::TooSlow),
            "the deadline counts from when the limits were set"
        );
    }

    #[test]
    fn exactly_the_input_asked_for_is_read() {
        let bytes = b"0123456789";
        assert_eq!(read_input(&bytes[..], 4).unwrap(), b"0123");
        assert_eq!(read_input(&bytes[..], 10).unwrap(), bytes);
        assert_eq!(read_input(&bytes[..], 0).unwrap(), b"");
        let short = read_input(&bytes[..], 11).unwrap_err();
        assert_eq!(short.kind(), io::ErrorKind::UnexpectedEof);
        assert_eq!(short.to_string(), "10 bytes of 11");
        assert_eq!(
            read_input(&bytes[..], u64::MAX).unwrap_err().kind(),
            io::ErrorKind::OutOfMemory,
            "an impossible length is refused, not allocated"
        );
    }

    #[test]
    fn a_check_reports_without_input() {
        let Response::Checked(report) = run(&job(Operation::Check, b""), b"", Instant::now())
        else {
            panic!("a check answers a report");
        };
        // In this test process nothing is limited; the server's tests check a real worker.
        assert!(report.open_files > 0);
        assert!(report.descriptors >= 3, "{report:?}");
        assert!(!report.working_directory.is_empty());
    }
}
