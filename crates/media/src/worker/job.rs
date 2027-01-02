//! A job, as the worker's command line: written by the server, read by the worker. The command
//! line comes from the server, so it's trusted, but it's still read strictly: an unknown,
//! repeated or missing option is refused.

use std::ffi::OsString;
use std::time::Duration;

use crate::ImageFormat;

/// What the worker is asked to do.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Operation {
    /// [`probe`](crate::probe): an image's header.
    Probe { format: ImageFormat },
    /// [`process_image`](crate::process_image), with the default [`ImageLimits`](crate::ImageLimits)
    /// and a deadline `deadline` after the worker's limits are in place.
    Image {
        format: ImageFormat,
        deadline: Duration,
    },
    /// [`process_logo`](crate::process_logo), with the default
    /// [`ImageLimits`](crate::ImageLimits) and a deadline, as [`Operation::Image`].
    Logo {
        format: ImageFormat,
        deadline: Duration,
    },
    /// [`process_photo`](crate::process_photo), with the default
    /// [`ImageLimits`](crate::ImageLimits) and a deadline, as [`Operation::Image`].
    Photo {
        format: ImageFormat,
        deadline: Duration,
    },
    /// Reports what the worker sees (its limits, environment, descriptors and directory), reading
    /// no input.
    Check,
}

impl Operation {
    /// The operation's name on the command line.
    pub const fn name(self) -> &'static str {
        match self {
            Self::Probe { .. } => "probe",
            Self::Image { .. } => "image",
            Self::Logo { .. } => "logo",
            Self::Photo { .. } => "photo",
            Self::Check => "check",
        }
    }
}

/// The limits the worker sets on itself before it reads any input. The rest are fixed (see
/// [`super::limits`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Limits {
    /// Bytes of address space (`RLIMIT_AS`). Not enforced on macOS.
    pub address_space: u64,
    /// Seconds of CPU time (`RLIMIT_CPU`): `SIGXCPU` then, and `SIGKILL` a second later.
    pub cpu_seconds: u64,
}

/// One job for one worker process.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Job {
    pub operation: Operation,
    /// The bytes of input on stdin, exactly: fewer is an error, and no more are read.
    pub input_bytes: u64,
    pub limits: Limits,
}

impl Job {
    /// The command-line arguments, after the program's name.
    pub fn to_args(&self) -> Vec<String> {
        let mut args = vec![self.operation.name().to_owned()];
        let mut option = |name: &str, value: String| {
            args.push(format!("--{name}"));
            args.push(value);
        };
        match self.operation {
            Operation::Probe { format } => option("format", format_name(format).to_owned()),
            Operation::Image { format, deadline }
            | Operation::Logo { format, deadline }
            | Operation::Photo { format, deadline } => {
                option("format", format_name(format).to_owned());
                option("deadline-ms", millis(deadline).to_string());
            }
            Operation::Check => {}
        }
        if self.operation != Operation::Check {
            option("input-bytes", self.input_bytes.to_string());
        }
        option("memory-bytes", self.limits.address_space.to_string());
        option("cpu-seconds", self.limits.cpu_seconds.to_string());
        args
    }

    /// Reads the arguments [`Job::to_args`] wrote. Errors say what's wrong, for stderr.
    pub fn parse(args: &[OsString]) -> Result<Self, String> {
        let mut args = args
            .iter()
            .map(|arg| arg.to_str().ok_or_else(|| format!("{arg:?} isn't UTF-8")));
        let name = args.next().transpose()?.ok_or("no operation given")?;
        let mut options = Options::default();
        while let Some(key) = args.next().transpose()? {
            let key = key
                .strip_prefix("--")
                .ok_or_else(|| format!("{key:?} isn't an option"))?;
            let value = args
                .next()
                .transpose()?
                .ok_or_else(|| format!("--{key} has no value"))?;
            options.set(key, value)?;
        }
        let limits = Limits {
            address_space: options.number("memory-bytes")?,
            cpu_seconds: options.number("cpu-seconds")?,
        };
        let (operation, input_bytes) = match name {
            "probe" => (
                Operation::Probe {
                    format: options.format()?,
                },
                options.number("input-bytes")?,
            ),
            "image" => (
                Operation::Image {
                    format: options.format()?,
                    deadline: Duration::from_millis(options.number("deadline-ms")?),
                },
                options.number("input-bytes")?,
            ),
            "logo" => (
                Operation::Logo {
                    format: options.format()?,
                    deadline: Duration::from_millis(options.number("deadline-ms")?),
                },
                options.number("input-bytes")?,
            ),
            "photo" => (
                Operation::Photo {
                    format: options.format()?,
                    deadline: Duration::from_millis(options.number("deadline-ms")?),
                },
                options.number("input-bytes")?,
            ),
            "check" => (Operation::Check, 0),
            other => return Err(format!("unknown operation {other:?}")),
        };
        options.finish()?;
        Ok(Self {
            operation,
            input_bytes,
            limits,
        })
    }
}

/// Options given and not yet used.
#[derive(Default)]
struct Options<'a> {
    given: Vec<(&'a str, &'a str)>,
}

impl<'a> Options<'a> {
    fn set(&mut self, key: &'a str, value: &'a str) -> Result<(), String> {
        if self.given.iter().any(|(given, _)| *given == key) {
            return Err(format!("--{key} is given twice"));
        }
        self.given.push((key, value));
        Ok(())
    }

    fn take(&mut self, key: &str) -> Result<&'a str, String> {
        let at = self
            .given
            .iter()
            .position(|(given, _)| *given == key)
            .ok_or_else(|| format!("--{key} is missing"))?;
        Ok(self.given.remove(at).1)
    }

    /// A whole number in plain decimal digits.
    fn number(&mut self, key: &str) -> Result<u64, String> {
        let value = self.take(key)?;
        if value.is_empty() || !value.bytes().all(|b| b.is_ascii_digit()) {
            return Err(format!("--{key} {value:?} isn't a whole number"));
        }
        value
            .parse()
            .map_err(|_| format!("--{key} {value:?} is too large"))
    }

    fn format(&mut self) -> Result<ImageFormat, String> {
        let value = self.take("format")?;
        parse_format(value).ok_or_else(|| format!("--format {value:?} isn't an image format"))
    }

    /// Refuses options the operation doesn't take.
    fn finish(self) -> Result<(), String> {
        match self.given.first() {
            Some((key, _)) => Err(format!("--{key} isn't an option of this operation")),
            None => Ok(()),
        }
    }
}

const FORMATS: [(ImageFormat, &str); 4] = [
    (ImageFormat::Jpeg, "jpeg"),
    (ImageFormat::Png, "png"),
    (ImageFormat::Gif, "gif"),
    (ImageFormat::WebP, "webp"),
];

fn format_name(format: ImageFormat) -> &'static str {
    FORMATS
        .iter()
        .find(|(known, _)| *known == format)
        .map(|(_, name)| *name)
        .expect("every format has a name")
}

fn parse_format(name: &str) -> Option<ImageFormat> {
    FORMATS
        .iter()
        .find(|(_, known)| *known == name)
        .map(|(format, _)| *format)
}

/// Whole milliseconds, saturating.
fn millis(duration: Duration) -> u64 {
    u64::try_from(duration.as_millis()).unwrap_or(u64::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;

    const LIMITS: Limits = Limits {
        address_space: 256 << 20,
        cpu_seconds: 21,
    };

    fn os(args: &[&str]) -> Vec<OsString> {
        args.iter().map(OsString::from).collect()
    }

    #[test]
    fn every_job_survives_the_command_line() {
        let jobs = [
            Job {
                operation: Operation::Probe {
                    format: ImageFormat::Gif,
                },
                input_bytes: 1 << 20,
                limits: LIMITS,
            },
            Job {
                operation: Operation::Image {
                    format: ImageFormat::WebP,
                    deadline: Duration::from_millis(15_000),
                },
                input_bytes: 123,
                limits: LIMITS,
            },
            Job {
                operation: Operation::Logo {
                    format: ImageFormat::Png,
                    deadline: Duration::from_millis(9_000),
                },
                input_bytes: 4096,
                limits: LIMITS,
            },
            Job {
                operation: Operation::Photo {
                    format: ImageFormat::Jpeg,
                    deadline: Duration::from_millis(15_000),
                },
                input_bytes: 8192,
                limits: LIMITS,
            },
            Job {
                operation: Operation::Check,
                input_bytes: 0,
                limits: LIMITS,
            },
        ];
        for job in jobs {
            let args: Vec<OsString> = job.to_args().into_iter().map(OsString::from).collect();
            assert_eq!(Job::parse(&args), Ok(job), "{args:?}");
        }
        for (format, name) in FORMATS {
            assert_eq!(parse_format(name), Some(format));
        }
    }

    #[test]
    fn the_command_line_is_written_as_documented() {
        let job = Job {
            operation: Operation::Image {
                format: ImageFormat::Jpeg,
                deadline: Duration::from_secs(15),
            },
            input_bytes: 2048,
            limits: LIMITS,
        };
        assert_eq!(
            job.to_args().join(" "),
            "image --format jpeg --deadline-ms 15000 --input-bytes 2048 \
             --memory-bytes 268435456 --cpu-seconds 21"
        );
        let logo = Job {
            operation: Operation::Logo {
                format: ImageFormat::WebP,
                deadline: Duration::from_secs(15),
            },
            ..job
        };
        assert_eq!(
            logo.to_args().join(" "),
            "logo --format webp --deadline-ms 15000 --input-bytes 2048 \
             --memory-bytes 268435456 --cpu-seconds 21"
        );
        let photo = Job {
            operation: Operation::Photo {
                format: ImageFormat::Jpeg,
                deadline: Duration::from_secs(15),
            },
            ..job
        };
        assert_eq!(
            photo.to_args().join(" "),
            "photo --format jpeg --deadline-ms 15000 --input-bytes 2048 \
             --memory-bytes 268435456 --cpu-seconds 21"
        );
    }

    #[test]
    fn bad_command_lines_are_refused() {
        let limits = ["--memory-bytes", "1", "--cpu-seconds", "1"];
        let with = |args: &[&str]| {
            let mut all = args.to_vec();
            all.extend(limits);
            Job::parse(&os(&all))
        };
        assert!(with(&["probe", "--format", "png", "--input-bytes", "9"]).is_ok());
        for (args, why) in [
            (vec!["frobnicate"], "unknown operation \"frobnicate\""),
            (vec!["probe", "--format", "png"], "--input-bytes is missing"),
            (
                vec!["probe", "--format", "bmp", "--input-bytes", "9"],
                "--format \"bmp\" isn't an image format",
            ),
            (
                vec!["probe", "--format", "png", "--input-bytes", "-9"],
                "--input-bytes \"-9\" isn't a whole number",
            ),
            (
                vec!["probe", "--format", "png", "--input-bytes", "+9"],
                "--input-bytes \"+9\" isn't a whole number",
            ),
            (
                vec!["probe", "--format", "png", "--input-bytes", ""],
                "--input-bytes \"\" isn't a whole number",
            ),
            (
                vec![
                    "probe",
                    "--format",
                    "png",
                    "--input-bytes",
                    "99999999999999999999",
                ],
                "--input-bytes \"99999999999999999999\" is too large",
            ),
            (
                vec!["probe", "--format", "png", "--format", "png"],
                "--format is given twice",
            ),
            (
                vec![
                    "probe",
                    "--format",
                    "png",
                    "--input-bytes",
                    "9",
                    "--deadline-ms",
                    "1",
                ],
                "--deadline-ms isn't an option of this operation",
            ),
            (
                vec!["check", "--input-bytes", "9"],
                "--input-bytes isn't an option of this operation",
            ),
            (vec!["probe", "format"], "\"format\" isn't an option"),
            (
                vec!["logo", "--format", "png", "--input-bytes", "9"],
                "--deadline-ms is missing",
            ),
            (
                vec!["photo", "--format", "png", "--input-bytes", "9"],
                "--deadline-ms is missing",
            ),
        ] {
            assert_eq!(with(&args), Err(why.to_owned()), "{args:?}");
        }
        assert_eq!(Job::parse(&[]), Err("no operation given".to_owned()));
        assert_eq!(
            Job::parse(&os(&["probe", "--format"])),
            Err("--format has no value".to_owned())
        );
        assert_eq!(
            Job::parse(&os(&["check", "--memory-bytes", "1"])),
            Err("--cpu-seconds is missing".to_owned())
        );
    }
}
