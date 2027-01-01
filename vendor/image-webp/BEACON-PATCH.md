# image-webp, patched for Beacon

This is image-webp 0.2.5 as published on crates.io (checksum
`7c8d2831f3eb9706eeac62164959a288f12c047a3c53b353c6c00d5d60eb5c7f`, upstream commit
`a82237884975794e69cdeee16226ab0c7be20c6c`), under its MIT or Apache-2.0 licence (LICENSE-MIT,
LICENSE-APACHE). The workspace `Cargo.toml` swaps it in with `[patch.crates-io]`.

## What changed, and why

- **A cap on lossless prefix code groups** (`src/lossless/decoder/mod.rs`). A lossless stream
  whose prefix codes ask for more than 4,096 groups (`MAX_HUFFMAN_GROUPS`) is refused with
  `DecodingError::HuffmanError`, before any group is built. The same decoder reads the main image
  of a lossless WebP and losslessly compressed alpha (ALPH), so the cap covers both.

  The format lets a stream ask for up to 65,536 groups of five prefix codes each, and the decoder
  builds every one of them, tables of tens of kilobytes, before it decodes a pixel: a 3.6 MiB
  image of 4 × 4 pixels took 658 MiB. libwebp's encoder writes at most 2,600 groups
  (`MAX_HUFF_IMAGE_SIZE`), so real files stay well under the cap, and Beacon's memory estimate for
  a WebP with lossless or alpha data counts 4,096 groups with the largest tables the decoder
  builds.

- **Lossy data read once** (`src/lossy/mod.rs`, `src/decoder.rs`). A lossy frame's last
  partition, the rest of its chunk, is read straight into a buffer of its size. Upstream read it
  into a buffer that grew as it went, then copied it into another, holding the data up to three
  times over: a 16 × 16 image padded with 95 MiB took 223 MiB. `Vp8Decoder::decode_frame` now
  takes the frame's length, which `decoder.rs` gives as the bytes of the chunk the file holds
  (fewer than its header says when the file is cut short), and a partition the frame can't hold is
  refused before anything is allocated for it. Beacon's estimate counts the chunk once, and
  Beacon refuses one larger than 4 bytes a pixel and a megabyte.

- **Lossy decoding that can stop** (`src/lossy/mod.rs`, `src/decoder.rs`).
  `WebPDecoder::set_cancel` takes a function that decoding a lossy frame asks once a macroblock
  row, in the decoding pass and in the loop-filtering pass. When it says so, decoding stops with
  an I/O error of kind `TimedOut`. Beacon's deadline otherwise works by cutting the file short as
  a decoder reads it, but the lossy decoder reads all of a frame's data before it decodes a
  macroblock: 8000 × 8000 of noise at quality 95 gave up on a 1 s deadline only after 3.9 s
  (10 to 12 s on the NAS's N100), and now does at 1.0 s.

- **No dev-dependencies** (`Cargo.toml`). They include bindings to libwebp, which is C, and
  Beacon never builds this crate's own tests. The published `Cargo.lock`, which listed them, is
  gone too; `.cargo-ok`, a marker of Cargo's registry cache, was never part of the package.

## Updating

Copy the new release over this directory, keep this file, and apply each change again, or drop
the vendoring once upstream covers them.

## Watching upstream

Because the workspace takes this crate through a path patch, `Cargo.lock` no longer lists
image-webp as a registry package, so a lockfile advisory scanner (cargo-audit or cargo-deny, once
one is configured) won't report advisories for it. Until the vendoring is dropped:

- Check the RustSec advisory database and the image-webp repository's releases and security
  advisories for image-webp whenever Beacon's dependencies are reviewed, and before each release
  that changes media code.
- Re-vendor when upstream publishes a release that fixes a decoding bug, a panic or a resource
  bound, applying the changes above again (see Updating).
- Drop the vendoring once upstream caps the prefix code groups, reads lossy data once and lets
  lossy decoding stop early; then the crate goes back to the registry and the scanners see it.
