# image-webp, patched for Beacon

This is image-webp 0.2.5 as published on crates.io (checksum
`7c8d2831f3eb9706eeac62164959a288f12c047a3c53b353c6c00d5d60eb5c7f`, upstream commit
`a82237884975794e69cdeee16226ab0c7be20c6c`), under its MIT or Apache-2.0 licence (LICENSE-MIT,
LICENSE-APACHE). The workspace `Cargo.toml` swaps it in with `[patch.crates-io]`.

## What changed

- `src/lossless/decoder/mod.rs`: a lossless stream whose prefix codes ask for more than 4,096
  groups (`MAX_HUFFMAN_GROUPS`) is refused with `DecodingError::HuffmanError`, before any group is
  built. The same decoder reads the main image of a lossless WebP and losslessly compressed alpha
  (ALPH), so the cap covers both.
- `Cargo.toml`: the dev-dependencies are gone. They include bindings to libwebp, which is C, and
  Beacon never builds this crate's own tests. The published `Cargo.lock`, which listed them, is
  gone too; `.cargo-ok`, a marker of Cargo's registry cache, was never part of the package.

## Why

The format lets a stream ask for up to 65,536 groups of five prefix codes each, and the decoder
builds every one of them, tables of tens of kilobytes, before it decodes a pixel. A 3.6 MiB image
of 4 × 4 pixels took 658 MiB. libwebp's encoder writes at most 2,600 groups
(`MAX_HUFF_IMAGE_SIZE`), so real files stay well under the cap, and Beacon's memory estimate for a
WebP with lossless or alpha data counts 4,096 groups with the largest tables the decoder builds.

## Updating

Copy the new release over this directory, keep this file, and apply the change again, or drop the
vendoring once upstream bounds the groups itself.
