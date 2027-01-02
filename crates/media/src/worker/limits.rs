//! The limits the worker sets on itself, first thing, before it reads any input, and what it
//! reports of them.
//!
//! They're set here, in the child, with rustix's safe `setrlimit`, rather than by the server in a
//! `pre_exec` hook, which would need `unsafe` code and stop std from spawning with `posix_spawn`.
//! The worker's own code up to its first read is trusted: the limits are against the input.

use std::io;

use rustix::process::{Resource, Rlimit, getrlimit, setrlimit};

use super::job::Limits;
use super::protocol::CheckReport;

/// Descriptors the worker may have open: stdin, stdout, stderr and a few to spare.
pub const OPEN_FILES: u64 = 16;

/// Sets every limit, soft and hard. Each is lowered to at most the current hard limit, so setting
/// it needs no privilege. On Linux every limit must take; on macOS, which doesn't enforce
/// `RLIMIT_AS` and may refuse some values, the address-space and process limits are best effort.
pub(crate) fn apply(limits: &Limits) -> io::Result<()> {
    lower(Resource::Core, 0, 0)?;
    lower(Resource::Fsize, 0, 0)?;
    lower(Resource::Nofile, OPEN_FILES, OPEN_FILES)?;
    // SIGXCPU at the soft limit, SIGKILL a second later.
    let cpu = limits.cpu_seconds.max(1);
    lower(Resource::Cpu, cpu, cpu.saturating_add(1))?;
    let address_space = lower(Resource::As, limits.address_space, limits.address_space);
    // No new processes, and no threads (Linux counts them as processes): the worker has neither.
    let processes = lower(Resource::Nproc, 0, 0);
    if cfg!(target_os = "linux") {
        address_space?;
        processes?;
    }
    #[cfg(target_os = "linux")]
    {
        rustix::thread::set_no_new_privs(true)?;
        // Out of reach of other workers, as the server is out of its own: a worker a decoder bug
        // has taken over can't trace another, read its memory or its `/proc` files.
        rustix::process::set_dumpable_behavior(rustix::process::DumpableBehavior::NotDumpable)?;
    }
    Ok(())
}

/// Lowers `resource` to `soft` and `hard`, or to the current hard limit if that's lower.
fn lower(resource: Resource, soft: u64, hard: u64) -> io::Result<()> {
    let ceiling = getrlimit(resource).maximum;
    let cap = |value: u64| Some(ceiling.map_or(value, |ceiling| value.min(ceiling)));
    setrlimit(
        resource,
        Rlimit {
            current: cap(soft),
            maximum: cap(hard),
        },
    )
    .map_err(io::Error::from)
}

/// What the worker sees: its soft limits, environment, descriptors and directory, and whether its
/// address-space limit holds.
pub(crate) fn report(limits: &Limits) -> CheckReport {
    let soft = |resource| getrlimit(resource).current.unwrap_or(u64::MAX);
    CheckReport {
        address_space: soft(Resource::As),
        cpu_seconds: soft(Resource::Cpu),
        core_bytes: soft(Resource::Core),
        file_bytes: soft(Resource::Fsize),
        open_files: soft(Resource::Nofile),
        processes: soft(Resource::Nproc),
        environment: u32::try_from(std::env::vars_os().count()).unwrap_or(u32::MAX),
        descriptors: descriptors().unwrap_or(u32::MAX),
        working_directory: std::env::current_dir()
            .map(|dir| dir.display().to_string())
            .unwrap_or_default(),
        address_space_enforced: address_space_enforced(limits.address_space),
        ..readable_environments()
    }
}

/// Which other processes' environments it can read through `/proc` (Linux only; macOS has no
/// `/proc`): any of them may hold the server's secrets, as PID 1 does when it's an init process
/// started with the server's environment. What's read is dropped at once.
fn readable_environments() -> CheckReport {
    let mut report = CheckReport::default();
    if !cfg!(target_os = "linux") {
        return report;
    }
    let Ok(entries) = std::fs::read_dir("/proc") else {
        return report;
    };
    let me = std::process::id();
    for entry in entries.flatten() {
        let Some(pid) = entry
            .file_name()
            .to_str()
            .and_then(|name| name.parse::<u32>().ok())
        else {
            continue;
        };
        if pid == me || std::fs::read(format!("/proc/{pid}/environ")).is_err() {
            continue;
        }
        report.readable_environments = report.readable_environments.saturating_add(1);
        report.pid_one_environment_readable |= pid == 1;
        let name = std::fs::read_to_string(format!("/proc/{pid}/comm")).unwrap_or_default();
        let listed = format!("{pid} ({})", name.trim());
        if report.readable_processes.len() + listed.len() + 2 <= super::MAX_TEXT {
            if !report.readable_processes.is_empty() {
                report.readable_processes.push_str(", ");
            }
            report.readable_processes.push_str(&listed);
        }
    }
    report
}

/// Keeps the calling process (the server) out of its workers' reach, before it runs the first:
/// on Linux, it's made not dumpable, so a process of the same user (a worker a decoder bug has
/// taken over) can't read its `/proc` files, the environment with its secrets among them, or
/// trace it. It doesn't stop the server reading its own. Elsewhere it does nothing.
pub fn shield_server() -> io::Result<()> {
    #[cfg(target_os = "linux")]
    rustix::process::set_dumpable_behavior(rustix::process::DumpableBehavior::NotDumpable)?;
    Ok(())
}

/// Whether this process is out of reach of same-user processes: on Linux, not dumpable, as
/// [`shield_server`] leaves it. Always false elsewhere.
pub fn shielded() -> bool {
    #[cfg(target_os = "linux")]
    return rustix::process::dumpable_behavior()
        .is_ok_and(|behavior| behavior == rustix::process::DumpableBehavior::NotDumpable);
    #[cfg(not(target_os = "linux"))]
    false
}

/// On Linux, why the worker won't run if it has descriptors besides stdin, stdout and stderr:
/// something in the server opened one without close-on-exec, and it came along. Nothing
/// elsewhere: macOS's network library leaves a control socket (`com.apple.netsrc`) open that way
/// once a process has looked up a host name, and every child gets it.
pub(crate) fn inherited_descriptors() -> Option<String> {
    if !cfg!(target_os = "linux") {
        return None;
    }
    let open = descriptors()?;
    (open > 3).then(|| {
        format!("{open} descriptors are open, not 3: one came from the server; refusing to run")
    })
}

/// Descriptors open, not counting the one used to list them.
fn descriptors() -> Option<u32> {
    let listed = if cfg!(target_os = "linux") {
        "/proc/self/fd"
    } else {
        "/dev/fd"
    };
    let count = std::fs::read_dir(listed).ok()?.count();
    u32::try_from(count.checked_sub(1)?).ok()
}

/// Whether reserving 64 MiB more than `limit` fails. The reservation is never touched, so where
/// the limit isn't enforced it costs nothing but address space, given back at once.
fn address_space_enforced(limit: u64) -> bool {
    let Some(over) = usize::try_from(limit)
        .ok()
        .and_then(|limit| limit.checked_add(64 << 20))
    else {
        return false;
    };
    Vec::<u8>::new().try_reserve_exact(over).is_err()
}
