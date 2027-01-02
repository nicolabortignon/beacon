//! Where media bytes live. [`MediaStore`] is the seam the rest of the server uses; [`LocalStore`]
//! keeps everything in one directory (`BEACON_MEDIA_DIR`). An S3-compatible store can implement
//! the same trait later: objects are named by keys, written whole and never changed.
//!
//! Keys are paths of plain segments, such as `3f/0192f3a4-…-a1b2c3d4e53f/full`, made from the
//! media ID (see [`storage_key`]); nothing a client sends ever becomes part of one.

use std::fmt;
use std::future::Future;
use std::io::{self, Write};
use std::ops::Range;
use std::path::{Component, Path, PathBuf};
use std::pin::Pin;
use std::time::{Duration, SystemTime};

use tempfile::NamedTempFile;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncSeekExt};
use uuid::Uuid;

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;
/// Bytes read from the store.
pub type ByteReader = Pin<Box<dyn AsyncRead + Send>>;

/// The prefix a media item's objects are stored under: `{shard}/{id}`, where the shard is the
/// ID's last two hex digits. UUIDv7s begin with the time, so their ends spread items evenly
/// over 256 directories.
pub fn storage_key(id: Uuid) -> String {
    let id = id.hyphenated().to_string();
    format!("{}/{id}", &id[id.len() - 2..])
}

/// Stores media objects: written atomically and whole, read by range, deleted by prefix.
pub trait MediaStore: Send + Sync + fmt::Debug + 'static {
    /// An empty file to spool an upload into, on the same file system as the store, so keeping
    /// it is a rename. It's deleted when dropped, unless stored with [`put_file`].
    ///
    /// [`put_file`]: MediaStore::put_file
    fn spool(&self) -> io::Result<NamedTempFile>;

    /// Stores a spooled file, fully written, as the object `key`.
    fn put_file<'a>(&'a self, key: &'a str, file: NamedTempFile) -> BoxFuture<'a, io::Result<()>>;

    /// Stores `bytes` as the object `key`.
    fn put_bytes<'a>(&'a self, key: &'a str, bytes: Vec<u8>) -> BoxFuture<'a, io::Result<()>>;

    /// The size of the object `key`, or `None` when there's no such object.
    fn size<'a>(&'a self, key: &'a str) -> BoxFuture<'a, io::Result<Option<u64>>>;

    /// Reads `range` of the object `key`, or `None` when there's no such object.
    fn read<'a>(
        &'a self,
        key: &'a str,
        range: Range<u64>,
    ) -> BoxFuture<'a, io::Result<Option<ByteReader>>>;

    /// Stores a copy of the object `from` as `to`, which mustn't exist yet (`AlreadyExists`);
    /// `NotFound` when there's no `from`. Objects are never changed once written, so a store may
    /// share their bytes: [`LocalStore`] links the file, which takes no room, and deleting either
    /// leaves the other whole. Any other store writes the bytes again.
    fn copy<'a>(&'a self, from: &'a str, to: &'a str) -> BoxFuture<'a, io::Result<()>> {
        Box::pin(async move {
            let not_found = || io::Error::new(io::ErrorKind::NotFound, format!("no {from:?}"));
            if self.size(to).await?.is_some() {
                return Err(io::Error::new(
                    io::ErrorKind::AlreadyExists,
                    format!("{to:?} is taken"),
                ));
            }
            let size = self.size(from).await?.ok_or_else(not_found)?;
            let mut reader = self.read(from, 0..size).await?.ok_or_else(not_found)?;
            let mut bytes = Vec::with_capacity(usize::try_from(size).unwrap_or(0));
            reader.read_to_end(&mut bytes).await?;
            self.put_bytes(to, bytes).await
        })
    }

    /// Deletes every object under `prefix`. Deleting what isn't there succeeds.
    fn delete_prefix<'a>(&'a self, prefix: &'a str) -> BoxFuture<'a, io::Result<()>>;

    /// Whether new media can be written now.
    fn check_writable(&self) -> BoxFuture<'_, io::Result<()>>;

    /// Bytes free for new media.
    fn available_space(&self) -> io::Result<u64>;

    /// The size of the volume media is stored on, in bytes, for the Current deployment page.
    /// Stores that can't tell say `Unsupported`.
    fn total_space(&self) -> io::Result<u64> {
        Err(io::ErrorKind::Unsupported.into())
    }

    /// Deletes spooled files older than `age`: uploads cut off by a crash. Returns how many.
    fn remove_stale_spools(&self, age: Duration) -> BoxFuture<'_, io::Result<usize>>;
}

/// Media in a local directory: objects under `objects/`, uploads in progress under `tmp/`.
#[derive(Debug, Clone)]
pub struct LocalStore {
    objects: PathBuf,
    tmp: PathBuf,
}

impl LocalStore {
    /// Opens the store in `root`, creating its directories, and checks that it can be written.
    pub fn open(root: &Path) -> io::Result<Self> {
        let store = Self {
            objects: root.join("objects"),
            tmp: root.join("tmp"),
        };
        std::fs::create_dir_all(&store.objects)?;
        std::fs::create_dir_all(&store.tmp)?;
        store.check_writable_blocking()?;
        Ok(store)
    }

    /// The path of the object `key`. Keys are made by the server, but a key that could leave
    /// the store is refused all the same.
    fn path(&self, key: &str) -> io::Result<PathBuf> {
        let plain = !key.is_empty()
            && key.split('/').all(|segment| {
                !segment.is_empty()
                    && segment != "."
                    && segment != ".."
                    && segment
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
            });
        let path = self.objects.join(key);
        let stays_inside = path
            .strip_prefix(&self.objects)
            .is_ok_and(|rest| rest.components().all(|c| matches!(c, Component::Normal(_))));
        if plain && stays_inside {
            Ok(path)
        } else {
            Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                format!("{key:?} isn't a media key"),
            ))
        }
    }

    /// Moves a complete, synced temporary file to `key`, then syncs the directory so the rename
    /// survives a crash.
    fn persist(&self, key: &str, file: NamedTempFile) -> io::Result<()> {
        let path = self.path(key)?;
        let parent = path.parent().expect("object paths have a parent");
        std::fs::create_dir_all(parent)?;
        file.persist(&path).map_err(|error| error.error)?;
        sync_dir(parent)
    }

    fn check_writable_blocking(&self) -> io::Result<()> {
        for dir in [&self.tmp, &self.objects] {
            let mut probe = tempfile::Builder::new()
                .prefix(".write-check-")
                .tempfile_in(dir)?;
            probe.write_all(b"beacon")?;
            probe.as_file().sync_all()?;
        }
        Ok(())
    }
}

/// Runs blocking file-system work off the async threads.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> io::Result<T> + Send + 'static,
) -> io::Result<T> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(io::Error::other)?
}

#[cfg(unix)]
fn sync_dir(dir: &Path) -> io::Result<()> {
    std::fs::File::open(dir)?.sync_all()
}

#[cfg(not(unix))]
fn sync_dir(_: &Path) -> io::Result<()> {
    Ok(())
}

fn not_found_as_none<T>(result: io::Result<T>) -> io::Result<Option<T>> {
    match result {
        Ok(value) => Ok(Some(value)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

impl MediaStore for LocalStore {
    fn spool(&self) -> io::Result<NamedTempFile> {
        tempfile::Builder::new()
            .prefix("upload-")
            .suffix(".part")
            .tempfile_in(&self.tmp)
    }

    fn put_file<'a>(&'a self, key: &'a str, file: NamedTempFile) -> BoxFuture<'a, io::Result<()>> {
        let store = self.clone();
        let key = key.to_owned();
        Box::pin(blocking(move || {
            file.as_file().sync_all()?;
            store.persist(&key, file)
        }))
    }

    fn put_bytes<'a>(&'a self, key: &'a str, bytes: Vec<u8>) -> BoxFuture<'a, io::Result<()>> {
        let store = self.clone();
        let key = key.to_owned();
        Box::pin(blocking(move || {
            let mut file = NamedTempFile::new_in(&store.tmp)?;
            file.write_all(&bytes)?;
            file.as_file().sync_all()?;
            store.persist(&key, file)
        }))
    }

    fn size<'a>(&'a self, key: &'a str) -> BoxFuture<'a, io::Result<Option<u64>>> {
        Box::pin(async move {
            let path = self.path(key)?;
            let metadata = not_found_as_none(tokio::fs::metadata(path).await)?;
            Ok(metadata.filter(|m| m.is_file()).map(|m| m.len()))
        })
    }

    fn read<'a>(
        &'a self,
        key: &'a str,
        range: Range<u64>,
    ) -> BoxFuture<'a, io::Result<Option<ByteReader>>> {
        Box::pin(async move {
            let path = self.path(key)?;
            let Some(mut file) = not_found_as_none(tokio::fs::File::open(path).await)? else {
                return Ok(None);
            };
            file.seek(io::SeekFrom::Start(range.start)).await?;
            let reader: ByteReader = Box::pin(file.take(range.end.saturating_sub(range.start)));
            Ok(Some(reader))
        })
    }

    /// A hard link: one file under two names, so it takes no room, and deleting either name leaves
    /// the other whole. Objects are never written into once stored (`put_bytes` and `put_file`
    /// rename a new file into place), so neither name can change the other's bytes. A file system
    /// without links gets a copy.
    fn copy<'a>(&'a self, from: &'a str, to: &'a str) -> BoxFuture<'a, io::Result<()>> {
        let store = self.clone();
        let (from, to) = (from.to_owned(), to.to_owned());
        Box::pin(blocking(move || {
            let (source, target) = (store.path(&from)?, store.path(&to)?);
            let parent = target.parent().expect("object paths have a parent");
            std::fs::create_dir_all(parent)?;
            match std::fs::hard_link(&source, &target) {
                Ok(()) => sync_dir(parent),
                Err(error)
                    if matches!(
                        error.kind(),
                        io::ErrorKind::NotFound | io::ErrorKind::AlreadyExists
                    ) =>
                {
                    Err(error)
                }
                Err(error) => {
                    tracing::debug!(%error, "no hard link in the media store, so it's copied");
                    let mut copy = NamedTempFile::new_in(&store.tmp)?;
                    io::copy(&mut std::fs::File::open(&source)?, &mut copy)?;
                    copy.as_file().sync_all()?;
                    // Never over an object that's there already.
                    copy.persist_noclobber(&target)
                        .map_err(|error| error.error)?;
                    sync_dir(parent)
                }
            }
        }))
    }

    fn delete_prefix<'a>(&'a self, prefix: &'a str) -> BoxFuture<'a, io::Result<()>> {
        Box::pin(async move {
            let path = self.path(prefix)?;
            not_found_as_none(tokio::fs::remove_dir_all(path).await).map(drop)
        })
    }

    fn check_writable(&self) -> BoxFuture<'_, io::Result<()>> {
        let store = self.clone();
        Box::pin(blocking(move || store.check_writable_blocking()))
    }

    fn available_space(&self) -> io::Result<u64> {
        let stats = rustix::fs::statvfs(&self.objects)?;
        Ok(stats.f_bavail.saturating_mul(stats.f_frsize))
    }

    fn total_space(&self) -> io::Result<u64> {
        let stats = rustix::fs::statvfs(&self.objects)?;
        Ok(stats.f_blocks.saturating_mul(stats.f_frsize))
    }

    fn remove_stale_spools(&self, age: Duration) -> BoxFuture<'_, io::Result<usize>> {
        let tmp = self.tmp.clone();
        Box::pin(blocking(move || {
            let cutoff = SystemTime::now()
                .checked_sub(age)
                .unwrap_or(SystemTime::UNIX_EPOCH);
            let mut removed = 0;
            for entry in std::fs::read_dir(&tmp)? {
                let entry = entry?;
                let metadata = entry.metadata()?;
                if metadata.is_file() && metadata.modified()? < cutoff {
                    // Another replica may have removed it first.
                    if not_found_as_none(std::fs::remove_file(entry.path()))?.is_some() {
                        removed += 1;
                    }
                }
            }
            Ok(removed)
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn read_all(store: &LocalStore, key: &str, range: Range<u64>) -> Option<Vec<u8>> {
        let mut reader = store.read(key, range).await.unwrap()?;
        let mut bytes = Vec::new();
        reader.read_to_end(&mut bytes).await.unwrap();
        Some(bytes)
    }

    fn store() -> (tempfile::TempDir, LocalStore) {
        let root = tempfile::tempdir().unwrap();
        let store = LocalStore::open(root.path()).unwrap();
        (root, store)
    }

    #[test]
    fn keys_spread_items_by_the_end_of_their_id() {
        let id: Uuid = "0192f3a4-1c2d-7e3f-8a9b-0c1d2e3f4a5b".parse().unwrap();

        assert_eq!(storage_key(id), "5b/0192f3a4-1c2d-7e3f-8a9b-0c1d2e3f4a5b");
    }

    #[tokio::test]
    async fn bytes_are_stored_and_read_back_by_range() {
        let (_root, store) = store();

        store
            .put_bytes("5b/item/full", b"hello world".to_vec())
            .await
            .unwrap();

        assert_eq!(store.size("5b/item/full").await.unwrap(), Some(11));
        assert_eq!(
            read_all(&store, "5b/item/full", 0..11).await.unwrap(),
            b"hello world"
        );
        assert_eq!(
            read_all(&store, "5b/item/full", 6..9).await.unwrap(),
            b"wor"
        );
        assert_eq!(store.size("5b/item/large").await.unwrap(), None);
        assert!(read_all(&store, "5b/item/large", 0..1).await.is_none());
    }

    #[tokio::test]
    async fn spooled_files_are_moved_into_place_and_leave_nothing_behind() {
        let (root, store) = store();
        let mut spooled = store.spool().unwrap();
        spooled.write_all(b"%PDF-1.7").unwrap();

        store.put_file("0a/doc/full", spooled).await.unwrap();

        assert_eq!(
            read_all(&store, "0a/doc/full", 0..8).await.unwrap(),
            b"%PDF-1.7"
        );
        let leftovers = std::fs::read_dir(root.path().join("tmp")).unwrap().count();
        assert_eq!(leftovers, 0, "the spooled file was renamed, not copied");
    }

    #[tokio::test]
    async fn a_spooled_file_that_is_dropped_is_deleted() {
        let (root, store) = store();

        drop(store.spool().unwrap());

        assert_eq!(
            std::fs::read_dir(root.path().join("tmp")).unwrap().count(),
            0
        );
    }

    #[tokio::test]
    async fn deleting_a_prefix_removes_every_variant() {
        let (_root, store) = store();
        for variant in ["full", "large", "thumb"] {
            let key = format!("5b/item/{variant}");
            store.put_bytes(&key, vec![1, 2, 3]).await.unwrap();
        }
        store.put_bytes("5b/other/full", vec![4]).await.unwrap();

        store.delete_prefix("5b/item").await.unwrap();
        store.delete_prefix("5b/item").await.unwrap();

        for variant in ["full", "large", "thumb"] {
            let key = format!("5b/item/{variant}");
            assert_eq!(store.size(&key).await.unwrap(), None, "{key}");
        }
        assert_eq!(store.size("5b/other/full").await.unwrap(), Some(1));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_copy_is_a_link_that_outlives_the_original_and_takes_no_room() {
        use std::os::unix::fs::MetadataExt;

        let (root, store) = store();
        store
            .put_bytes("5b/first/large", b"a photo".to_vec())
            .await
            .unwrap();

        store
            .copy("5b/first/large", "6c/second/large")
            .await
            .unwrap();

        assert_eq!(
            read_all(&store, "6c/second/large", 0..7).await.unwrap(),
            b"a photo"
        );
        let objects = root.path().join("objects");
        let (first, second) = (
            std::fs::metadata(objects.join("5b/first/large")).unwrap(),
            std::fs::metadata(objects.join("6c/second/large")).unwrap(),
        );
        assert_eq!(
            (second.dev(), second.ino(), second.nlink()),
            (first.dev(), first.ino(), 2),
            "one file, two names"
        );
        store.delete_prefix("5b/first").await.unwrap();
        assert_eq!(store.size("5b/first/large").await.unwrap(), None);
        assert_eq!(
            read_all(&store, "6c/second/large", 0..7).await.unwrap(),
            b"a photo",
            "deleting the original leaves the copy whole"
        );
        assert_eq!(
            std::fs::read_dir(root.path().join("tmp")).unwrap().count(),
            0
        );
    }

    #[tokio::test]
    async fn a_copy_of_nothing_fails_and_a_copy_never_replaces_an_object() {
        let (_root, store) = store();
        store.put_bytes("5b/one/large", vec![1]).await.unwrap();
        store.put_bytes("5b/two/large", vec![2]).await.unwrap();

        let missing = store.copy("5b/none/large", "5b/three/large").await;
        let taken = store.copy("5b/one/large", "5b/two/large").await;

        assert_eq!(missing.unwrap_err().kind(), io::ErrorKind::NotFound);
        assert_eq!(taken.unwrap_err().kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(store.size("5b/three/large").await.unwrap(), None);
        assert_eq!(
            read_all(&store, "5b/two/large", 0..1).await.unwrap(),
            [2],
            "kept as it was"
        );
    }

    /// A store of some other kind: only what every store must have, so `copy` is the default.
    #[derive(Debug)]
    struct Plain(LocalStore);

    impl MediaStore for Plain {
        fn spool(&self) -> io::Result<NamedTempFile> {
            self.0.spool()
        }
        fn put_file<'a>(
            &'a self,
            key: &'a str,
            file: NamedTempFile,
        ) -> BoxFuture<'a, io::Result<()>> {
            self.0.put_file(key, file)
        }
        fn put_bytes<'a>(&'a self, key: &'a str, bytes: Vec<u8>) -> BoxFuture<'a, io::Result<()>> {
            self.0.put_bytes(key, bytes)
        }
        fn size<'a>(&'a self, key: &'a str) -> BoxFuture<'a, io::Result<Option<u64>>> {
            self.0.size(key)
        }
        fn read<'a>(
            &'a self,
            key: &'a str,
            range: Range<u64>,
        ) -> BoxFuture<'a, io::Result<Option<ByteReader>>> {
            self.0.read(key, range)
        }
        fn delete_prefix<'a>(&'a self, prefix: &'a str) -> BoxFuture<'a, io::Result<()>> {
            self.0.delete_prefix(prefix)
        }
        fn check_writable(&self) -> BoxFuture<'_, io::Result<()>> {
            self.0.check_writable()
        }
        fn available_space(&self) -> io::Result<u64> {
            self.0.available_space()
        }
        fn remove_stale_spools(&self, age: Duration) -> BoxFuture<'_, io::Result<usize>> {
            self.0.remove_stale_spools(age)
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn any_store_can_copy_by_writing_the_bytes_again() {
        use std::os::unix::fs::MetadataExt;

        let (root, local) = store();
        let store = Plain(local.clone());
        store
            .put_bytes("5b/first/thumb", b"small".to_vec())
            .await
            .unwrap();

        store
            .copy("5b/first/thumb", "6c/second/thumb")
            .await
            .unwrap();
        store.delete_prefix("5b/first").await.unwrap();

        assert_eq!(
            read_all(&local, "6c/second/thumb", 0..5).await.unwrap(),
            b"small"
        );
        let copy = std::fs::metadata(root.path().join("objects/6c/second/thumb")).unwrap();
        assert_eq!(copy.nlink(), 1, "written again, not linked");
        assert!(
            store
                .copy("5b/first/thumb", "7d/third/thumb")
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn keys_never_leave_the_store() {
        let (_root, store) = store();

        for key in [
            "",
            "/etc/passwd",
            "../x",
            "5b/../../x",
            "5b//x",
            "5b/./x",
            "a\\b",
            "a b",
        ] {
            assert!(store.size(key).await.is_err(), "{key:?}");
            assert!(store.put_bytes(key, vec![1]).await.is_err(), "{key:?}");
            assert!(store.delete_prefix(key).await.is_err(), "{key:?}");
            assert!(store.copy(key, "5b/x/large").await.is_err(), "{key:?}");
            assert!(store.copy("5b/x/large", key).await.is_err(), "{key:?}");
        }
    }

    #[tokio::test]
    async fn only_stale_spooled_files_are_removed() {
        let (_root, store) = store();
        let kept = store.spool().unwrap().keep().unwrap().1;

        assert_eq!(
            store
                .remove_stale_spools(Duration::from_secs(3600))
                .await
                .unwrap(),
            0
        );
        assert!(kept.exists());
        assert_eq!(store.remove_stale_spools(Duration::ZERO).await.unwrap(), 1);
        assert!(!kept.exists());
    }

    #[tokio::test]
    async fn a_writable_directory_passes_the_check_and_reports_free_space() {
        let (_root, store) = store();

        store.check_writable().await.unwrap();
        assert!(store.available_space().unwrap() > 0);
    }

    #[cfg(unix)]
    #[test]
    fn opening_fails_where_nothing_can_be_written() {
        use std::os::unix::fs::PermissionsExt;

        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("a-file");
        std::fs::write(&file, b"not a directory").unwrap();
        assert!(LocalStore::open(&file).is_err(), "a file");

        let read_only = root.path().join("read-only");
        std::fs::create_dir_all(read_only.join("objects")).unwrap();
        std::fs::create_dir_all(read_only.join("tmp")).unwrap();
        for dir in [
            &read_only.join("objects"),
            &read_only.join("tmp"),
            &read_only,
        ] {
            std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o555)).unwrap();
        }
        let opened = LocalStore::open(&read_only);
        for dir in [
            &read_only,
            &read_only.join("objects"),
            &read_only.join("tmp"),
        ] {
            std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        assert!(opened.is_err(), "a read-only directory");
    }
}
