//! Measures `process_image` on generated phone-like photos: time and peak heap memory.
//!
//! ```sh
//! cargo run --release -p beacon-media --example perf              # 12 and 48 megapixels
//! cargo run --release -p beacon-media --example perf -- 12        # one size
//! cargo run --release -p beacon-media --example perf -- 48p       # progressive
//! cargo run --release -p beacon-media --example perf -- png       # a 12 MP PNG with alpha
//! cargo run --release -p beacon-media --example perf -- gif       # the largest animation allowed
//! cargo run --release -p beacon-media --example perf -- gif500    # the largest under the old limit
//! cargo run --release -p beacon-media --example perf -- gif-deadline  # `gif`, stopped after 1 s
//! cargo run --release -p beacon-media --example perf -- gifnoise  # 250 frames of noise
//! cargo run --release -p beacon-media --example perf -- 64 64p png64 webp64 webp64lossy \
//!     webp64alpha webp64alphall gif64                            # each format at 64 MP
//! cargo build --release -p beacon-server --bin beacon-media-worker
//! cargo run --release -p beacon-media --example perf -- worker target/release/beacon-media-worker
//! ```
//!
//! `worker` measures what running each job in the media worker costs (Gienah): spawning it for a
//! check, reading a 12 MP photo's header and cleaning the photo, each through the worker as the
//! server runs it (an empty environment, `/`, the file as stdin) and in this process.
//!
//! Each photo is a JPEG at quality 92 with 4:2:0 chroma, an EXIF orientation of 6 and an ICC
//! profile, as phones write them. `png` is a 12-megapixel RGBA PNG that fades to transparent, as
//! design tools export them. `gif` is a screen-recording-like animation of 250 frames of
//! 1000 × 1000, the 250 megapixels across frames the limits allow; `gif500` has 500 frames, as the
//! earlier limit of 500 megapixels allowed. `gifnoise` has 250 frames of noise in 256 colours,
//! the slowest kind of GIF to rebuild (about 300 MB, allowed if the upload limit is raised). Each image is processed in a fresh child process, so
//! the peak counts only the upload's bytes and the pipeline.

use std::alloc::System;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

use beacon_media::{ImageLimits, Sniffed, probe, process_image, sniff};
use cap::Cap;

#[global_allocator]
static ALLOCATOR: Cap<System> = Cap::new(System, usize::MAX);

const MIB: f64 = 1024.0 * 1024.0;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if let [command, worker] = args.as_slice()
        && command == "worker"
    {
        // Made absolute: it runs in `/`, as the server runs it.
        worker_overhead(&std::path::absolute(worker).expect("the worker's path"));
        return;
    }
    if let [command, path, runs, limits] = args.as_slice()
        && command == "measure"
    {
        measure(
            Path::new(path),
            runs.parse().expect("a number of runs"),
            limits,
        );
        return;
    }
    let cases: Vec<String> = if args.is_empty() {
        vec!["12".to_owned(), "48".to_owned()]
    } else {
        args
    };
    for case in cases {
        let mut limits = "default";
        let (path, runs) = if let Some(frames) = match case.as_str() {
            "gif" | "gif-deadline" | "gifnoise" => Some(250),
            "gif500" => Some(500),
            _ => None,
        } {
            let noise = case == "gifnoise";
            limits = match case.as_str() {
                "gif500" => "500mp",
                "gif-deadline" => "deadline-1s",
                _ => "default",
            };
            let kind = if noise { "-noise" } else { "" };
            let path =
                std::env::temp_dir().join(format!("beacon-perf-{frames}x1000x1000{kind}.gif"));
            if !path.exists() {
                eprintln!("generating {frames} frames of 1000 × 1000…");
                let gif = screen_recording(frames, noise);
                std::fs::write(&path, gif).expect("the GIF is written");
            }
            (path, 1)
        } else if let Some((name, generate)) = at_64_megapixels(case.trim_end_matches("-deadline"))
        {
            if case.ends_with("-deadline") {
                limits = "deadline-1s";
            }
            let path = std::env::temp_dir().join(name);
            if !path.exists() {
                eprintln!("generating {name}…");
                std::fs::write(&path, generate()).expect("the image is written");
            }
            (path, 2)
        } else if case == "png" {
            let path = std::env::temp_dir().join("beacon-perf-4000x3000-alpha.png");
            if !path.exists() {
                eprintln!("generating a 4000 × 3000 PNG with alpha…");
                std::fs::write(&path, transparent_png(4000, 3000)).expect("the PNG is written");
            }
            (path, 3)
        } else {
            let progressive = case.ends_with('p');
            let megapixels: u32 = case
                .trim_end_matches('p')
                .parse()
                .expect("megapixels, with p for progressive, or png");
            // 4:3, like a phone's main camera: 4000 × 3000 and 8000 × 6000.
            let width = ((megapixels as f64 * 1e6 * 4.0 / 3.0).sqrt() as u32) & !7;
            let height = width * 3 / 4;
            let kind = if progressive { "-progressive" } else { "" };
            let path = std::env::temp_dir().join(format!("beacon-perf-{width}x{height}{kind}.jpg"));
            if !path.exists() {
                eprintln!("generating {width} × {height}…");
                let jpeg = photo(width, height, progressive);
                std::fs::write(&path, jpeg).expect("the photo is written");
            }
            (path, if megapixels > 24 { 3 } else { 5 })
        };
        let status = Command::new(std::env::current_exe().expect("this program's path"))
            .args([
                "measure",
                &path.display().to_string(),
                &runs.to_string(),
                limits,
            ])
            .status()
            .expect("the measurement runs");
        assert!(status.success());
    }
}

/// The median of `runs` runs of `run`, in milliseconds.
fn median_ms(runs: usize, mut run: impl FnMut()) -> f64 {
    let mut times: Vec<Duration> = (0..runs)
        .map(|_| {
            let start = Instant::now();
            run();
            start.elapsed()
        })
        .collect();
    times.sort();
    times[runs / 2].as_secs_f64() * 1000.0
}

/// Runs `worker` as the server does: the job's arguments, an empty environment, `/`, and the
/// first `job.input_bytes` of the file at `input` (or nothing) as stdin. Returns its answer.
fn run_worker(worker: &Path, job: &beacon_media::worker::Job, input: Option<&Path>) -> Vec<u8> {
    let stdin = match input {
        Some(path) => std::process::Stdio::from(std::fs::File::open(path).expect("the input")),
        None => std::process::Stdio::null(),
    };
    let output = Command::new(worker)
        .args(job.to_args())
        .env_clear()
        .current_dir("/")
        .stdin(stdin)
        .output()
        .expect("the worker runs");
    assert!(output.status.success(), "{output:?}");
    output.stdout
}

/// What the media worker costs on this machine: a bare spawn (`/usr/bin/true`), a check, and a
/// 12 MP photo's header and cleaning, through the worker and in this process.
fn worker_overhead(worker: &Path) {
    use beacon_media::worker::{Job, Limits, Operation};

    let (width, height) = (4000, 3000);
    let path = std::env::temp_dir().join(format!("beacon-perf-{width}x{height}.jpg"));
    if !path.exists() {
        eprintln!("generating {width} × {height}…");
        std::fs::write(&path, photo(width, height, false)).expect("the photo is written");
    }
    let bytes = std::fs::read(&path).expect("the photo is read");
    let format = beacon_media::ImageFormat::Jpeg;
    let limits = Limits {
        address_space: 1 << 30,
        cpu_seconds: 21,
    };
    let true_ms = median_ms(200, || {
        let status = Command::new("/usr/bin/true").env_clear().status().unwrap();
        assert!(status.success());
    });
    let check = Job {
        operation: Operation::Check,
        input_bytes: 0,
        limits,
    };
    let check_ms = median_ms(200, || drop(run_worker(worker, &check, None)));
    let head = bytes.len().min(1 << 20);
    let probe_job = Job {
        operation: Operation::Probe { format },
        input_bytes: head as u64,
        limits,
    };
    let probe_worker_ms = median_ms(100, || drop(run_worker(worker, &probe_job, Some(&path))));
    let probe_ms = median_ms(100, || {
        std::hint::black_box(probe(&bytes[..head], format).unwrap());
    });
    let image_job = Job {
        operation: Operation::Image {
            format,
            deadline: Duration::from_secs(15),
        },
        input_bytes: bytes.len() as u64,
        limits,
    };
    let image_worker_ms = median_ms(7, || drop(run_worker(worker, &image_job, Some(&path))));
    let image_ms = median_ms(7, || {
        std::hint::black_box(process_image(&bytes, format, &ImageLimits::default()).unwrap());
    });
    println!(
        "{width}×{height} JPEG, {:.1} MiB; medians on this machine:",
        bytes.len() as f64 / MIB
    );
    println!("  spawn and exit /usr/bin/true:   {true_ms:.2} ms");
    println!("  spawn the worker for a check:    {check_ms:.2} ms");
    println!(
        "  header, in the worker:           {probe_worker_ms:.2} ms (in process {probe_ms:.2} ms)"
    );
    println!(
        "  clean the photo, in the worker:  {image_worker_ms:.0} ms (in process {image_ms:.0} ms)"
    );
}

/// Processes the image at `path` `runs` times under `limits` (`default`, `500mp` for the earlier
/// animation limit, or `deadline-1s`) and prints the timings and the heap peak.
fn measure(path: &Path, runs: usize, limits: &str) {
    let bytes = std::fs::read(path).expect("the image is read");
    let Sniffed::Image(format) = sniff(&bytes[..bytes.len().min(4096)], "") else {
        panic!("not an image");
    };
    let dimensions = probe(&bytes, format).expect("a header");
    let mut times: Vec<Duration> = Vec::new();
    let mut sizes = Vec::new();
    for _ in 0..runs {
        let start = Instant::now();
        let limits = match limits {
            "500mp" => ImageLimits {
                max_animation_pixels: 500_000_000,
                ..ImageLimits::default()
            },
            "deadline-1s" => ImageLimits {
                deadline: Some(start + Duration::from_secs(1)),
                ..ImageLimits::default()
            },
            _ => ImageLimits::default(),
        };
        let image = match process_image(&bytes, format, &limits) {
            Ok(image) => image,
            Err(error) => {
                println!(
                    "{}: {error:?} after {:.0} ms, peak heap {:.0} MiB",
                    path.display(),
                    start.elapsed().as_secs_f64() * 1000.0,
                    ALLOCATOR.max_allocated() as f64 / MIB
                );
                return;
            }
        };
        times.push(start.elapsed());
        sizes = image
            .variants
            .iter()
            .map(|v| {
                format!(
                    "{} {}×{} {:.2} MiB",
                    v.name.as_str(),
                    v.width,
                    v.height,
                    v.bytes.len() as f64 / MIB
                )
            })
            .collect();
    }
    times.sort();
    let name = PathBuf::from(path);
    println!(
        "{}: {}×{} ({:.1} MP), upload {:.1} MiB",
        name.file_name().unwrap().to_string_lossy(),
        dimensions.width,
        dimensions.height,
        dimensions.pixels() as f64 / 1e6,
        bytes.len() as f64 / MIB
    );
    println!(
        "  time: best {:.0} ms, median {:.0} ms over {runs} runs",
        times[0].as_secs_f64() * 1000.0,
        times[runs / 2].as_secs_f64() * 1000.0
    );
    println!(
        "  peak heap: {:.0} MiB with the upload's bytes, {:.0} MiB for the pipeline; estimate {:.0} MiB",
        ALLOCATOR.max_allocated() as f64 / MIB,
        (ALLOCATOR.max_allocated() - bytes.len()) as f64 / MIB,
        dimensions.memory_estimate as f64 / MIB
    );
    println!(
        "  pipeline peak / estimate: {:.2}",
        (ALLOCATOR.max_allocated() - bytes.len()) as f64 / dimensions.memory_estimate as f64
    );
    println!("  variants: {}", sizes.join(", "));
}

/// Makes a test image.
type Generator = fn() -> Vec<u8>;

/// The file name and a generator for each 8000 × 8000 case: a PNG fading to transparent, a
/// lossless WebP of the same, a flat lossy WebP, the same with an alpha plane uncompressed or
/// compressed losslessly, noise as a lossy WebP at quality 95, a lossy WebP as dense as noise at
/// the highest quality, and a GIF of one frame with transparent pixels. With `-deadline` after
/// its name, a case is processed with a deadline of one second.
fn at_64_megapixels(case: &str) -> Option<(&'static str, Generator)> {
    let generate: (&'static str, Generator) = match case {
        "png64" => ("beacon-perf-8000x8000-alpha.png", || {
            transparent_png(8000, 8000)
        }),
        "webp64" => ("beacon-perf-8000x8000-lossless.webp", || {
            let pixels = fading(8000, 8000);
            let mut out = Vec::new();
            image_webp::WebPEncoder::new(&mut out)
                .encode(&pixels, 8000, 8000, image_webp::ColorType::Rgba8)
                .expect("a lossless WebP");
            out
        }),
        "webp64lossy" => ("beacon-perf-8000x8000-lossy.webp", || {
            riff(&[vp8_flat(8000, 8000)])
        }),
        "webp64noise" => ("beacon-perf-8000x8000-noise-q95.webp", || {
            let mut state = 0x9E37_79B9_7F4A_7C15_u64;
            let noise: Vec<u8> = (0..8000 * 8000 * 3).map(|_| next(&mut state)).collect();
            let mut out = Vec::new();
            let mut encoder = image_webp::WebPEncoder::new(&mut out);
            let mut params = image_webp::EncoderParams::default();
            params.use_lossy = true;
            params.lossy_quality = 95;
            encoder.set_params(params);
            encoder
                .encode(&noise, 8000, 8000, image_webp::ColorType::Rgb8)
                .expect("a lossy WebP");
            out
        }),
        "webp64dense" => ("beacon-perf-8000x8000-dense.webp", || {
            // 2.85 bytes a pixel, as noise at the highest quality: a flat first partition, then
            // random bytes, which the decoder reads as coefficients.
            let mut frame = vp8_flat(8000, 8000);
            let mut state = 0x2545_F491_4F6C_DD1D_u64;
            let extra = 8000 * 8000 * 285 / 100 - (frame.len() - 8);
            frame.extend((0..extra).map(|_| next(&mut state)));
            let len = (frame.len() - 8) as u32;
            frame[4..8].copy_from_slice(&len.to_le_bytes());
            if len % 2 == 1 {
                frame.push(0);
            }
            riff(&[frame])
        }),
        "webp64alpha" => ("beacon-perf-8000x8000-lossy-alpha.webp", || {
            let mut alpha = vec![0_u8];
            alpha.extend((0..8000 * 8000_u32).map(|i| (i % 8000 / 32) as u8));
            let mut extended = vec![0x10, 0, 0, 0];
            extended.extend_from_slice(&7999_u32.to_le_bytes()[..3]);
            extended.extend_from_slice(&7999_u32.to_le_bytes()[..3]);
            riff(&[
                riff_chunk(b"VP8X", &extended),
                riff_chunk(b"ALPH", &alpha),
                vp8_flat(8000, 8000),
            ])
        }),
        "webp64alphall" => ("beacon-perf-8000x8000-lossy-alpha-lossless.webp", || {
            // The alpha plane as a lossless bitstream without its header, in the green channel.
            let alpha: Vec<u8> = (0..8000 * 8000_u32)
                .map(|i| (i % 8000 / 32) as u8)
                .collect();
            let mut lossless = Vec::new();
            image_webp::WebPEncoder::new(&mut lossless)
                .encode(&alpha, 8000, 8000, image_webp::ColorType::L8)
                .expect("a lossless WebP");
            let stream = &lossless[12 + 8 + 5..];
            let mut extended = vec![0x10, 0, 0, 0];
            extended.extend_from_slice(&7999_u32.to_le_bytes()[..3]);
            extended.extend_from_slice(&7999_u32.to_le_bytes()[..3]);
            riff(&[
                riff_chunk(b"VP8X", &extended),
                riff_chunk(b"ALPH", &[&[0x01][..], stream].concat()),
                vp8_flat(8000, 8000),
            ])
        }),
        "gif64" => ("beacon-perf-8000x8000-transparent.gif", || {
            let mut out = Vec::new();
            let palette = [255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255];
            let mut encoder =
                gif::Encoder::new(&mut out, 8000, 8000, &palette).expect("an encoder");
            let indices: Vec<u8> = (0..8000 * 8000_u32)
                .map(|i| (i % 8000 / 500 % 4) as u8)
                .collect();
            let frame = gif::Frame {
                width: 8000,
                height: 8000,
                transparent: Some(3),
                buffer: indices.into(),
                ..gif::Frame::default()
            };
            encoder.write_frame(&frame).expect("a frame");
            drop(encoder);
            out
        }),
        _ => return None,
    };
    Some(generate)
}

/// RGBA pixels fading from opaque at the left to transparent at the right.
fn fading(width: u32, height: u32) -> Vec<u8> {
    let mut pixels = Vec::with_capacity(width as usize * height as usize * 4);
    for y in 0..height {
        for x in 0..width {
            pixels.extend_from_slice(&[
                (x * 255 / width) as u8,
                (y * 255 / height) as u8,
                128,
                255 - (x * 255 / width) as u8,
            ]);
        }
    }
    pixels
}

/// A byte of xorshift noise.
fn next(state: &mut u64) -> u8 {
    *state ^= *state << 13;
    *state ^= *state >> 7;
    *state ^= *state << 17;
    (*state >> 24) as u8
}

fn riff_chunk(name: &[u8; 4], data: &[u8]) -> Vec<u8> {
    let mut out = name.to_vec();
    out.extend_from_slice(&(data.len() as u32).to_le_bytes());
    out.extend_from_slice(data);
    if data.len() % 2 == 1 {
        out.push(0);
    }
    out
}

fn riff(chunks: &[Vec<u8>]) -> Vec<u8> {
    let body = chunks.concat();
    let mut out = b"RIFF".to_vec();
    out.extend_from_slice(&(4 + body.len() as u32).to_le_bytes());
    out.extend_from_slice(b"WEBP");
    out.extend_from_slice(&body);
    out
}

/// A VP8 chunk holding a flat key frame: zeroed partitions, large enough for every macroblock.
fn vp8_flat(width: u16, height: u16) -> Vec<u8> {
    let partition = 16 + usize::from(width) * usize::from(height) / 256;
    let tag = (1_u32 << 4) | ((partition as u32) << 5);
    let mut data = tag.to_le_bytes()[..3].to_vec();
    data.extend_from_slice(&[0x9D, 0x01, 0x2A]);
    data.extend_from_slice(&width.to_le_bytes());
    data.extend_from_slice(&height.to_le_bytes());
    data.resize(data.len() + 2 * partition, 0);
    riff_chunk(b"VP8 ", &data)
}

/// An animation like a screen recording, at 1000 × 1000: bands of colour that scroll, a block
/// with a fine checked pattern that moves, and a patch of noise, in 16 colours. With `noise`,
/// every pixel is noise in 256 colours instead.
fn screen_recording(frames: u32, noise_only: bool) -> Vec<u8> {
    let colours: u32 = if noise_only { 256 } else { 16 };
    let palette: Vec<u8> = (0..colours)
        .flat_map(|i| {
            let i = (i * 256 / colours) as u8;
            [i, 255 - i, i.wrapping_mul(37)]
        })
        .collect();
    let mut out = Vec::new();
    let mut encoder = gif::Encoder::new(&mut out, 1000, 1000, &palette).expect("an encoder");
    encoder
        .set_repeat(gif::Repeat::Infinite)
        .expect("a looping extension");
    let mut noise = 0x2545_F491_u32;
    let mut indices = vec![0_u8; 1000 * 1000];
    for frame in 0..frames {
        let (block_x, block_y) = ((frame * 7) % 800, (frame * 3) % 800);
        for y in 0..1000 {
            for x in 0..1000 {
                let mut index = ((y + frame * 2) / 8 % 8) as u8;
                if (block_x..block_x + 200).contains(&x) && (block_y..block_y + 200).contains(&y) {
                    index = 8 + ((x / 4 + y / 4) % 2) as u8;
                }
                if noise_only || (x >= 850 && y >= 850) {
                    noise ^= noise << 13;
                    noise ^= noise >> 17;
                    noise ^= noise << 5;
                    index = (noise % colours) as u8;
                }
                indices[(y * 1000 + x) as usize] = index;
            }
        }
        let frame = gif::Frame {
            width: 1000,
            height: 1000,
            delay: 4,
            buffer: std::borrow::Cow::Borrowed(&indices),
            ..gif::Frame::default()
        };
        encoder.write_frame(&frame).expect("a frame");
    }
    drop(encoder);
    out
}

/// A photo-like JPEG: smooth light, coloured regions and fine texture, with the metadata a phone
/// writes.
fn photo(width: u32, height: u32, progressive: bool) -> Vec<u8> {
    let mut pixels = Vec::with_capacity(width as usize * height as usize * 3);
    let mut noise = 0x9E37_79B9_u32;
    for y in 0..height {
        let fy = y as f32 / height as f32;
        for x in 0..width {
            let fx = x as f32 / width as f32;
            noise ^= noise << 13;
            noise ^= noise >> 17;
            noise ^= noise << 5;
            let grain = (noise % 17) as f32 - 8.0;
            let light = 0.55 + 0.45 * (1.0 - ((fx - 0.4).powi(2) + (fy - 0.3).powi(2)).sqrt());
            let texture = ((x as f32 * 0.07).sin() * (y as f32 * 0.05).cos()) * 18.0;
            let sky = fy < 0.45;
            let (r, g, b) = if sky {
                (90.0 + 80.0 * fx, 140.0 + 40.0 * fy, 215.0)
            } else {
                (70.0 + 90.0 * fy, 120.0 + 50.0 * fx, 60.0 + 30.0 * fx * fy)
            };
            for channel in [r, g, b] {
                pixels.push((channel * light + texture + grain).clamp(0.0, 255.0) as u8);
            }
        }
    }
    let mut out = Vec::new();
    let mut encoder = jpeg_encoder::Encoder::new(&mut out, 92);
    encoder.set_sampling_factor(jpeg_encoder::SamplingFactor::F_2_2);
    encoder.set_progressive(progressive);
    encoder.add_exif_metadata(&exif_orientation(6)).unwrap();
    encoder.add_icc_profile(&icc_profile()).unwrap();
    encoder
        .encode(
            &pixels,
            width as u16,
            height as u16,
            jpeg_encoder::ColorType::Rgb,
        )
        .unwrap();
    out
}

/// An RGBA PNG: soft shapes that fade to transparent towards the right.
fn transparent_png(width: u32, height: u32) -> Vec<u8> {
    let mut pixels = Vec::with_capacity(width as usize * height as usize * 4);
    for y in 0..height {
        for x in 0..width {
            let (fx, fy) = (x as f32 / width as f32, y as f32 / height as f32);
            let ring = ((fx - 0.5).powi(2) + (fy - 0.5).powi(2)).sqrt();
            let alpha = ((1.0 - fx) * 255.0) as u8;
            pixels.extend_from_slice(&[
                (200.0 * (1.0 - ring)) as u8,
                (120.0 + 100.0 * fy) as u8,
                (60.0 + 150.0 * ring) as u8,
                alpha,
            ]);
        }
    }
    let mut out = Vec::new();
    let mut encoder = png::Encoder::new(&mut out, width, height);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder.write_header().unwrap();
    writer.write_image_data(&pixels).unwrap();
    writer.finish().unwrap();
    out
}

/// A minimal EXIF block (little-endian TIFF) holding only an orientation.
fn exif_orientation(orientation: u16) -> Vec<u8> {
    let mut out = b"II*\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0".to_vec();
    out.extend_from_slice(&orientation.to_le_bytes());
    out.extend_from_slice(&[0, 0, 0, 0, 0, 0]);
    out
}

/// A display profile's header and an empty tag table: enough for the pipeline to keep it.
fn icc_profile() -> Vec<u8> {
    let mut out = vec![0; 132];
    out[0..4].copy_from_slice(&132_u32.to_be_bytes());
    out[12..16].copy_from_slice(b"mntr");
    out[16..20].copy_from_slice(b"RGB ");
    out[20..24].copy_from_slice(b"XYZ ");
    out[36..40].copy_from_slice(b"acsp");
    out
}
