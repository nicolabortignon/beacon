//! `beacon-media-worker`: reads and decodes one image in a process of its own, under limits, for
//! the server, which runs it once per image (see `media/sandbox.rs`). The worker itself is
//! `beacon_media::worker`. It's a binary of its own rather than the server re-run, so it has the
//! system allocator (mimalloc reserves address space that `RLIMIT_AS` would have to allow) and
//! none of the server's code mapped in.

fn main() -> std::process::ExitCode {
    beacon_media::worker::main()
}
