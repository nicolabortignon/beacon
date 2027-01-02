//! The media worker (`beacon-media-worker`, see `beacon_media::worker`), run once per job: every
//! parse and decode of an image's bytes happens in a child process of its own, never in the
//! server.
//!
//! - The child gets an empty environment (no database URL, nothing), `/` as its working
//!   directory, and stdin, stdout and stderr only: std and tokio open everything else
//!   close-on-exec. [`Worker::check`] makes sure of it at startup.
//! - It limits itself before it reads any input: address space (the job's input and memory
//!   estimate plus [`PROCESS_ALLOWANCE`], at most [`Worker::memory`]), CPU time, no core dumps, no
//!   file writes, 16 descriptors, no new processes.
//! - The server adds a wall-clock limit, kills a worker that writes more than its job could
//!   (its address-space limit), keeps the first [`STDERR_KEPT`] bytes of its stderr for the log,
//!   and reads its answer as hostile (`beacon_media::worker::decode`).
//! - The child is killed if the future running it is dropped (`kill_on_drop`). Work that must
//!   finish whether or not anyone waits for it runs in a task of its own (see
//!   `processing::run_budgeted`).

use std::fs::File;
use std::io;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::process::ExitStatusExt;
use std::path::{Path, PathBuf};
use std::process::{ExitStatus, Stdio};
use std::time::{Duration, Instant};

use beacon_media::worker::{
    self, CheckReport, Expected, IMAGE_VARIANTS, Job, LOGO_VARIANTS, Limits, OPEN_FILES, Operation,
    PHOTO_VARIANTS, ProtocolError, Response, answer_limit,
};
use beacon_media::{logo_memory_estimate, photo_memory_estimate};
use bytes::Bytes;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;

use super::pipeline::{Dimensions, ImageFormat, MediaError, ProcessedImage};

/// The worker's file name, looked for next to the server's executable.
pub const WORKER_NAME: &str = "beacon-media-worker";
/// The largest address space a worker gets, unless `BEACON_MEDIA_WORKER_MEMORY_MB` says
/// otherwise: above the 768 MiB processing budget plus [`PROCESS_ALLOWANCE`], so it never refuses
/// an image the budget lets through.
pub const DEFAULT_MEMORY: u64 = 1024 * MIB;
/// Address space a worker gets beyond its input and the memory its image needs: the program, its
/// stack and the allocator's slack. A decode also gets a quarter of its image's estimate on top
/// (see [`Worker::limits`]).
pub const PROCESS_ALLOWANCE: u64 = 128 * MIB;
/// How much longer than an image's deadline its worker may take before it's killed: the worker
/// checks the deadline itself, between steps, and answers "too slow" in time when it can.
pub const DECODE_GRACE: Duration = Duration::from_secs(5);
/// How long a probe or a check may take.
pub const PROBE_TIME: Duration = Duration::from_secs(5);
/// The first bytes of a worker's stderr kept for the log. The pipe is closed after them.
pub const STDERR_KEPT: usize = 4096;
/// Address space for a check: it reads no input.
const CHECK_MEMORY: u64 = 128 * MIB;
/// The most a probe's or a check's answer can be: a few numbers and a string of 1 KiB.
const SMALL_ANSWER: u64 = 4096;
/// How long to wait for a killed worker to be reaped, and for its stderr, once it's done.
const AFTERMATH: Duration = Duration::from_secs(1);
/// `SIGXCPU`, which `RLIMIT_CPU` sends: 24 on Linux (x86-64 and Arm) and macOS alike.
const SIGXCPU: i32 = 24;
const MIB: u64 = 1024 * 1024;

/// How to run the worker. Clones run the same binary.
#[derive(Clone, Debug)]
pub struct Worker {
    path: PathBuf,
    memory: u64,
    probe_time: Duration,
    grace: Duration,
}

impl Worker {
    /// The worker at `path`, with the default limits. A relative path is taken from the current
    /// directory now, or refused if there's none: the worker runs in `/`, and is never looked for
    /// on a `PATH`.
    pub fn new(path: impl Into<PathBuf>) -> io::Result<Self> {
        Ok(Self {
            path: std::path::absolute(path.into())?,
            memory: DEFAULT_MEMORY,
            probe_time: PROBE_TIME,
            grace: DECODE_GRACE,
        })
    }

    /// `beacon-media-worker` next to the running executable, as the image has it
    /// (`/app/beacon-media-worker`), or an error if the executable's path can't be found.
    pub fn next_to_server() -> io::Result<Self> {
        let exe = std::env::current_exe()?;
        let dir = exe.parent().ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::NotFound,
                format!("{} has no directory", exe.display()),
            )
        })?;
        Self::new(dir.join(WORKER_NAME))
    }

    /// Caps every worker's address space at `bytes` (`BEACON_MEDIA_WORKER_MEMORY_MB`).
    pub fn with_memory(mut self, bytes: u64) -> Self {
        self.memory = bytes;
        self
    }

    /// Replaces [`PROBE_TIME`] and [`DECODE_GRACE`], so tests of hung workers don't take
    /// seconds.
    pub fn with_times(mut self, probe: Duration, grace: Duration) -> Self {
        self.probe_time = probe;
        self.grace = grace;
        self
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// The largest address space a worker gets.
    pub fn memory(&self) -> u64 {
        self.memory
    }

    /// Runs the worker's `check` and makes sure it's contained: a file only its owner can change,
    /// an empty environment, descriptors 0 to 2 only, `/` as its directory, limits at least as
    /// strict as it was given, and PID 1's environment out of its reach. The server refuses to
    /// start otherwise.
    pub async fn check(&self) -> Result<WorkerCheck, WorkerError> {
        let started = Instant::now();
        let mode = std::fs::metadata(&self.path)
            .map_err(|source| WorkerError::Spawn {
                path: self.path.clone(),
                source,
            })?
            .permissions()
            .mode();
        if mode & 0o022 != 0 {
            let error = WorkerError::Uncontained(format!(
                "{} can be changed by users other than its owner (mode {:o})",
                self.path.display(),
                mode & 0o7777
            ));
            tracing::error!(%error, "the media worker isn't contained");
            return Err(error);
        }
        let limits = Limits {
            address_space: CHECK_MEMORY.min(self.memory),
            cpu_seconds: cpu_seconds(self.probe_time),
        };
        let job = Job {
            operation: Operation::Check,
            input_bytes: 0,
            limits,
        };
        let response = self
            .run(
                &job,
                Input::Nothing,
                Expected::Checked,
                SMALL_ANSWER,
                self.probe_time,
            )
            .await?;
        let Response::Checked(report) = response else {
            unreachable!("decode takes only the answer asked for");
        };
        let problems = uncontained(&report, &limits);
        if !problems.is_empty() {
            let error = WorkerError::Uncontained(problems.join("; "));
            tracing::error!(path = %self.path.display(), %error, "the media worker isn't contained");
            return Err(error);
        }
        Ok(WorkerCheck {
            report,
            took: started.elapsed(),
        })
    }

    /// An image's header, read by a worker.
    pub(crate) async fn probe(
        &self,
        input: Input,
        format: ImageFormat,
    ) -> Result<Result<Dimensions, MediaError>, WorkerError> {
        let job = Job {
            operation: Operation::Probe { format },
            input_bytes: input.len(),
            limits: self.limits(input.len(), 0, self.probe_time),
        };
        let time = self.probe_time;
        match self
            .run(&job, input, Expected::Probed, SMALL_ANSWER, time)
            .await?
        {
            Response::Probed(dimensions) => Ok(Ok(dimensions)),
            Response::Refused(error) => Ok(Err(error)),
            Response::Processed(_) | Response::Checked(_) => {
                unreachable!("decode takes only the answer asked for")
            }
        }
    }

    /// An image cleaned by a worker: decoded and encoded again as `full`, `large` and `thumb`,
    /// within `deadline`, in an address space sized by its probe's `dimensions`. Its answer may be
    /// at most what such an image can legitimately come to (`answer_limit`).
    pub(crate) async fn process(
        &self,
        input: Input,
        format: ImageFormat,
        dimensions: &Dimensions,
        deadline: Duration,
    ) -> Result<Result<ProcessedImage, MediaError>, WorkerError> {
        let time = deadline.saturating_add(self.grace);
        let estimate = dimensions.memory_estimate;
        let limits = self.limits(input.len(), estimate.saturating_add(estimate / 4), time);
        let job = Job {
            operation: Operation::Image { format, deadline },
            input_bytes: input.len(),
            limits,
        };
        let answer_cap = answer_limit(
            dimensions.width,
            dimensions.height,
            dimensions.frames,
            input.len(),
            &IMAGE_VARIANTS,
        );
        let expected = Expected::Processed(&IMAGE_VARIANTS);
        match self.run(&job, input, expected, answer_cap, time).await? {
            Response::Processed(image) => Ok(Ok(image)),
            Response::Refused(error) => Ok(Err(error)),
            Response::Probed(_) | Response::Checked(_) => {
                unreachable!("decode takes only the answer asked for")
            }
        }
    }

    /// An organisation's logo made by a worker from a still image: `large` and `thumb`, exactly
    /// square at 192 and 96 px (`LOGO_VARIANTS`), within `deadline`, in an address space sized by
    /// `logo_memory_estimate` of its probe's `dimensions`.
    pub(crate) async fn logo(
        &self,
        input: Input,
        format: ImageFormat,
        dimensions: &Dimensions,
        deadline: Duration,
    ) -> Result<Result<ProcessedImage, MediaError>, WorkerError> {
        let time = deadline.saturating_add(self.grace);
        let estimate = logo_memory_estimate(dimensions);
        let limits = self.limits(input.len(), estimate.saturating_add(estimate / 4), time);
        let job = Job {
            operation: Operation::Logo { format, deadline },
            input_bytes: input.len(),
            limits,
        };
        let side = LOGO_VARIANTS[0].max_side;
        let answer_cap = answer_limit(side, side, 1, input.len(), &LOGO_VARIANTS);
        let expected = Expected::Processed(&LOGO_VARIANTS);
        match self.run(&job, input, expected, answer_cap, time).await? {
            Response::Processed(logo) => Ok(Ok(logo)),
            Response::Refused(error) => Ok(Err(error)),
            Response::Probed(_) | Response::Checked(_) => {
                unreachable!("decode takes only the answer asked for")
            }
        }
    }

    /// A person's profile photo made by a worker from a still image: `large` and `thumb`, JPEG
    /// squares cropped from the centre, from 128 to 512 px (`PHOTO_VARIANTS`), within `deadline`,
    /// in an address space sized by `photo_memory_estimate` of its probe's `dimensions`.
    pub(crate) async fn photo(
        &self,
        input: Input,
        format: ImageFormat,
        dimensions: &Dimensions,
        deadline: Duration,
    ) -> Result<Result<ProcessedImage, MediaError>, WorkerError> {
        let time = deadline.saturating_add(self.grace);
        let estimate = photo_memory_estimate(dimensions);
        let limits = self.limits(input.len(), estimate.saturating_add(estimate / 4), time);
        let job = Job {
            operation: Operation::Photo { format, deadline },
            input_bytes: input.len(),
            limits,
        };
        let answer_cap = answer_limit(
            dimensions.width,
            dimensions.height,
            1,
            input.len(),
            &PHOTO_VARIANTS,
        );
        let expected = Expected::Processed(&PHOTO_VARIANTS);
        match self.run(&job, input, expected, answer_cap, time).await? {
            Response::Processed(photo) => Ok(Ok(photo)),
            Response::Refused(error) => Ok(Err(error)),
            Response::Probed(_) | Response::Checked(_) => {
                unreachable!("decode takes only the answer asked for")
            }
        }
    }

    /// A job's limits: its input, its memory and [`PROCESS_ALLOWANCE`] of address space, at most
    /// [`Worker::memory`]; and CPU for `time`, rounded up, plus a second. A decode's memory is its
    /// estimate and a quarter more: the estimates were measured as heap on macOS, and an
    /// address-space limit counts everything mapped, under musl's allocator.
    fn limits(&self, input: u64, memory: u64, time: Duration) -> Limits {
        Limits {
            address_space: input
                .saturating_add(memory)
                .saturating_add(PROCESS_ALLOWANCE)
                .min(self.memory),
            cpu_seconds: cpu_seconds(time),
        }
    }

    /// Runs `job` on `input`, within `time`, and reads an answer of at most `answer_cap` bytes.
    /// Failures are logged here, with the worker's stderr.
    async fn run(
        &self,
        job: &Job,
        input: Input,
        expected: Expected<'_>,
        answer_cap: u64,
        time: Duration,
    ) -> Result<Response, WorkerError> {
        let result = self
            .run_quietly(job, input, expected, answer_cap, time)
            .await;
        if let Err(error) = &result {
            let operation = job.operation.name();
            if error.is_servers_fault() {
                tracing::error!(operation, %error, stderr = error.stderr(), "the media worker failed");
            } else {
                tracing::warn!(operation, %error, stderr = error.stderr(), "the media worker failed");
            }
        }
        result
    }

    async fn run_quietly(
        &self,
        job: &Job,
        input: Input,
        expected: Expected<'_>,
        answer_cap: u64,
        time: Duration,
    ) -> Result<Response, WorkerError> {
        let mut command = Command::new(&self.path);
        command
            .args(job.to_args())
            .env_clear()
            .current_dir("/")
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        let feed = match input {
            // The spooled upload itself, opened read-only: the server never reads it.
            Input::File { file, .. } => {
                command.stdin(file);
                None
            }
            Input::Bytes(bytes) => {
                command.stdin(Stdio::piped());
                Some(bytes)
            }
            Input::Nothing => {
                command.stdin(Stdio::null());
                None
            }
        };
        let mut child = command.spawn().map_err(|source| WorkerError::Spawn {
            path: self.path.clone(),
            source,
        })?;
        let stdin = child.stdin.take();
        let mut stdout = child.stdout.take().expect("stdout is piped");
        let stderr = child.stderr.take().expect("stderr is piped");
        let stderr = tokio::spawn(async move {
            let mut kept = Vec::with_capacity(STDERR_KEPT);
            // A read error ends it early, with what was read. Dropping the pipe after the first
            // few KiB means a worker that goes on writing gets EPIPE.
            let _ = stderr.take(STDERR_KEPT as u64).read_to_end(&mut kept).await;
            kept
        });
        let feeding = async move {
            if let (Some(mut stdin), Some(bytes)) = (stdin, feed) {
                // A worker that stops reading (it crashed, say) closes the pipe: how it ended
                // says what happened, not this write.
                let _ = stdin.write_all(&bytes).await;
            }
        };
        let reading = async {
            // Exactly as much as may be read: it never grows past it, or doubles on the way.
            let mut answer = Vec::new();
            answer
                .try_reserve_exact(
                    usize::try_from(answer_cap.saturating_add(1)).unwrap_or(usize::MAX),
                )
                .map_err(|_| io::Error::from(io::ErrorKind::OutOfMemory))?;
            (&mut stdout)
                .take(answer_cap.saturating_add(1))
                .read_to_end(&mut answer)
                .await
                .map(|_| answer)
        };
        let outcome = tokio::time::timeout(time, async {
            // Fed while the answer is read, and no longer once it's all there (or too much):
            // a worker that writes without reading isn't waited for.
            let (mut feeding, mut reading) = (Box::pin(feeding), Box::pin(reading));
            let mut fed = false;
            let answer = loop {
                tokio::select! {
                    () = &mut feeding, if !fed => fed = true,
                    answer = &mut reading => break answer,
                }
            };
            // Closes stdin if it's still open.
            drop(feeding);
            let answer = answer.map_err(WorkerError::Pipe)?;
            if answer.len() as u64 > answer_cap {
                return Ok(Ended::TooMuch);
            }
            let status = child.wait().await.map_err(WorkerError::Pipe)?;
            Ok(Ended::Exited(status, answer))
        })
        .await
        .unwrap_or(Ok(Ended::TimedOut));
        // Whatever happened, the worker is gone before this returns.
        if !matches!(outcome, Ok(Ended::Exited(..))) {
            let _ = child.start_kill();
            let _ = tokio::time::timeout(AFTERMATH, child.wait()).await;
        }
        drop(stdout);
        let abort = stderr.abort_handle();
        let stderr = match tokio::time::timeout(AFTERMATH, stderr).await {
            Ok(Ok(kept)) => String::from_utf8_lossy(&kept).into_owned(),
            _ => {
                abort.abort();
                String::new()
            }
        };
        match outcome? {
            Ended::TimedOut => Err(WorkerError::TimedOut {
                after: time,
                stderr,
            }),
            Ended::TooMuch => Err(WorkerError::TooMuchOutput {
                cap: answer_cap,
                stderr,
            }),
            Ended::Exited(status, _) if !status.success() => {
                Err(WorkerError::Failed { status, stderr })
            }
            Ended::Exited(_, answer) => worker::decode(answer, expected)
                .map_err(|reason| WorkerError::Malformed { reason, stderr }),
        }
    }
}

/// How a worker's run ended.
enum Ended {
    Exited(ExitStatus, Vec<u8>),
    TooMuch,
    TimedOut,
}

/// CPU seconds for `time`: rounded up, plus one, so the wall clock goes first.
fn cpu_seconds(time: Duration) -> u64 {
    time.as_secs()
        .saturating_add(u64::from(time.subsec_nanos() > 0))
        .saturating_add(1)
}

/// What about a check's report falls short, if anything.
fn uncontained(report: &CheckReport, limits: &Limits) -> Vec<String> {
    let mut problems = Vec::new();
    if report.environment != 0 {
        problems.push(format!(
            "it sees {} environment variables",
            report.environment
        ));
    }
    // On macOS, a server that has looked up a host name passes on the network library's
    // control socket to every child; the worker refuses to run with an extra descriptor only on
    // Linux, where nothing of the kind is left open.
    if report.descriptors != 3 && cfg!(target_os = "linux") {
        problems.push(format!(
            "it has {} descriptors open, not 3",
            report.descriptors
        ));
    }
    if report.working_directory != "/" {
        problems.push(format!(
            "its working directory is {:?}",
            report.working_directory
        ));
    }
    let mut over = |what: &str, value: u64, limit: u64| {
        if value > limit {
            problems.push(format!("its {what} limit is {value}, over {limit}"));
        }
    };
    over("CPU", report.cpu_seconds, limits.cpu_seconds);
    over("core dump", report.core_bytes, 0);
    over("file size", report.file_bytes, 0);
    over("open files", report.open_files, OPEN_FILES);
    // macOS doesn't enforce RLIMIT_AS and may refuse RLIMIT_NPROC at 0: the worker goes on
    // there without them.
    if cfg!(target_os = "linux") {
        over("address space", report.address_space, limits.address_space);
        over("process", report.processes, 0);
    }
    // In a container PID 1 should be the server itself, out of reach. An init process in its
    // place (Compose's `init: true`) keeps the server's environment, its database URL included,
    // where a worker can read it.
    if report.pid_one_environment_readable {
        problems.push(format!(
            "it can read PID 1's environment, which may hold the server's secrets (readable: {}); \
             run Beacon as its container's first process, without `init: true`",
            report.readable_processes
        ));
    }
    problems
}

/// A worker that passed [`Worker::check`].
#[derive(Clone, Debug)]
pub struct WorkerCheck {
    pub report: CheckReport,
    /// From spawning it to reading its report.
    pub took: Duration,
}

/// A job's input, on the worker's stdin.
pub(crate) enum Input {
    /// The first `len` bytes of a file, opened read-only, handed over as the worker's stdin.
    File { file: File, len: u64 },
    /// Bytes in memory, piped.
    Bytes(Bytes),
    /// None (a check).
    Nothing,
}

impl Input {
    /// The first `len` bytes of the file at `path`.
    pub(crate) fn file(path: &Path, len: u64) -> io::Result<Self> {
        Ok(Self::File {
            file: File::open(path)?,
            len,
        })
    }

    fn len(&self) -> u64 {
        match self {
            Self::File { len, .. } => *len,
            Self::Bytes(bytes) => bytes.len() as u64,
            Self::Nothing => 0,
        }
    }
}

/// Why a worker gave no answer.
#[derive(Debug, thiserror::Error)]
pub enum WorkerError {
    #[error("the media worker ({}) can't be started: {source}", path.display())]
    Spawn { path: PathBuf, source: io::Error },
    #[error("the media worker's pipes failed: {0}")]
    Pipe(io::Error),
    #[error("the media worker took longer than {after:?}")]
    TimedOut { after: Duration, stderr: String },
    #[error("the media worker ended with {status}")]
    Failed { status: ExitStatus, stderr: String },
    #[error("the media worker wrote more than {cap} bytes")]
    TooMuchOutput { cap: u64, stderr: String },
    #[error("the media worker's answer can't be read: {reason}")]
    Malformed {
        reason: ProtocolError,
        stderr: String,
    },
    #[error("the media worker isn't contained: {0}")]
    Uncontained(String),
}

impl WorkerError {
    /// The first [`STDERR_KEPT`] bytes of what the worker wrote to stderr.
    pub fn stderr(&self) -> &str {
        match self {
            Self::TimedOut { stderr, .. }
            | Self::Failed { stderr, .. }
            | Self::TooMuchOutput { stderr, .. }
            | Self::Malformed { stderr, .. } => stderr,
            Self::Spawn { .. } | Self::Pipe(_) | Self::Uncontained(_) => "",
        }
    }

    /// Whether the worker ran out of time: the wall clock, or its CPU limit.
    pub fn is_too_slow(&self) -> bool {
        match self {
            Self::TimedOut { .. } => true,
            Self::Failed { status, .. } => status.signal() == Some(SIGXCPU),
            _ => false,
        }
    }

    /// Whether the server is at fault rather than the image: the worker can't be started, isn't
    /// contained, or refused to start (bad arguments, or limits or inherited descriptors it
    /// wouldn't accept), which it does before reading any input, so no image can cause it.
    pub fn is_servers_fault(&self) -> bool {
        match self {
            Self::Spawn { .. } | Self::Pipe(_) | Self::Uncontained(_) => true,
            Self::Failed { status, .. } => status.code().is_some_and(|code| {
                code == i32::from(worker::exit::USAGE) || code == i32::from(worker::exit::LIMITS)
            }),
            _ => false,
        }
    }
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::PermissionsExt;

    use super::*;

    /// A worker that's a shell script: `body` after `#!/bin/sh`. Its environment is empty, so
    /// it uses builtins and full paths.
    struct Script {
        dir: tempfile::TempDir,
    }

    impl Script {
        fn new(body: &str) -> Self {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join(WORKER_NAME);
            std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
            Self { dir }
        }

        /// The script as a worker, with time to spare on a busy machine.
        fn worker(&self) -> Worker {
            Worker::new(self.dir.path().join(WORKER_NAME)).unwrap()
        }

        /// The script as a worker that gets half a second.
        fn impatient_worker(&self) -> Worker {
            self.worker()
                .with_times(Duration::from_millis(500), Duration::from_millis(500))
        }
    }

    /// An answer a script can print with `printf`: refused, too slow.
    const TOO_SLOW: &str = r"printf 'BMW1\003\004'";

    fn bytes(len: usize) -> Input {
        Input::Bytes(Bytes::from(vec![7u8; len]))
    }

    async fn probe(
        worker: &Worker,
        input: Input,
    ) -> Result<Result<Dimensions, MediaError>, WorkerError> {
        worker.probe(input, ImageFormat::Png).await
    }

    /// Whether the process `pid` (which the script printed on stderr) is gone.
    fn gone(stderr: &str) -> bool {
        let pid = stderr.lines().next().unwrap().trim();
        !std::process::Command::new("/bin/kill")
            .args(["-0", pid])
            .stderr(Stdio::null())
            .status()
            .unwrap()
            .success()
    }

    #[tokio::test]
    async fn an_answer_is_read_whatever_the_worker_did_with_its_input() {
        // It reads none of it: the pipe closes under the server's write, which doesn't matter.
        let script = Script::new(TOO_SLOW);
        let answer = probe(&script.worker(), bytes(8 << 20)).await;
        assert!(matches!(answer, Ok(Err(MediaError::TooSlow))), "{answer:?}");
    }

    #[tokio::test]
    async fn a_worker_that_crashes_has_failed() {
        let script = Script::new("echo crashing >&2\nkill -SEGV $$");
        let error = probe(&script.worker(), bytes(10)).await.unwrap_err();
        assert!(
            matches!(&error, WorkerError::Failed { status, .. } if status.signal() == Some(11)),
            "{error:?}"
        );
        assert_eq!(error.stderr(), "crashing\n");
        assert!(!error.is_too_slow() && !error.is_servers_fault());
    }

    #[tokio::test]
    async fn a_worker_that_hangs_is_killed_in_time() {
        let script = Script::new("echo $$ >&2\nexec /bin/sleep 60");
        let started = Instant::now();
        let error = probe(&script.impatient_worker(), bytes(10))
            .await
            .unwrap_err();
        assert!(matches!(error, WorkerError::TimedOut { .. }), "{error:?}");
        assert!(error.is_too_slow());
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "{:?}",
            started.elapsed()
        );
        assert!(gone(error.stderr()), "the worker was killed and reaped");
    }

    #[tokio::test]
    async fn a_worker_that_writes_too_much_is_killed() {
        // It would write forever, ignoring the pipe closing, and never reads its input, which is
        // more than a pipe holds.
        let script = Script::new(
            "echo $$ >&2\ntrap '' PIPE\nwhile :; do echo 0123456789abcdef0123456789abcdef; done",
        );
        let error = probe(&script.worker(), bytes(8 << 20)).await.unwrap_err();
        assert!(
            matches!(
                error,
                WorkerError::TooMuchOutput {
                    cap: SMALL_ANSWER,
                    ..
                }
            ),
            "{error:?}"
        );
        assert!(gone(error.stderr()));
    }

    #[tokio::test]
    async fn a_worker_that_refuses_to_start_is_the_servers_fault() {
        // Bad arguments, or limits or inherited descriptors it refused: all before it reads any
        // input, so no image can cause them, and blaming the file would hide a server problem.
        for code in [worker::exit::USAGE, worker::exit::LIMITS] {
            let script = Script::new(&format!("exit {code}"));
            let error = probe(&script.worker(), bytes(10)).await.unwrap_err();
            assert!(error.is_servers_fault(), "exit {code}: {error:?}");
        }
    }

    #[tokio::test]
    async fn garbage_is_no_answer() {
        let script = Script::new("echo garbage");
        let error = probe(&script.worker(), bytes(10)).await.unwrap_err();
        assert!(matches!(error, WorkerError::Malformed { .. }), "{error:?}");
        assert!(!error.is_too_slow() && !error.is_servers_fault());
    }

    #[tokio::test]
    async fn a_worker_that_fails_after_answering_has_failed() {
        let script = Script::new(&format!("{TOO_SLOW}\nexit 1"));
        let error = probe(&script.worker(), bytes(10)).await.unwrap_err();
        assert!(
            matches!(&error, WorkerError::Failed { status, .. } if status.code() == Some(1)),
            "{error:?}"
        );
    }

    #[tokio::test]
    async fn only_the_first_few_kib_of_stderr_are_kept() {
        let script = Script::new("while :; do echo noise noise noise >&2; done");
        let error = probe(&script.worker(), bytes(10)).await.unwrap_err();
        // The shell dies of SIGPIPE once the server stops reading.
        assert!(matches!(error, WorkerError::Failed { .. }), "{error:?}");
        assert_eq!(error.stderr().len(), STDERR_KEPT);
        assert!(error.stderr().starts_with("noise noise noise\n"));
    }

    #[tokio::test]
    async fn a_worker_out_of_cpu_time_was_too_slow() {
        let script = Script::new("kill -XCPU $$");
        let error = probe(&script.worker(), bytes(10)).await.unwrap_err();
        assert!(error.is_too_slow(), "{error:?}");
    }

    #[tokio::test]
    async fn a_worker_that_isnt_there_is_the_servers_fault() {
        let worker = Worker::new("/nonexistent/beacon-media-worker").unwrap();
        let error = probe(&worker, bytes(10)).await.unwrap_err();
        assert!(matches!(error, WorkerError::Spawn { .. }), "{error:?}");
        assert!(error.is_servers_fault());
        assert!(matches!(
            worker.check().await,
            Err(WorkerError::Spawn { .. })
        ));
    }

    #[tokio::test]
    async fn input_arrives_whole_from_a_file_or_a_pipe() {
        // The script echoes its input's length as the reason of an unreadable image.
        let script = Script::new(
            r#"n=0
while IFS= read -r line || [ -n "$line" ]; do n=$((n + ${#line} + 1)); done
printf 'BMW1\003\005\004\000%04d' "$n""#,
        );
        let file = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(file.path(), "line\n".repeat(1000)).unwrap();
        let answer = probe(&script.worker(), Input::file(file.path(), 5000).unwrap()).await;
        assert_eq!(
            answer.unwrap(),
            Err(MediaError::Unreadable {
                reason: "5000".to_owned()
            })
        );
        let answer = probe(&script.worker(), bytes(12)).await;
        assert!(answer.is_ok(), "{answer:?}");
    }

    #[tokio::test]
    async fn a_logo_is_asked_for_as_a_logo_job() {
        // The script answers an unreadable image whose reason is its operation's name.
        let script = Script::new(r#"printf 'BMW1\003\005\004\000%s' "$1""#);
        let mut png = Vec::new();
        let mut encoder = png::Encoder::new(&mut png, 4, 4);
        encoder.set_color(png::ColorType::Rgb);
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(&[9; 48]).unwrap();
        writer.finish().unwrap();
        let dimensions = beacon_media::probe(&png, ImageFormat::Png).unwrap();
        let answer = script
            .worker()
            .logo(
                bytes(10),
                ImageFormat::Png,
                &dimensions,
                Duration::from_secs(1),
            )
            .await;
        assert_eq!(
            answer.unwrap(),
            Err(MediaError::Unreadable {
                reason: "logo".to_owned()
            })
        );
    }

    #[tokio::test]
    async fn a_photo_is_asked_for_as_a_photo_job() {
        // The script answers an unreadable image whose reason is its operation's name.
        let script = Script::new(r#"printf 'BMW1\003\005\005\000%s' "$1""#);
        let mut png = Vec::new();
        let mut encoder = png::Encoder::new(&mut png, 4, 4);
        encoder.set_color(png::ColorType::Rgb);
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(&[9; 48]).unwrap();
        writer.finish().unwrap();
        let dimensions = beacon_media::probe(&png, ImageFormat::Png).unwrap();
        let answer = script
            .worker()
            .photo(
                bytes(10),
                ImageFormat::Png,
                &dimensions,
                Duration::from_secs(1),
            )
            .await;
        assert_eq!(
            answer.unwrap(),
            Err(MediaError::Unreadable {
                reason: "photo".to_owned()
            })
        );
    }

    #[test]
    fn a_relative_path_is_taken_from_where_the_server_starts() {
        let here = std::env::current_dir().unwrap();
        assert_eq!(
            Worker::new("bin/beacon-media-worker").unwrap().path(),
            here.join("bin/beacon-media-worker")
        );
        assert_eq!(
            Worker::new(WORKER_NAME).unwrap().path(),
            here.join(WORKER_NAME),
            "not looked for on a PATH"
        );
        assert_eq!(
            Worker::new("/app/beacon-media-worker").unwrap().path(),
            Path::new("/app/beacon-media-worker")
        );
    }

    #[test]
    fn limits_follow_the_job_within_the_cap() {
        let worker = Worker::new("w").unwrap().with_memory(1024 * MIB);
        assert_eq!(
            worker.limits(10 * MIB, 100 * MIB, Duration::from_secs(20)),
            Limits {
                address_space: 238 * MIB,
                cpu_seconds: 21
            }
        );
        assert_eq!(
            worker
                .limits(128 * MIB, 900 * MIB, Duration::from_millis(5_001))
                .address_space,
            1024 * MIB,
            "at most the cap"
        );
        assert_eq!(cpu_seconds(Duration::from_millis(5_001)), 7);
        assert_eq!(cpu_seconds(Duration::ZERO), 1);
        assert_eq!(
            worker
                .limits(u64::MAX, u64::MAX, Duration::MAX)
                .address_space,
            1024 * MIB
        );
    }

    fn contained() -> CheckReport {
        CheckReport {
            address_space: 128 * MIB,
            cpu_seconds: 6,
            core_bytes: 0,
            file_bytes: 0,
            open_files: 16,
            processes: 0,
            environment: 0,
            descriptors: 3,
            working_directory: "/".to_owned(),
            address_space_enforced: true,
            pid_one_environment_readable: false,
            readable_environments: 0,
            readable_processes: String::new(),
        }
    }

    #[test]
    fn a_check_finds_what_isnt_contained() {
        let limits = Limits {
            address_space: 128 * MIB,
            cpu_seconds: 6,
        };
        assert!(uncontained(&contained(), &limits).is_empty());
        let stricter = CheckReport {
            cpu_seconds: 2,
            open_files: 8,
            ..contained()
        };
        assert!(
            uncontained(&stricter, &limits).is_empty(),
            "stricter is fine"
        );
        let leaky = CheckReport {
            environment: 2,
            descriptors: 5,
            working_directory: "/app".to_owned(),
            cpu_seconds: 7,
            core_bytes: u64::MAX,
            file_bytes: 1,
            open_files: 1024,
            ..contained()
        };
        let mut expected = vec![
            "it sees 2 environment variables",
            "it has 5 descriptors open, not 3",
            "its working directory is \"/app\"",
            "its CPU limit is 7, over 6",
            "its core dump limit is 18446744073709551615, over 0",
            "its file size limit is 1, over 0",
            "its open files limit is 1024, over 16",
        ];
        if !cfg!(target_os = "linux") {
            // macOS passes its network library's control socket on (see `uncontained`).
            expected.remove(1);
        }
        assert_eq!(uncontained(&leaky, &limits), expected);
        let beside_an_init = CheckReport {
            pid_one_environment_readable: true,
            readable_environments: 1,
            readable_processes: "1 (docker-init)".to_owned(),
            ..contained()
        };
        assert_eq!(
            uncontained(&beside_an_init, &limits),
            [
                "it can read PID 1's environment, which may hold the server's secrets \
                 (readable: 1 (docker-init)); run Beacon as its container's first process, \
                 without `init: true`"
            ]
        );
        let beside_a_shell = CheckReport {
            readable_environments: 1,
            readable_processes: "4242 (zsh)".to_owned(),
            ..contained()
        };
        assert!(
            uncontained(&beside_a_shell, &limits).is_empty(),
            "other processes are logged, not refused"
        );
    }

    #[tokio::test]
    async fn a_worker_others_can_change_fails_its_check() {
        let script = Script::new(TOO_SLOW);
        let path = script.dir.path().join(WORKER_NAME);
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o775)).unwrap();

        let error = script.worker().check().await.unwrap_err();

        assert_eq!(
            error.to_string(),
            format!(
                "the media worker isn't contained: {} can be changed by users other than its \
                 owner (mode 775)",
                path.display()
            )
        );
        assert!(error.is_servers_fault());
    }

    #[test]
    fn a_worker_path_that_cant_be_made_absolute_is_refused() {
        assert!(Worker::new("").is_err());
    }

    #[tokio::test]
    async fn stdout_and_stderr_flooded_together_are_cut_off() {
        let script = Script::new(
            "trap '' PIPE\nwhile :; do echo 0123456789abcdef; echo noise noise noise >&2; done",
        );
        let error = probe(&script.worker(), bytes(10)).await.unwrap_err();
        assert!(
            matches!(
                error,
                WorkerError::TooMuchOutput {
                    cap: SMALL_ANSWER,
                    ..
                }
            ),
            "{error:?}"
        );
        assert!(error.stderr().len() <= STDERR_KEPT);
        assert!(error.stderr().starts_with("noise noise noise\n"));
    }

    /// A 64 × 48 PNG and its dimensions, as a probe reads them.
    fn small_png() -> (Vec<u8>, Dimensions) {
        let mut png = Vec::new();
        let mut encoder = png::Encoder::new(&mut png, 64, 48);
        encoder.set_color(png::ColorType::Rgb);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(&[90; 64 * 48 * 3]).unwrap();
        writer.finish().unwrap();
        let dimensions = beacon_media::probe(&png, ImageFormat::Png).unwrap();
        (png, dimensions)
    }

    #[tokio::test]
    async fn a_decode_answer_may_be_as_large_as_its_image_can_come_to_and_no_larger() {
        let (png, dimensions) = small_png();
        let limit = answer_limit(64, 48, 1, png.len() as u64, &IMAGE_VARIANTS);
        assert!(limit < 4 * MIB, "a small image's answer is small: {limit}");
        let png = &png;
        let answer = |bytes: u64| async move {
            let script = Script::new(&format!("exec /usr/bin/head -c {bytes} /dev/zero"));
            let input = Input::Bytes(Bytes::from(png.clone()));
            script
                .worker()
                .process(input, ImageFormat::Png, &dimensions, Duration::from_secs(5))
                .await
        };

        let at_the_limit = answer(limit).await.unwrap_err();
        let over_it = answer(limit + 1).await.unwrap_err();

        assert!(
            matches!(at_the_limit, WorkerError::Malformed { .. }),
            "read whole, then refused as nonsense: {at_the_limit:?}"
        );
        assert!(
            matches!(over_it, WorkerError::TooMuchOutput { cap, .. } if cap == limit),
            "{over_it:?}"
        );
    }
}
