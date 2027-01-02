//! CPU use as a percentage, from two readings of CPU time: the time used between them over the
//! time that passed, spread over the cores available.

use std::time::{Duration, Instant};

/// The shortest time between two readings that gives a percentage. Readings closer together
/// than this answer the last percentage, so a burst of requests can't measure over a few
/// milliseconds.
pub const MIN_WINDOW: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Copy)]
struct Mark {
    at: Instant,
    used: Duration,
}

/// Turns readings of CPU time into percentages of the cores available.
#[derive(Debug, Default)]
pub struct CpuGauge {
    last: Option<Mark>,
    percent: Option<f64>,
}

impl CpuGauge {
    /// Records `used` (CPU time so far) read at `at`, and answers the percentage of `cores` used
    /// since the last reading at least [`MIN_WINDOW`] before it: the last answer when the last
    /// reading is more recent than that, and `None` until there are two readings. A reading
    /// whose CPU time went down (a new container, say) starts over.
    pub fn observe(&mut self, at: Instant, used: Duration, cores: Option<f64>) -> Option<f64> {
        let Some(last) = self.last else {
            self.last = Some(Mark { at, used });
            return None;
        };
        if used < last.used {
            self.last = Some(Mark { at, used });
            self.percent = None;
            return None;
        }
        let elapsed = at.saturating_duration_since(last.at);
        if elapsed < MIN_WINDOW {
            return self.percent;
        }
        self.last = Some(Mark { at, used });
        self.percent = cores.filter(|cores| *cores > 0.0).map(|cores| {
            let share = (used - last.used).as_secs_f64() / elapsed.as_secs_f64() / cores;
            (share * 100.0).clamp(0.0, 100.0)
        });
        self.percent
    }

    /// Forgets the readings, as when CPU time can't be read any more.
    pub fn reset(&mut self) {
        *self = Self::default();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SECOND: Duration = Duration::from_secs(1);

    #[test]
    fn two_readings_make_a_percentage_of_the_cores() {
        let start = Instant::now();
        let mut gauge = CpuGauge::default();

        assert_eq!(gauge.observe(start, 10 * SECOND, Some(4.0)), None);
        // 6 s of CPU over 60 s on 4 cores: 2.5%.
        let percent = gauge.observe(start + 60 * SECOND, 16 * SECOND, Some(4.0));
        assert!((percent.unwrap() - 2.5).abs() < 1e-9, "{percent:?}");
        // One busy core of two over the next 10 s: 50%.
        let percent = gauge.observe(start + 70 * SECOND, 26 * SECOND, Some(2.0));
        assert!((percent.unwrap() - 50.0).abs() < 1e-9, "{percent:?}");
    }

    #[test]
    fn readings_too_close_together_answer_the_last_percentage() {
        let start = Instant::now();
        let mut gauge = CpuGauge::default();
        gauge.observe(start, SECOND, Some(1.0));

        assert_eq!(
            gauge.observe(start + SECOND, 2 * SECOND, Some(1.0)),
            None,
            "nothing measured yet"
        );
        let measured = gauge.observe(start + 10 * SECOND, 2 * SECOND, Some(1.0));
        assert!((measured.unwrap() - 10.0).abs() < 1e-9);
        // Two seconds later: the window since the last reading is too short to measure.
        assert_eq!(
            gauge.observe(start + 12 * SECOND, 4 * SECOND, Some(1.0)),
            measured
        );
        // The baseline stayed at 10 s, so the next window covers 10 s to 20 s.
        let next = gauge.observe(start + 20 * SECOND, 4 * SECOND, Some(1.0));
        assert!((next.unwrap() - 20.0).abs() < 1e-9, "{next:?}");
    }

    #[test]
    fn never_more_than_all_of_it_and_nothing_without_cores() {
        let start = Instant::now();
        let mut gauge = CpuGauge::default();
        gauge.observe(start, Duration::ZERO, Some(1.0));
        assert_eq!(
            gauge.observe(start + 10 * SECOND, 30 * SECOND, Some(1.0)),
            Some(100.0)
        );
        assert_eq!(gauge.observe(start + 20 * SECOND, 31 * SECOND, None), None);
    }

    #[test]
    fn cpu_time_going_back_starts_over() {
        let start = Instant::now();
        let mut gauge = CpuGauge::default();
        gauge.observe(start, 100 * SECOND, Some(1.0));
        assert_eq!(gauge.observe(start + 10 * SECOND, SECOND, Some(1.0)), None);
        let percent = gauge.observe(start + 20 * SECOND, 2 * SECOND, Some(1.0));
        assert!((percent.unwrap() - 10.0).abs() < 1e-9);

        gauge.reset();
        assert_eq!(
            gauge.observe(start + 30 * SECOND, 3 * SECOND, Some(1.0)),
            None
        );
    }
}
