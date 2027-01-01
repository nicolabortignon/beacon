//! Measures `process_image` on generated phone-like photos: time and peak heap memory.
//!
//! ```sh
//! cargo run --release -p beacon-media --example perf              # 12 and 48 megapixels
//! cargo run --release -p beacon-media --example perf -- 12        # one size
//! cargo run --release -p beacon-media --example perf -- 48p       # progressive
//! cargo run --release -p beacon-media --example perf -- png       # a 12 MP PNG with alpha
//! ```
//!
//! Each photo is a JPEG at quality 92 with 4:2:0 chroma, an EXIF orientation of 6 and an ICC
//! profile, as phones write them. `png` is a 12-megapixel RGBA PNG that fades to transparent, as
//! design tools export them. Each image is processed in a fresh child process, so the peak
//! counts only the upload's bytes and the pipeline.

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
    if let [command, path, runs] = args.as_slice()
        && command == "measure"
    {
        measure(Path::new(path), runs.parse().expect("a number of runs"));
        return;
    }
    let cases: Vec<String> = if args.is_empty() {
        vec!["12".to_owned(), "48".to_owned()]
    } else {
        args
    };
    for case in cases {
        let (path, runs) = if case == "png" {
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
            .args(["measure", &path.display().to_string(), &runs.to_string()])
            .status()
            .expect("the measurement runs");
        assert!(status.success());
    }
}

/// Processes the photo at `path` `runs` times and prints the timings and the heap peak.
fn measure(path: &Path, runs: usize) {
    let bytes = std::fs::read(path).expect("the image is read");
    let Sniffed::Image(format) = sniff(&bytes[..bytes.len().min(4096)], "") else {
        panic!("not an image");
    };
    let dimensions = probe(&bytes, format).expect("a header");
    let mut times: Vec<Duration> = Vec::new();
    let mut sizes = Vec::new();
    for _ in 0..runs {
        let start = Instant::now();
        let image = process_image(&bytes, format, &ImageLimits::default()).expect("processed");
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
    println!("  variants: {}", sizes.join(", "));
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
