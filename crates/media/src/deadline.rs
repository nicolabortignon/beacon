//! Cooperative cancellation: the pipeline looks at the clock between its steps (between a GIF's
//! frames, and around each resize and encode) and while an image decodes, and stops once the
//! caller's deadline has passed. The JPEG decoder polls the clock itself; the others read the file
//! through a [`Reader`], which cuts it short once the deadline has passed.

use std::cell::Cell;
use std::io::{self, BufRead, Cursor, Read, Seek, SeekFrom};
use std::time::Instant;

use crate::MediaError;

/// Most bytes a decoder gets from one read. The clock is looked at each time the decoder has
/// consumed this many, so it works through less than twice this between two looks; this much of
/// the slowest input to decode, empty deflate blocks that each bring their own Huffman codes,
/// takes about 10 ms in a release build.
const READ_LIMIT: usize = 64 << 10;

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

    /// `bytes` for a decoder to read through the deadline, which is looked at now and then each
    /// time the decoder has consumed another [`READ_LIMIT`] bytes.
    pub(crate) fn reader<'a>(&'a self, bytes: &'a [u8]) -> Reader<'a> {
        let mut reader = Reader {
            input: Cursor::new(bytes),
            deadline: self,
            limit: READ_LIMIT,
            unchecked: 0,
        };
        reader.check();
        reader
    }

    /// Why a decoder reading through [`Deadline::reader`] failed: past the deadline, the reader
    /// cut the file short and the decoder reported that as an error of its own, so it's
    /// [`MediaError::TooSlow`]; otherwise `error`, the file's fault.
    pub(crate) fn too_slow_or(&self, error: MediaError) -> MediaError {
        self.check().err().unwrap_or(error)
    }

    #[cfg(test)]
    pub(crate) fn checks(&self) -> u32 {
        self.checks.get()
    }
}

/// An upload as a decoder reads it: at most [`READ_LIMIT`] bytes at a time, and nothing more once
/// the deadline has passed, so the decoder finds the file cut short and fails (one that makes do
/// with a cut-short file is stopped by the pipeline's next check). The clock is looked at each
/// time the decoder has consumed another [`READ_LIMIT`] bytes, not on every read: WebP's lossless
/// decoder reads a few bytes at a time, several times a pixel, and any work in a read shows in
/// its speed.
///
/// The PNG and GIF decoders, and WebP's lossless one, read as they decode, so they stop soon after
/// the deadline; lossy WebP reads its data first, then decodes for a time bounded by the image's
/// size.
pub(crate) struct Reader<'a> {
    input: Cursor<&'a [u8]>,
    deadline: &'a Deadline,
    /// Most bytes a read hands out: [`READ_LIMIT`], or none once the deadline has passed.
    limit: usize,
    /// Bytes consumed since the clock was last looked at.
    unchecked: usize,
}

impl Reader<'_> {
    /// Looks at the clock, and cuts the file short if the deadline has passed. Kept out of line,
    /// so reads stay cheap.
    #[cold]
    #[inline(never)]
    fn check(&mut self) {
        self.unchecked = 0;
        if self.deadline.check().is_err() {
            self.limit = 0;
        }
    }
}

impl Read for Reader<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let available = self.fill_buf()?;
        let len = available.len().min(buf.len());
        buf[..len].copy_from_slice(&available[..len]);
        self.consume(len);
        Ok(len)
    }
}

impl BufRead for Reader<'_> {
    #[inline]
    fn fill_buf(&mut self) -> io::Result<&[u8]> {
        let limit = self.limit;
        let rest = self.input.fill_buf()?;
        Ok(&rest[..rest.len().min(limit)])
    }

    #[inline]
    fn consume(&mut self, amount: usize) {
        self.input.consume(amount);
        self.unchecked = self.unchecked.saturating_add(amount);
        if self.unchecked >= READ_LIMIT {
            self.check();
        }
    }
}

impl Seek for Reader<'_> {
    fn seek(&mut self, to: SeekFrom) -> io::Result<u64> {
        self.input.seek(to)
    }
}

#[cfg(test)]
mod tests {
    use std::io::ErrorKind;
    use std::time::Duration;

    use super::*;

    #[test]
    fn the_reader_hands_out_the_bytes_a_little_at_a_time() {
        let bytes: Vec<u8> = (0..200_000_u32).map(|i| i as u8).collect();
        let deadline = Deadline::new(Some(Instant::now() + Duration::from_secs(600)));
        let mut reader = deadline.reader(&bytes);
        assert_eq!(reader.fill_buf().unwrap().len(), READ_LIMIT);
        assert_eq!(reader.read(&mut vec![0; 100_000]).unwrap(), READ_LIMIT);
        let mut rest = Vec::new();
        reader.read_to_end(&mut rest).unwrap();
        assert_eq!(rest, bytes[READ_LIMIT..]);
        assert!(reader.fill_buf().unwrap().is_empty());

        // It seeks as a cursor does, as the PNG and WebP decoders expect.
        assert_eq!(reader.seek(SeekFrom::Start(5)).unwrap(), 5);
        let mut four = [0; 4];
        reader.read_exact(&mut four).unwrap();
        assert_eq!(four, [5, 6, 7, 8]);
        assert_eq!(reader.seek(SeekFrom::Current(-2)).unwrap(), 7);
        assert_eq!(reader.stream_position().unwrap(), 7);
        assert_eq!(reader.seek(SeekFrom::End(-1)).unwrap(), 199_999);
        assert!(reader.seek(SeekFrom::Current(-300_000)).is_err());
        assert_eq!(reader.seek(SeekFrom::Start(300_000)).unwrap(), 300_000);
        assert_eq!(reader.read(&mut four).unwrap(), 0);
    }

    #[test]
    fn the_reader_looks_at_the_clock_every_64_kib_however_it_is_read() {
        let bytes = vec![0; 1 << 20];
        let deadline = Deadline::new(Some(Instant::now() + Duration::from_secs(600)));
        let mut reader = deadline.reader(&bytes);
        assert_eq!(deadline.checks(), 1);
        // A byte at a time, as WebP's lossless decoder reads.
        for _ in 0..READ_LIMIT {
            reader.read_exact(&mut [0]).unwrap();
        }
        assert_eq!(deadline.checks(), 2);
        // As much as each read hands out.
        reader.read_exact(&mut vec![0; 3 * READ_LIMIT]).unwrap();
        assert_eq!(deadline.checks(), 5);
    }

    #[test]
    fn the_reader_ends_the_file_once_the_deadline_has_passed() {
        let bytes = [1, 2, 3];
        let passed = Deadline::new(Some(Instant::now()));
        let mut reader = passed.reader(&bytes);
        // A decoder finds the file cut short, and reports that as an error of its own.
        assert!(reader.fill_buf().unwrap().is_empty());
        assert_eq!(
            reader.read_exact(&mut [0; 3]).unwrap_err().kind(),
            ErrorKind::UnexpectedEof
        );
        assert_eq!(
            passed.too_slow_or(MediaError::unreadable("cut short")),
            MediaError::TooSlow
        );

        // Without a deadline it reads to the end, and a decoder's error is the file's fault.
        let open = Deadline::new(None);
        let mut read = Vec::new();
        open.reader(&bytes).read_to_end(&mut read).unwrap();
        assert_eq!(read, bytes);
        assert!(matches!(
            open.too_slow_or(MediaError::unreadable("cut short")),
            MediaError::Unreadable { .. }
        ));
    }
}
