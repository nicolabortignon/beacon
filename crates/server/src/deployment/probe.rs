//! What the server uses, read from the system: its container's cgroup v2 where there is one, else
//! the server process itself.
//!
//! - **cgroup v2** (`/sys/fs/cgroup`, mounted read-only in every Docker container, and private to
//!   Beacon's): `memory.current` less `memory.stat`'s `inactive_file` (page cache the kernel can
//!   drop, as `docker stats` leaves it out), `memory.max`, `cpu.stat`'s `usage_usec` and
//!   `cpu.max`. These cover the server and its media workers.
//! - **Otherwise** (cgroup v1, a container sharing the host's cgroups, a Mac): the server
//!   process's `VmRSS` from `/proc/self/status` and its CPU time (`CLOCK_PROCESS_CPUTIME_ID`).
//! - **Either way:** the machine's memory (`MemTotal` from `/proc/meminfo`), the process's
//!   resident memory and its thread count (`/proc/self/status`).
//!
//! Anything that can't be read is `None`. The files are tiny and in memory, but reading them is
//! still blocking I/O: call [`Probe::read`] off the async threads.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// What the memory and CPU figures cover.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Scope {
    /// The server's container, from its cgroup: the server and its media workers.
    Container,
    /// The server process alone.
    #[default]
    Process,
}

/// One reading of what the server uses.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct HostReading {
    pub scope: Scope,
    /// Memory in use, in bytes, without page cache the kernel can drop.
    pub memory_used: Option<u64>,
    /// The container's memory limit, in bytes; `None` without one.
    pub memory_limit: Option<u64>,
    /// The machine's memory, in bytes.
    pub machine_memory: Option<u64>,
    /// The server process's resident memory, in bytes.
    pub process_memory: Option<u64>,
    /// CPU time used so far (by the container, or the process).
    pub cpu_time: Option<Duration>,
    /// Cores available: the container's CPU quota, or the cores the process may use.
    pub cpu_cores: Option<f64>,
    /// The server process's threads.
    pub threads: Option<u64>,
}

/// Reads [`HostReading`]s. Tests point it at a directory of made-up files.
#[derive(Debug, Clone)]
pub struct Probe {
    cgroup: PathBuf,
    proc: PathBuf,
    process_cpu: fn() -> Option<Duration>,
    cores: fn() -> Option<f64>,
}

impl Default for Probe {
    fn default() -> Self {
        Self::host()
    }
}

impl Probe {
    /// This machine: `/sys/fs/cgroup` and `/proc`.
    pub fn host() -> Self {
        Self {
            cgroup: PathBuf::from("/sys/fs/cgroup"),
            proc: PathBuf::from("/proc"),
            process_cpu: process_cpu_time,
            cores: available_cores,
        }
    }

    /// Made-up files: `dir/cgroup` as the cgroup, `dir/proc` as `/proc`; no process CPU time and
    /// no core count unless given with [`Probe::with_process_cpu`] and [`Probe::with_cores`].
    pub fn at(dir: &Path) -> Self {
        Self {
            cgroup: dir.join("cgroup"),
            proc: dir.join("proc"),
            process_cpu: || None,
            cores: || None,
        }
    }

    /// Replaces how the process's CPU time is read, used without a cgroup.
    pub fn with_process_cpu(mut self, read: fn() -> Option<Duration>) -> Self {
        self.process_cpu = read;
        self
    }

    /// Replaces how the cores the process may use are counted, used without a CPU quota.
    pub fn with_cores(mut self, count: fn() -> Option<f64>) -> Self {
        self.cores = count;
        self
    }

    /// Reads everything it can. Blocking.
    pub fn read(&self) -> HostReading {
        let status = read(&self.proc.join("self/status"));
        let process_memory = status.as_deref().and_then(|s| status_kib(s, "VmRSS"));
        let threads = status.as_deref().and_then(|s| status_number(s, "Threads"));
        let machine_memory = read(&self.proc.join("meminfo"))
            .as_deref()
            .and_then(|s| status_kib(s, "MemTotal"));
        let cgroup_memory = read(&self.cgroup.join("memory.current"))
            .as_deref()
            .and_then(parse_number);

        let (scope, memory_used, memory_limit) = match cgroup_memory {
            Some(current) => {
                let reclaimable = read(&self.cgroup.join("memory.stat"))
                    .as_deref()
                    .and_then(|s| keyed(s, "inactive_file"))
                    .unwrap_or(0);
                let limit = read(&self.cgroup.join("memory.max"))
                    .as_deref()
                    .and_then(parse_limit)
                    .flatten();
                (
                    Scope::Container,
                    Some(current.saturating_sub(reclaimable)),
                    limit,
                )
            }
            None => (Scope::Process, process_memory, None),
        };

        let cgroup_cpu = match scope {
            Scope::Container => read(&self.cgroup.join("cpu.stat"))
                .as_deref()
                .and_then(|s| keyed(s, "usage_usec"))
                .map(Duration::from_micros),
            Scope::Process => None,
        };
        let cpu_time = cgroup_cpu.or_else(self.process_cpu);
        let quota = match scope {
            Scope::Container => read(&self.cgroup.join("cpu.max"))
                .as_deref()
                .and_then(parse_cpu_max)
                .flatten(),
            Scope::Process => None,
        };
        let cpu_cores = quota.or_else(self.cores);

        HostReading {
            scope,
            memory_used,
            memory_limit,
            machine_memory,
            process_memory,
            cpu_time,
            cpu_cores,
            threads,
        }
    }
}

fn read(path: &Path) -> Option<String> {
    fs::read_to_string(path).ok()
}

/// The CPU time this process has used, on every thread.
fn process_cpu_time() -> Option<Duration> {
    use rustix::time::{ClockId, clock_gettime};
    let time = clock_gettime(ClockId::ProcessCPUTime);
    let seconds = u64::try_from(time.tv_sec).ok()?;
    let nanos = u32::try_from(time.tv_nsec).ok()?;
    Some(Duration::new(seconds, nanos))
}

/// The cores this process may use (its affinity, and its cgroup's quota where Rust reads it).
fn available_cores() -> Option<f64> {
    std::thread::available_parallelism()
        .ok()
        .map(|cores| cores.get() as f64)
}

/// A whole file holding one number, such as `memory.current`.
fn parse_number(text: &str) -> Option<u64> {
    text.trim().parse().ok()
}

/// `memory.max`: a number of bytes, or `max` for no limit (`Some(None)`).
fn parse_limit(text: &str) -> Option<Option<u64>> {
    match text.trim() {
        "max" => Some(None),
        other => other.parse().ok().map(Some),
    }
}

/// `cpu.max`: `<quota> <period>` in microseconds, or `max <period>` for no quota (`Some(None)`).
/// The quota over the period is the number of cores the container may keep busy.
fn parse_cpu_max(text: &str) -> Option<Option<f64>> {
    let mut fields = text.split_whitespace();
    let quota = fields.next()?;
    let period: f64 = fields.next()?.parse().ok().filter(|p: &f64| *p > 0.0)?;
    if quota == "max" {
        return Some(None);
    }
    let quota: f64 = quota.parse().ok().filter(|q: &f64| *q > 0.0)?;
    Some(Some(quota / period))
}

/// A `key value` line's value, as in `memory.stat` and `cpu.stat`.
fn keyed(text: &str, key: &str) -> Option<u64> {
    text.lines().find_map(|line| {
        let mut fields = line.split_whitespace();
        (fields.next()? == key)
            .then(|| fields.next()?.parse().ok())
            .flatten()
    })
}

/// A `Key: value` line's value, as in `/proc/self/status` and `/proc/meminfo`.
fn status_field<'a>(text: &'a str, key: &str) -> Option<&'a str> {
    text.lines().find_map(|line| {
        let (name, value) = line.split_once(':')?;
        (name.trim() == key).then_some(value.trim())
    })
}

/// A `Key: <n> kB` line, in bytes.
fn status_kib(text: &str, key: &str) -> Option<u64> {
    let value = status_field(text, key)?;
    let kib: u64 = value.strip_suffix("kB")?.trim().parse().ok()?;
    kib.checked_mul(1024)
}

/// A `Key: <n>` line.
fn status_number(text: &str, key: &str) -> Option<u64> {
    status_field(text, key)?.parse().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    const STATUS: &str = "Name:\tbeacon-server\nUmask:\t0022\nState:\tS (sleeping)\n\
        VmPeak:\t  300000 kB\nVmRSS:\t   81920 kB\nThreads:\t17\nSigQ:\t0/31557\n";

    #[test]
    fn numbers_and_limits() {
        assert_eq!(parse_number("123456\n"), Some(123_456));
        assert_eq!(parse_number("max\n"), None);
        assert_eq!(parse_limit("max\n"), Some(None));
        assert_eq!(parse_limit("1073741824\n"), Some(Some(1 << 30)));
        assert_eq!(parse_limit("lots"), None);
    }

    #[test]
    fn cpu_quotas_are_cores() {
        assert_eq!(parse_cpu_max("max 100000\n"), Some(None));
        assert_eq!(parse_cpu_max("200000 100000\n"), Some(Some(2.0)));
        assert_eq!(parse_cpu_max("50000 100000"), Some(Some(0.5)));
        assert_eq!(parse_cpu_max("50000 0"), None);
        assert_eq!(parse_cpu_max(""), None);
    }

    #[test]
    fn keyed_lines() {
        let stat = "usage_usec 9000000\nuser_usec 6000000\nsystem_usec 3000000\n";
        assert_eq!(keyed(stat, "usage_usec"), Some(9_000_000));
        assert_eq!(keyed(stat, "usage"), None);
        assert_eq!(
            keyed("file 10\ninactive_file 4\n", "inactive_file"),
            Some(4)
        );
    }

    #[test]
    fn status_lines() {
        assert_eq!(status_kib(STATUS, "VmRSS"), Some(81_920 * 1024));
        assert_eq!(status_number(STATUS, "Threads"), Some(17));
        assert_eq!(status_number(STATUS, "Missing"), None);
        assert_eq!(
            status_kib("MemTotal:        8010000 kB\n", "MemTotal"),
            Some(8_010_000 * 1024)
        );
        // Not in kB: not a size.
        assert_eq!(status_kib(STATUS, "Threads"), None);
    }

    fn write(dir: &Path, name: &str, text: &str) {
        let path = dir.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    #[test]
    fn a_container_reads_its_cgroup() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), "cgroup/memory.current", "300000000\n");
        write(
            dir.path(),
            "cgroup/memory.stat",
            "anon 1\ninactive_file 100000000\n",
        );
        write(dir.path(), "cgroup/memory.max", "1073741824\n");
        write(dir.path(), "cgroup/cpu.stat", "usage_usec 5000000\n");
        write(dir.path(), "cgroup/cpu.max", "150000 100000\n");
        write(dir.path(), "proc/self/status", STATUS);
        write(
            dir.path(),
            "proc/meminfo",
            "MemTotal: 8000000 kB\nMemFree: 1 kB\n",
        );

        let reading = Probe::at(dir.path())
            .with_process_cpu(|| Some(Duration::from_secs(99)))
            .with_cores(|| Some(4.0))
            .read();

        assert_eq!(
            reading,
            HostReading {
                scope: Scope::Container,
                memory_used: Some(200_000_000),
                memory_limit: Some(1 << 30),
                machine_memory: Some(8_000_000 * 1024),
                process_memory: Some(81_920 * 1024),
                cpu_time: Some(Duration::from_secs(5)),
                cpu_cores: Some(1.5),
                threads: Some(17),
            }
        );
    }

    #[test]
    fn a_container_without_limits_counts_the_cores_it_may_use() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), "cgroup/memory.current", "1000\n");
        write(dir.path(), "cgroup/memory.max", "max\n");
        write(dir.path(), "cgroup/cpu.max", "max 100000\n");

        let reading = Probe::at(dir.path()).with_cores(|| Some(4.0)).read();

        assert_eq!(reading.scope, Scope::Container);
        assert_eq!(reading.memory_used, Some(1000));
        assert_eq!(reading.memory_limit, None);
        assert_eq!(reading.cpu_cores, Some(4.0));
        // No cpu.stat: the process's CPU time would stand in, and this probe has none.
        assert_eq!(reading.cpu_time, None);
    }

    #[test]
    fn without_a_cgroup_the_process_is_measured() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), "proc/self/status", STATUS);

        let reading = Probe::at(dir.path())
            .with_process_cpu(|| Some(Duration::from_millis(1500)))
            .with_cores(|| Some(4.0))
            .read();

        assert_eq!(
            reading,
            HostReading {
                scope: Scope::Process,
                memory_used: Some(81_920 * 1024),
                memory_limit: None,
                machine_memory: None,
                process_memory: Some(81_920 * 1024),
                cpu_time: Some(Duration::from_millis(1500)),
                cpu_cores: Some(4.0),
                threads: Some(17),
            }
        );
    }

    #[test]
    fn nothing_readable_is_nothing() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(Probe::at(dir.path()).read(), HostReading::default());
    }

    #[test]
    fn this_process_has_cpu_time_and_cores() {
        assert!(process_cpu_time().is_some());
        assert!(available_cores().is_some_and(|cores| cores >= 1.0));
    }
}
