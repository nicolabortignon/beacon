//! Cooperative cancellation: the pipeline looks at the clock between its steps (between a GIF's
//! frames, and around each resize and encode), and the JPEG decoder as it goes, and stops once the
//! caller's deadline has passed.

use std::cell::Cell;
use std::time::Instant;

use crate::MediaError;

/// When processing must stop, if ever.
pub(crate) struct Deadline {
    at: Option<Instant>,
    /// How many times it was checked, which tests count.
    checks: Cell<u32>,
}

impl Deadline {
    pub(crate) fn new(at: Option<Instant>) -> Self {
        Self {
            at,
            checks: Cell::new(0),
        }
    }

    /// Refuses to go on once the deadline has passed.
    pub(crate) fn check(&self) -> Result<(), MediaError> {
        self.checks.set(self.checks.get().saturating_add(1));
        if self.at.is_some_and(|at| Instant::now() >= at) {
            return Err(MediaError::TooSlow);
        }
        Ok(())
    }

    /// The deadline as a check for zune-jpeg to poll while it decodes, if there is one.
    pub(crate) fn cancel_check(&self) -> Option<impl Fn() -> bool + Send + Sync + 'static> {
        self.at.map(|at| move || Instant::now() >= at)
    }

    #[cfg(test)]
    pub(crate) fn checks(&self) -> u32 {
        self.checks.get()
    }
}
