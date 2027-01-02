# Gienah: images decoded in a separate process, with memory and time limits

> **For Claude:** one track (`feature/gienah-image-sandbox`, from `origin/develop`), test-first (superpowers:test-driven-development). Server only and dark: nothing changes for people, the API or the contracts, except that an image that crashes or hangs its decoder is refused with a 422 instead of taking the server with it. Queue row 31 (F12, F34). Ships as its own release once reviewed; a security review follows.

**Goal:** defence in depth against bugs in the image decoders. Today `beacon-media` parses and decodes uploaded photos and link-preview images inside the server process: a decoder bug that corrupts memory, loops or allocates without bound would do so with the server's privileges, its database connections and its secrets in the address space. Gienah moves every parse and decode of untrusted image bytes into a short-lived child process, `beacon-media-worker`, one per job, under an address-space limit, a CPU limit, a wall-clock timeout, no core dumps, no file growth, no new processes, an empty environment and no inherited descriptors, with the server and other workers out of its reach through `/proc`. A crash, a hang, a limit hit or garbage output refuses the image cleanly; the server carries on. It is not yet a full sandbox: see "What's left" below.

**Fix round (security review, 2027-01-02):** the review found that `init: true` in both compose files made PID 1 a dumpable `docker-init` holding `BEACON_DATABASE_URL`, readable by a taken-over worker, and that the health check never shielded itself. Fixed by dropping `init: true`, shielding every command in `main`, scanning every readable environment in the check (refusing a readable PID 1), making workers non-dumpable, capping decode answers at what the image can legitimately come to, more address-space headroom, precise claims in the docs, and the nits (see the branch's `fix(...)` commits).

**Not in scope:** seccomp or namespaces (a follow-up if wanted: they need Linux-only code that can't be tested on the owner's Mac, and `unsafe`), a pool of warm workers (measured below: not needed), new formats (HEIC, AVIF; F47's video). Nothing in the web or mobile apps, the OpenAPI document or the database (no migration).

---

## What moves into the worker, and what stays

| Step | Where today | Where with Gienah | Why |
|---|---|---|---|
| `sniff`: magic bytes of the first bytes (`infer`) | server | server | Compares a few fixed byte strings; parses no structure |
| `sanitise_file_name` | server | server | Text, not image data |
| `probe`: headers (zune-jpeg's header reader, PNG chunks, WebP chunks, GIF blocks) | server | **worker** | Parses hostile structure with third-party code |
| `process_image`: decode, orient, resize, encode, ThumbHash | server (blocking thread) | **worker** | The decoders themselves |
| Canopus's `process_photo` (not on develop yet) | server | **worker**, by whichever of Gienah and Canopus merges second | Same decoders (see "Canopus" below) |

Uploads and link-preview images both go through `media/processing.rs` (`clean_file`, `clean_bytes`), the only callers of `probe` and `process_image` in the server, so that's where the worker is called. Nothing else in the server or `crates/linkpreview` parses image data (checked with `grep` for `probe`, `process_image`, `zune`, `png::`, `gif::`, `image_webp`).

## Decisions

1. **A dedicated binary, not the server re-executed.** `beacon-media-worker` is a second `[[bin]]` of `beacon-server` (`crates/server/src/bin/beacon-media-worker.rs`), a thin `main` over `beacon_media::worker`, where the protocol and the worker's logic live and are unit-tested.
   - In `beacon-server` because its integration tests need `env!("CARGO_BIN_EXE_beacon-media-worker")`, which cargo sets only for bins of the same package, and because the Docker builder's `cargo zigbuild -p beacon-server` then builds it with no new build step.
   - Not `beacon-server media-worker`: the server's global allocator is mimalloc, which reserves large address ranges up front, so an address-space limit would have to be far looser; and the child would map sqlx, axum, rustls and the rest of the server for nothing. The worker uses the system allocator (musl's in the image), whose weakness under concurrency doesn't matter in a single-threaded process.
   - Found next to the server's executable (`/app/beacon-media-worker` in the image), or at `BEACON_MEDIA_WORKER`. A relative path is made absolute when the server starts (the worker runs in `/`), and the worker is never looked for on a `PATH`.
2. **The worker limits itself, first thing, before it reads a byte of input**, with rustix's safe `setrlimit` (and on Linux `prctl(PR_SET_NO_NEW_PRIVS)`), not in a `pre_exec` hook:
   - `pre_exec` needs `unsafe`, which the workspace forbids (`unsafe_code = "forbid"`), and it stops std from using `posix_spawn`, so every spawn would fork the server's large address space.
   - The threat is hostile bytes, not a hostile binary: the worker's own code up to its first read is ours and trusted. Input is only read once the limits are in place.
   - Each limit is lowered, soft and hard, to at most the current hard limit, so setting it can't fail for lack of privilege. On Linux the worker refuses to run (exit 3) if any can't be set; on macOS `RLIMIT_AS` is accepted but not enforced, and the worker goes on.
3. **Limits per job** (the server passes them as arguments):

   | Limit | Value | When it's hit |
   |---|---|---|
   | Address space (`RLIMIT_AS`) | input bytes + the job's memory (a decode: `memory_estimate` from the probe and a quarter more; a probe: 0) + 128 MiB for the process itself, at most `BEACON_MEDIA_WORKER_MEMORY_MB` (default 1,024 MiB) | The allocation fails; Rust aborts (`SIGABRT`): "couldn't be processed" |
   | CPU (`RLIMIT_CPU`) | The job's wall-clock limit in whole seconds, rounded up, plus 1; hard limit 1 s more | `SIGXCPU`, then `SIGKILL`: "takes too long" |
   | Wall clock (server side) | A decode: `IMAGE_DEADLINE` (15 s) + 5 s; a probe: 5 s | The server kills it: "takes too long" |
   | Core dumps (`RLIMIT_CORE`) | 0 | |
   | File writes (`RLIMIT_FSIZE`) | 0 | `SIGXFSZ` |
   | Open files (`RLIMIT_NOFILE`) | 16 | `EMFILE` |
   | Processes (`RLIMIT_NPROC`) | 0 on Linux: no forks, no threads (the worker has none); best effort on macOS | `EAGAIN` |
   | Decoder limits | Unchanged: 64 MP, 16,384 px a side, GIFs 1,000 frames and 250 MP, the 15 s deadline checked inside, allocation limits in the decoders | `MediaError`, as today |

   The default cap sits above the 768 MiB processing budget plus the 128 MiB allowance, so it never refuses an image the budget lets through; it's there for operators who want it tighter. The worker's deadline clock starts once its limits are set, so waiting for a turn still takes nothing from it.

   **Headroom (review S4).** The estimates were calibrated as heap peaks on macOS (the `cap` allocator), while `RLIMIT_AS` counts everything mapped, under musl's allocator, and the Linux tests have never run. A decode therefore gets a quarter of its estimate on top of the 128 MiB: a false 422 on a legitimate photo is visible to people, a little more address space for a taken-over decoder costs little. With the budget at 768 MiB and the cap at 1,024 MiB, the cap only bites for the very largest images, which still keep at least 256 MiB beyond their input and estimate. Step 5 of the NAS checklist tests near-budget images for real.
4. **Environment hygiene.** `env_clear()` (no `BEACON_DATABASE_URL` or anything else), working directory `/` (not writable by the image's nonroot user, or on macOS), and descriptors 0, 1 and 2 only: std and tokio open everything close-on-exec. On Linux the worker refuses to run (exit 3) with any other descriptor; on macOS, Apple's network library leaves a control socket (`com.apple.netsrc`) open without close-on-exec once a process has looked up a host name, and every child gets it, so there the extra descriptor is tolerated (development only). The worker's `check` reports what it sees, and the server checks it at startup and in tests.
   - **The server and its siblings, out of reach.** A worker runs as the server's user, so on Linux it could read any dumpable process's `/proc/<pid>/environ`, the database URL among them. So:
     - `main` makes every `beacon-server` command not dumpable first (`prctl(PR_SET_DUMPABLE, 0)` via `beacon_media::worker::shield_server`): `serve`, and the Docker health check, which runs with the container's environment. A passing health check prints whether it's shielded, into Docker's health log.
     - Each worker makes itself not dumpable before reading input, so a taken-over worker can't trace another or read its memory.
     - Both compose files run `beacon` without `init: true`: the server is PID 1. It handles SIGTERM and SIGINT itself, tokio reaps its workers, workers can't fork, and the health check is reaped by Docker's shim, so nothing needs an init. `nas_test.sh` checks there's none. The NAS stack files go to version 3, so the updater waits for `scripts/deploy-nas.sh` instead of starting the new image beside an old `init: true`.
     - The check scans every `/proc/<pid>/environ` but its own. If PID 1's is readable (an init process, or Beacon running as root), the server refuses to start: that's the container case, and races with nothing. Any other readable environment is logged as an error, not refused: on a developer's Linux machine those are the developer's own shell and editor, and a health check in the instant between its `exec` and its first line would be one too, so refusing would stop servers that are fine.
5. **The protocol** (Contracts below): the job on the command line (from the server, trusted); the image on stdin, exactly `--input-bytes` of it; one framed response on stdout; stderr for diagnostics, of which the first 4 KiB are kept for the log.
   - An upload's spooled temp file is opened read-only and handed over as the child's stdin, so the server never reads it into memory at all (today it reads it whole). Link-preview images, already in memory, are piped.
   - The server reads at most the job's output cap, into a buffer reserved at exactly that size: a decode's `answer_limit`, what its image can legitimately come to (each still at most its largest side on each side at 5 bytes a pixel, measured at 4.0 for lossless WebP of RGBA noise and 1.9 for JPEG noise, plus 1 MiB of ICC profile and headers per variant; an animation's first variant at most the rebuilt GIF's capacity, twice the input and a MiB), about 96 MiB for the largest still; a probe or a check: 4 KiB. It kills a worker that writes more, and decodes strictly: every length checked against what's left, variants exactly the ones asked for, in order, within each variant's largest side, content types from a fixed list, each variant's bytes sniffing as its content type, the placeholder plain base64 of at most 64 bytes, nothing after the end. The first variant, usually the largest, stays in the answer's buffer instead of being copied. A worker that exits non-zero or dies on a signal has failed, whatever it wrote.
6. **Concurrency.** Decodes still run under the existing `IMAGES_AT_ONCE` (2) slots and the 768 MiB budget, as do whole-file probes (GIFs, and headers further than 1 MiB in). Header probes, which had no limit because they were cheap in-process, get `PROBES_AT_ONCE` (2) slots of their own, waited for within the upload's usual wait (or the link preview's), so there are at most 4 workers at once on the 2-core NAS, and a decode never queues behind probes.
7. **Cancellation is unchanged.** A budgeted job (a decode or a whole-file probe) runs in a task of its own that holds its permits until the worker has exited, whether or not its request is still there, as the blocking thread did. A header probe belongs to its request: if the client goes, the worker is killed (`kill_on_drop`).
8. **Failures.** The worker's own refusals (`MediaError`) are answered as today. A worker that fails becomes:

   | What happened | Upload | Link preview | Log |
   |---|---|---|---|
   | Killed at the wall-clock limit, or by `RLIMIT_CPU` | 422 on `file`: "This image takes too long to process. Try a smaller one." | No image | `warn`, with the operation, the limit and stderr's first 4 KiB |
   | Crashed (a signal, a panic, a non-zero exit), wrote too much, or wrote something that doesn't decode | 422 on `file`: "This image couldn't be processed. Try another file." | No image | `warn`, the same |
   | Couldn't be started (missing binary, `EAGAIN`) | 500: the server's fault | No image | `error` |

   A worker's own `MediaError::Internal` (a bug in the pipeline) is logged as an error but answered as the same 422: it comes from a process a hostile image may have taken over, which mustn't be able to make 500s. Never a hung request (every wait has a limit) and never a 500 for anything the image can cause. `validation_failed` already exists: no new error code, nothing for `KNOWN_CODES`.
9. **Startup.** `serve` runs the worker's `check` once before listening: its file must be changeable only by its owner (mode without group or other write), and it must start, report an empty environment, descriptors 0–2 only (Linux), `/` as its directory, the limits it was given, and PID 1's environment out of reach. Beacon refuses to start otherwise (as it does without `BEACON_MEDIA_DIR`), so a broken image fails its healthcheck and `beaconctl` rolls it back. It then logs `media worker ready` with the path, the time the check took, whether the address-space limit is enforced (it tries to reserve more than its limit; true on Linux, false on macOS), whether the server is shielded, and how many other environments the worker could read (an error log lists them if any). The worker's path is never relative and never looked up: if the server's own path can't be found, or `BEACON_MEDIA_WORKER` can't be made absolute, it refuses to start.
10. **Per-image spawn, no pool** (measured below): spawning costs a few milliseconds against tens to thousands of milliseconds of decoding, and a fresh process per image means no state survives from one hostile image to the next.

## What's left (follow-ups, most important first)

1. **Take away the file system and the network: seccomp, Landlock or namespaces.** The limits bound a taken-over worker in time, memory, file growth and processes, and it can no longer read the server's or other processes' secrets through `/proc`. But it runs as the server's user, so it can still:
   - read everything that user can read: the whole media volume (every group's photos and files) and the uploads being spooled in `/tmp`;
   - unlink, rename or truncate media files (`RLIMIT_FSIZE` 0 stops files growing, not `O_TRUNC`, `ftruncate` or `unlink`);
   - `kill(getppid(), SIGKILL)` the server (Docker restarts it, and the upload fails);
   - `execve` another program (only `fork` is blocked, and only on Linux);
   - open network connections: PostgreSQL on 5432 (without the password now), other services on the Docker network, the internet.
   A seccomp filter allowing little more than `read`, `write`, `mmap`, `munmap`, `mremap`, `brk`, `exit_group` and the clock, installed before reading input, closes all of these; Landlock (Linux 5.13+, TCP from 6.7; the NAS's kernel needs checking) closes the file system and, on newer kernels, the network. Both are Linux-only, can't be tested on the owner's Mac, and need either `unsafe` (seccomp via `prctl`/`seccomp`) or a dependency, so they're a track of their own with a Linux test runner.
2. **The health check's first instant.** A health check shields itself on its first line, but between `exec` and that line (microseconds) its `/proc` is readable, and it carries the container's environment. A worker that spins reading `/proc/*/environ` could catch one. Closing it means not passing the database password in the environment at all (a secrets file, `BEACON_DATABASE_URL_FILE`), or seccomp (1).
3. **Linux tests.** The Linux-only tests (the address-space limit, a decode stopped by it, a health check out of reach) have never run: there's no Linux runner. Until there is, the NAS checklist below stands in for them.

## Canopus (`process_photo`)

Aston's `feature/canopus-photos-server` adds `beacon_media::process_photo` (the centre square, over white, as `large` ≤ 512 px and `thumb` ≤ 128 px JPEGs), another in-process decode. Gienah leaves room for it without depending on that branch: the response already carries any list of variants, and the server says which it expects. Whichever of the two merges second adds:

- `Operation::Photo` (command line `photo`, same arguments as `image`), whose worker arm calls `process_photo`;
- its expected variants, `[Large, Thumb]`, square, at most 512 and 128 px;
- a `clean_photo` in `processing.rs` like `clean_file`, through the worker.

`beacon-media`'s public API keeps its shape: Gienah only adds `pub mod worker`.

## Contracts

| Contract | Shape |
|---|---|
| Worker command line | `beacon-media-worker probe --format <jpeg\|png\|gif\|webp> --input-bytes <n> --memory-bytes <n> --cpu-seconds <n>`; `image` takes the same plus `--deadline-ms <n>`; `check --memory-bytes <n> --cpu-seconds <n>`. Unknown or repeated options are refused |
| Worker stdin | Exactly `--input-bytes` bytes of image (fewer: exit 4); never more is read |
| Worker stdout | `BMW1`, a tag byte, then the body, little-endian. Tag 1 probed: width, height, frames (u32), memory estimate, min length, data length (u64). Tag 2 processed: width, height (u32), animated (u8), placeholder (string), variant count (u8), then per variant: name (u8: 1 full, 2 large, 3 thumb), type (u8: 1 JPEG, 2 WebP, 3 GIF), width, height, length (u32), bytes. Tag 3 refused: kind (u8: 1 too large, 2 too many frames, 3 animation too large, 4 too slow, 5 unreadable, 6 internal) and the `MediaError`'s fields (strings for the reasons). Tag 4 checked: the limits it reads back (u64 each), environment variables and open descriptors (u32), working directory (string), address space enforced and PID 1's environment readable (u8 each), how many other environments are readable (u32) and which (string, `pid (name), …`). A string is a u16 length and at most 1,024 bytes of UTF-8 |
| Worker exit status | 0 after a whole response (a refusal included); 2 bad arguments; 3 limits couldn't be set, or (Linux) a descriptor besides 0–2 was inherited; 4 input cut short; 5 stdout failed; anything else (a panic's 101, a signal) is a crash |
| Settings | `BEACON_MEDIA_WORKER`: the worker's path (default: `beacon-media-worker` next to the server's executable); not set by the image or either compose file. `BEACON_MEDIA_WORKER_MEMORY_MB`: the largest address space a worker gets, 256 to 4,096 (default 1,024), passed on by both compose files like `BEACON_UPLOAD_MAX_MB` |
| Compose | The `beacon` service has no `init: true` in either file; `deploy/nas/stack-version` is 3 |
| Health check | A passing `beacon-server healthcheck` prints `healthy; this check's process is out of media workers' reach` on Linux |
| Problems | 422 `validation_failed` on `file`, "This image couldn't be processed. Try another file." (new wording, existing code), also for a worker's `MediaError::Internal`; everything else unchanged |
| Image | `/app/beacon-media-worker`, mode 0755, next to `/app/beacon-server`, built in the same `cargo zigbuild` |

## TDD tasks

1. **Protocol** (`crates/media/src/worker/protocol.rs` for answers, `job.rs` for the command line, unit tests): every response round-trips; truncation at every offset, trailing bytes, unknown tags and kinds, wrong or missing variants, oversize dimensions, bytes that don't sniff as their type, long or non-UTF-8 strings and a bad placeholder are refused; command lines round-trip and bad ones are refused.
2. **Worker logic** (`crates/media/src/worker/mod.rs`, unit tests, in process): `probe` and `image` of fixtures give what `probe` and `process_image` give; short input exits 4; refusals are answered as tag 3.
3. **Limits** (`crates/media/src/worker/limits.rs`): what's asked for is clamped to the hard limit; the check report reads them back.
4. **Supervisor** (`crates/server/src/media/sandbox.rs`, unit tests with shell-script workers): a worker that crashes (`kill -SEGV $$`), hangs, writes 100 MB, writes garbage, exits 1 after a valid response, floods stderr, or reads no input; each gives the right failure within its time limit, and the child is gone afterwards. File and piped input both arrive whole.
5. **Server, through the real worker** (`crates/server/tests/media_worker.rs`): the `check` report (no environment even when the server has secrets in its own, 3 descriptors, `/`, the limits); an upload and a link-preview image processed through it; a worker path that doesn't exist fails the startup check; uploads with a crashing, hanging and chatty fake worker get 422s and the server keeps answering. Linux only: the address-space limit is enforced (`check`), and a real decode over a tiny cap is refused with a 422.
6. **Existing tests stay green**: `images.rs`, `uploads.rs`, `link_previews.rs`, `attachments.rs` (they now run through the worker); `processing.rs`'s budget tests move from blocking closures to futures.
7. **Deploy**: the builder installs the worker beside the server, the runtime stage copies it to `/app/`, and `nas_test.sh` checks that every `[[bin]]` of `beacon-server` is installed and copied, and that the image doesn't set `BEACON_MEDIA_WORKER`.
8. **Docs**: README's settings table; `CHANGELOG.md` under Unreleased.
9. **Fix round** (after the security review): answers of RGB and RGBA noise stay within `answer_limit`, and the limit's arithmetic for stills, animations and square photos; the first variant stays in the answer's buffer; a fake worker's answer at its limit is read (and refused as nonsense) and one byte over is cut off; the check's report with PID 1 readable fails, other readable processes don't; a worker file others can write fails the check; a path that can't be made absolute is refused; stdout and stderr flooded together; a header read killed when its client goes; the real worker stopped by `RLIMIT_CPU` (`SIGXCPU`); the worker's descriptors while a running app has its pool, a listener and a spooled upload open; the CLI's `media worker ready` line with its new fields; `nas_test.sh`: no `init: true` on `beacon`, no `BEACON_MEDIA_WORKER` in either compose file, `BEACON_MEDIA_WORKER_MEMORY_MB` passed on. Linux only, never run yet: a running health check's environment is out of a worker's reach.

## After release: what Martin checks on the NAS

First run `scripts/deploy-nas.sh` (the stack files are version 3; the updater waits for it).

1. **The worker is contained.** `beaconctl logs beacon` shows `media worker ready` with `address_space_enforced: true`, `shielded: true` and `readable_environments: 0`, and no `media worker` error or warning at start. Beacon refusing to start with "it can read PID 1's environment" means an init process is back in front of it.
2. **PID 1 is the server.** `docker top beacon-staging-beacon-1` (read-only) lists `beacon-server serve` as the container's first process, with no `docker-init`, so `/proc/1/environ` is the shielded server's.
3. **The health check is shielded.** `docker inspect --format '{{json .State.Health.Log}}' beacon-staging-beacon-1` (read-only) shows recent checks whose output is `healthy; this check's process is out of media workers' reach`.
4. **Everyday images.** Upload a phone photo and a GIF on staging: both appear, as before. A post with a link to a page with an `og:image` gets its preview image. `beaconctl logs beacon` has no `media worker failed` lines. While a large photo processes, `docker top` shows a `beacon-media-worker` child, and none are left afterwards.
5. **Near-budget images (review S4).** On the Mac, `cargo run --release -p beacon-media --example perf -- 48 64p png png64 gif` writes a 48 MP JPEG, a 64 MP progressive JPEG, a 12 MP and a 64 MP PNG with transparency, and a 250-megapixel GIF (250 frames of 1000 × 1000) to `$TMPDIR/beacon-perf-*`. Upload each on staging (raise `BEACON_UPLOAD_MAX_MB` in `.env` for the ones over 100 MB, then `beaconctl start`). Each must be processed, or refused as "This image is too large to process" (the 64 MP PNG may be over the budget); none may get "This image couldn't be processed". If one does and its `media worker failed` log line says `memory allocation of … failed`, musl needs more headroom than input + estimate × 1.25 + 128 MiB: raise the allowance in `sandbox.rs` (or `BEACON_MEDIA_WORKER_MEMORY_MB` for a stopgap) and report it.
6. **Memory.** The container's peak during the 48 MP upload stays within what it was before (the decode moved, it didn't grow).

## Measured

`cargo run --release -p beacon-media --example perf -- worker target/release/beacon-media-worker` (a new mode of the existing perf example): medians on the owner's Mac, release build, a 4000 × 3000 phone-style JPEG of 3.2 MiB, with other agents building at the same time (load average about 20), three runs:

| | Through the worker | In process |
|---|---|---|
| Spawning and reaping `/usr/bin/true`, for scale | 3.4–4.9 ms | |
| Spawning the worker for a check | 4.7–5.1 ms | |
| Reading the header (the first MiB, from the file) | 5.8–6.8 ms | 0.35–0.38 ms |
| Cleaning the photo (decode, orient, three variants, ThumbHash) | 239–246 ms | 222–234 ms |

An upload takes two workers (its header, then its decode): about 15–20 ms more per photo here, 6–8% of a 12 MP photo's processing, most of it macOS's cost of starting any process (the `/usr/bin/true` row). Linux starts a small static binary faster, and the NAS's decodes are slower, so the share there should be smaller. That's cheap enough for one fresh process per job: a pool of warm workers would save a few milliseconds per image and keep a process alive from one hostile image to the next, so there's no pool.
