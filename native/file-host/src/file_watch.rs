use notify::{
    event::{ModifyKind, RenameMode},
    Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher,
};
use serde::Serialize;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{mpsc, Arc, Mutex, Weak},
    thread,
    time::Duration,
};
use tauri::{Emitter, EventTarget, WebviewWindow};

const MAX_SUBSCRIPTIONS: usize = 1024;
const EVENT_NAME: &str = "nr:local-files-changed";
const BATCH_DELAY: Duration = Duration::from_millis(150);

// Coalescing keeps the strongest signal, including a queue overflow arriving
// after a directory removal in the same batch.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Change {
    Refresh,
    Rebind,
    Rescan,
}

#[derive(Clone, Serialize)]
struct Notice {
    id: String,
    reset: bool,
    rescan: bool,
}

impl Notice {
    fn new(id: &str, change: Change) -> Self {
        Self {
            id: id.to_owned(),
            reset: change != Change::Refresh,
            rescan: change == Change::Rescan,
        }
    }
}

struct Subscription {
    window: WebviewWindow,
    root: Option<String>,
    subject: Option<(PathBuf, bool)>,
    directories: Vec<PathBuf>,
    pending: Option<Change>,
}

type Routes = Arc<Mutex<HashMap<String, Subscription>>>;
type WatchBackend = Arc<Mutex<Option<Backend>>>;

struct Backend {
    generation: Arc<()>,
    watcher: RecommendedWatcher,
    directories: HashMap<PathBuf, usize>,
}

#[derive(Default)]
pub(crate) struct FileWatches {
    backend: WatchBackend,
    routes: Routes,
}

fn same_path(left: &Path, right: &Path) -> bool {
    if left == right {
        return true;
    }
    // Case-insensitive volumes can report a different casing. Extra wakes on
    // a case-sensitive volume are harmless because the consumer re-reads its path.
    #[cfg(any(target_os = "windows", target_os = "macos"))]
    if let (Some(left), Some(right)) = (left.to_str(), right.to_str()) {
        return left.eq_ignore_ascii_case(right)
            || (!left.is_ascii()
                && !right.is_ascii()
                && left.to_lowercase() == right.to_lowercase());
    }
    false
}

fn classify(
    subject: &Path,
    file: bool,
    directories: &[PathBuf],
    event: &notify::Result<Event>,
) -> Option<Change> {
    let Ok(event) = event else {
        return Some(Change::Rebind);
    };
    if event.need_rescan() {
        return Some(Change::Rescan);
    }
    if event.kind.is_access() {
        return None;
    }
    let mut change = None;
    for path in &event.paths {
        let at_subject = same_path(path, subject);
        let at_parent = subject
            .parent()
            .is_some_and(|parent| same_path(parent, path));
        let coarse = event.kind.is_other() || event.kind == EventKind::Any;
        let watched_path = directories.iter().any(|dir| same_path(dir, path));
        let renamed_from = matches!(
            event.kind,
            EventKind::Modify(ModifyKind::Name(
                RenameMode::From | RenameMode::Both | RenameMode::Any
            ))
        );
        if watched_path && (event.kind.is_remove() || renamed_from) {
            return Some(Change::Rebind);
        }
        if at_subject
            || (!file
                && path
                    .parent()
                    .is_some_and(|parent| same_path(parent, subject)))
            || (at_parent && coarse)
            || (coarse && watched_path)
        {
            change = Some(Change::Refresh);
        }
    }
    if event.paths.is_empty() {
        return Some(Change::Refresh);
    }
    change
}

fn collect_events(
    routes: &Weak<Mutex<HashMap<String, Subscription>>>,
    event: notify::Result<Event>,
) -> bool {
    let Some(routes) = routes.upgrade() else {
        return false;
    };
    let Ok(mut routes) = routes.lock() else {
        return false;
    };
    let mut changed = false;
    for route in routes.values_mut() {
        if route.pending == Some(Change::Rescan) {
            continue;
        }
        let change = match &route.subject {
            Some((subject, file)) => classify(subject, *file, &route.directories, &event),
            None => route
                .directories
                .iter()
                .filter_map(|dir| classify(dir, false, &route.directories, &event))
                .max(),
        };
        if let Some(change) = change {
            route.pending = route.pending.max(Some(change));
            changed = true;
        }
    }
    changed
}

fn deliver(routes: &Routes, backend: &WatchBackend, generation: &Weak<()>) {
    let mut batches = HashMap::<String, (WebviewWindow, Vec<Notice>)>::new();
    {
        let Ok(mut backend) = backend.lock() else {
            return;
        };
        let Some(current) = backend.as_mut() else {
            return;
        };
        if !generation.ptr_eq(&Arc::downgrade(&current.generation)) {
            return;
        }
        let released = {
            let Ok(mut routes) = routes.lock() else {
                return;
            };
            let mut released = Vec::new();
            routes.retain(|id, route| {
                let Some(change) = route.pending.take() else {
                    return true;
                };
                let notice = Notice::new(id, change);
                let reset = notice.reset;
                batches
                    .entry(route.window.label().to_owned())
                    .or_insert_with(|| (route.window.clone(), Vec::new()))
                    .1
                    .push(notice);
                if reset {
                    released.extend(route.directories.iter().cloned());
                }
                !reset
            });
            released
        };
        current.release_paths(released);
        if current.directories.is_empty() {
            *backend = None;
        }
    }
    for (label, (window, notices)) in batches {
        let _ = window.emit_to(EventTarget::webview_window(label), EVENT_NAME, notices);
    }
}

impl Backend {
    fn new(routes: &Routes, backend: &WatchBackend) -> Result<Self, String> {
        let backend = Arc::downgrade(backend);
        let generation = Arc::new(());
        let worker_generation = Arc::downgrade(&generation);
        let input = Arc::downgrade(routes);
        let output = input.clone();
        let (wake, work) = mpsc::sync_channel(1);
        let watcher = notify::recommended_watcher(move |event| {
            if collect_events(&input, event) {
                let _ = wake.try_send(());
            }
        })
        .map_err(|error| error.to_string())?;
        thread::Builder::new()
            .name("local-file-watches".into())
            .spawn(move || {
                while work.recv().is_ok() {
                    thread::sleep(BATCH_DELAY);
                    let _ = work.try_recv();
                    let (Some(routes), Some(backend)) = (output.upgrade(), backend.upgrade())
                    else {
                        break;
                    };
                    deliver(&routes, &backend, &worker_generation);
                }
            })
            .map_err(|error| error.to_string())?;
        Ok(Self {
            generation,
            watcher,
            directories: HashMap::new(),
        })
    }

    fn retain(&mut self, path: &Path) -> Result<(), String> {
        if let Some(count) = self.directories.get_mut(path) {
            *count += 1;
        } else {
            self.watcher
                .watch(path, RecursiveMode::NonRecursive)
                .map_err(|error| error.to_string())?;
            self.directories.insert(path.to_owned(), 1);
        }
        Ok(())
    }

    fn release_paths(&mut self, paths: Vec<PathBuf>) {
        for path in paths {
            self.release(&path);
        }
    }

    fn release(&mut self, path: &Path) {
        if let Some(count) = self.directories.get_mut(path) {
            *count -= 1;
            if *count == 0 {
                self.directories.remove(path);
                let _ = self.watcher.unwatch(path);
            }
        }
    }
}

// Remote updates do not reliably reach local kernel watchers, even when
// registration succeeds. Keep the existing shorter poll on known remote mounts.
#[cfg(any(target_os = "macos", target_os = "linux"))]
pub(crate) fn native_watch_reliable(directory: &Path) -> bool {
    use std::{ffi::CString, mem::MaybeUninit, os::unix::ffi::OsStrExt};
    let Ok(path) = CString::new(directory.as_os_str().as_bytes()) else {
        return false;
    };
    let mut info = MaybeUninit::<libc::statfs>::uninit();
    // statfs initializes the value on success.
    if unsafe { libc::statfs(path.as_ptr(), info.as_mut_ptr()) } != 0 {
        return false;
    }
    let info = unsafe { info.assume_init() };
    #[cfg(target_os = "macos")]
    return info.f_flags & libc::MNT_LOCAL as u32 != 0;
    #[cfg(target_os = "linux")]
    return !matches!(
        info.f_type as u32,
        0x6969       // NFS
        | 0xff534d42 // CIFS
        | 0xfe534d42 // SMB2
        | 0x65735546 // FUSE, including SSHFS
    );
}

#[cfg(target_os = "windows")]
pub(crate) fn native_watch_reliable(directory: &Path) -> bool {
    use std::path::{Component, Prefix};
    use windows::{
        core::PCWSTR,
        Win32::{Storage::FileSystem::GetDriveTypeW, System::WindowsProgramming::DRIVE_REMOTE},
    };
    match directory.components().next() {
        Some(Component::Prefix(prefix)) => match prefix.kind() {
            Prefix::UNC(..) | Prefix::VerbatimUNC(..) => false,
            Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) => {
                let root = [u16::from(letter), u16::from(b':'), u16::from(b'\\'), 0];
                unsafe { GetDriveTypeW(PCWSTR(root.as_ptr())) != DRIVE_REMOTE }
            }
            _ => true,
        },
        _ => false,
    }
}

#[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
pub(crate) fn native_watch_reliable(_: &Path) -> bool {
    true
}

impl FileWatches {
    pub(crate) fn subscribe(
        &self,
        window: WebviewWindow,
        id: String,
        root: Option<(String, &Path)>,
        subject: PathBuf,
        file: bool,
    ) -> Result<(), String> {
        let directory = if file {
            subject.parent().ok_or("文件没有可监听目录")?.to_owned()
        } else {
            subject.clone()
        };
        let (root_id, boundary) = root.map_or((None, None), |(id, path)| (Some(id), Some(path)));
        self.add(
            window,
            id,
            root_id,
            Some((subject, file)),
            vec![directory],
            boundary,
        )
    }

    pub(crate) fn subscribe_directories(
        &self,
        window: WebviewWindow,
        id: String,
        root: String,
        directories: Vec<PathBuf>,
    ) -> Result<(), String> {
        self.add(window, id, Some(root), None, directories, None)
    }

    fn add(
        &self,
        window: WebviewWindow,
        id: String,
        root: Option<String>,
        subject: Option<(PathBuf, bool)>,
        paths: Vec<PathBuf>,
        parent_boundary: Option<&Path>,
    ) -> Result<(), String> {
        if uuid::Uuid::parse_str(&id).is_err() {
            return Err("无效的文件监听标识".into());
        }
        let mut backend = self.backend.lock().map_err(|_| "文件监听不可用")?;
        {
            let routes = self.routes.lock().map_err(|_| "文件监听不可用")?;
            if routes.len() >= MAX_SUBSCRIPTIONS || routes.contains_key(&id) {
                return Err("文件监听数量已达上限或标识已存在".into());
            }
        }
        if backend.is_none() {
            *backend = Some(Backend::new(&self.routes, &self.backend)?);
        }
        let current = backend.as_mut().expect("watcher initialized");
        let mut directories = Vec::with_capacity(paths.len());
        for path in paths {
            if let Err(error) = current.retain(&path) {
                current.release_paths(directories);
                if current.directories.is_empty() {
                    *backend = None;
                }
                return Err(error);
            }
            directories.push(path);
        }
        // Detect rename/removal of a displayed directory even on backends that
        // only report changes inside the watched path. Never watch above a grant.
        if let Some(root_path) = parent_boundary {
            if let Some(parent) = directories
                .first()
                .and_then(|dir| dir.parent())
                .filter(|path| path.starts_with(root_path))
            {
                if current.retain(parent).is_ok() {
                    directories.push(parent.to_owned());
                }
            }
        }
        // The subscriber revalidates its snapshot after this registration.
        self.routes.lock().map_err(|_| "文件监听不可用")?.insert(
            id,
            Subscription {
                window,
                root,
                subject,
                directories,
                pending: None,
            },
        );
        Ok(())
    }

    fn remove(&self, matches: impl Fn(&str, &Subscription) -> bool) {
        let Ok(mut backend) = self.backend.lock() else {
            return;
        };
        if let Some(current) = backend.as_mut() {
            // Do not hold the route lock across backend calls. Some backends
            // synchronously wait for a worker which can be handling an event.
            let released = {
                let Ok(mut routes) = self.routes.lock() else {
                    return;
                };
                let mut released = Vec::new();
                routes.retain(|id, route| {
                    if !matches(id, route) {
                        return true;
                    }
                    released.extend(route.directories.iter().cloned());
                    false
                });
                released
            };
            current.release_paths(released);
            if current.directories.is_empty() {
                *backend = None;
            }
        }
    }

    pub(crate) fn unsubscribe(&self, window: &str, id: &str) {
        self.remove(|key, route| key == id && route.window.label() == window);
    }

    pub(crate) fn release_root(&self, root: &str) {
        self.remove(|_, route| route.root.as_deref() == Some(root));
    }

    pub(crate) fn release_window(&self, window: &str) {
        self.remove(|_, route| route.window.label() == window);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::event::{AccessKind, CreateKind, Flag, RemoveKind};
    use std::fs;

    #[test]
    fn invalidates_only_the_affected_directory_or_open_file() {
        let base = PathBuf::from("root");
        let docs = base.join("docs");
        let sibling = base.join("other");
        let target = docs.join("notes.txt");
        let temporary = docs.join(".tmp");
        let paths = [docs.clone(), base];
        let created =
            Event::new(EventKind::Create(CreateKind::File)).add_path(docs.join("new.txt"));
        let deep =
            Event::new(EventKind::Create(CreateKind::File)).add_path(docs.join("deep/new.txt"));
        let removed = Event::new(EventKind::Remove(RemoveKind::Folder)).add_path(docs.clone());
        let read = Event::new(EventKind::Access(AccessKind::Any)).add_path(target.clone());
        let atomic_save = Event::new(EventKind::Modify(ModifyKind::Name(RenameMode::Both)))
            .add_path(temporary)
            .add_path(target.clone());

        assert_eq!(
            classify(&docs, false, &paths, &Ok(created.clone())),
            Some(Change::Refresh)
        );
        assert_eq!(
            classify(&sibling, false, &paths, &Ok(created.clone())),
            None
        );
        assert_eq!(classify(&target, true, &paths, &Ok(created)), None);
        assert_eq!(classify(&docs, false, &paths, &Ok(deep)), None);
        assert_eq!(classify(&target, true, &paths, &Ok(read)), None);
        assert_eq!(
            classify(&target, true, &paths, &Ok(atomic_save)),
            Some(Change::Refresh)
        );
        assert_eq!(
            classify(&target, true, &paths, &Ok(removed.clone())),
            Some(Change::Rebind)
        );
        assert_eq!(
            classify(&docs, false, &paths, &Ok(removed)),
            Some(Change::Rebind)
        );
        assert_eq!(
            classify(
                &target,
                true,
                &paths,
                &Ok(Event::new(EventKind::Any).set_flag(Flag::Rescan))
            ),
            Some(Change::Rescan)
        );
        assert_eq!(
            classify(
                &target,
                true,
                &paths,
                &Err(notify::Error::generic("lost watcher"))
            ),
            Some(Change::Rebind)
        );
    }

    #[test]
    fn rescan_wins_over_removal_and_keeps_the_reset_contract() {
        for events in [
            [Change::Refresh, Change::Rebind, Change::Rescan],
            [Change::Rescan, Change::Rebind, Change::Refresh],
        ] {
            let notice = Notice::new("opaque", events.into_iter().max().unwrap());
            assert_eq!(
                serde_json::to_value(notice).unwrap(),
                serde_json::json!({"id":"opaque","reset":true,"rescan":true})
            );
        }
        assert!(!Notice::new("id", Change::Refresh).reset);
        let removed = Notice::new("id", Change::Rebind);
        assert!(removed.reset && !removed.rescan);
    }

    struct Fixture(PathBuf);
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn local_backend_reports_external_create_and_atomic_replacement() {
        let path = std::env::temp_dir().join(format!("nr-watch-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        let fixture = Fixture(fs::canonicalize(path).unwrap());
        let dir = &fixture.0;
        let target = dir.join("notes.txt");
        let temp = dir.join(".replacement.txt");
        fs::write(&target, b"old").unwrap();
        fs::write(&temp, b"new").unwrap();
        let now = std::time::Instant::now();
        let (notifications, output) = mpsc::channel();
        let observed_dir = dir.clone();
        let observed_target = target.clone();
        let observed_added = dir.join("added.txt");
        let mut watcher = notify::recommended_watcher(move |event: notify::Result<Event>| {
            let paths = std::slice::from_ref(&observed_dir);
            if matches!(&event, Ok(event) if event.paths.iter().any(|path| same_path(path, &observed_added)))
                && classify(&observed_dir, false, paths, &event) == Some(Change::Refresh)
            {
                let _ = notifications.send((false, now.elapsed()));
            }
            if matches!(&event, Ok(event) if event.paths.iter().any(|path| same_path(path, &observed_target)))
                && classify(&observed_target, true, paths, &event) == Some(Change::Refresh)
            {
                let _ = notifications.send((true, now.elapsed()));
            }
        }).unwrap();
        watcher.watch(dir, RecursiveMode::NonRecursive).unwrap();
        // FSEvents can still deliver setup writes for notes.txt. Match each
        // operation by its own path and time, never by queue position.
        let wait_for = |file, since| {
            let deadline = std::time::Instant::now() + Duration::from_secs(5);
            loop {
                let (target_file, received) = output
                    .recv_timeout(deadline.saturating_duration_since(std::time::Instant::now()))
                    .unwrap();
                if target_file == file && received >= since {
                    break received;
                }
            }
        };
        let created_at = now.elapsed();
        fs::write(dir.join("added.txt"), "added").unwrap();
        let created = wait_for(false, created_at);
        assert_eq!(fs::read(dir.join("added.txt")).unwrap(), b"added");
        let renamed_at = now.elapsed();
        fs::rename(&temp, &target).unwrap();
        let replaced = wait_for(true, renamed_at);
        assert_eq!(fs::read(target).unwrap(), b"new");
        println!(
            "native create {:?}, atomic replacement {:?}",
            created - created_at,
            replaced - renamed_at
        );
    }

    #[test]
    fn backend_reference_counts_the_same_directory() {
        let watches = FileWatches::default();
        let mut backend = Backend::new(&watches.routes, &watches.backend).unwrap();
        let path = fs::canonicalize(std::env::temp_dir()).unwrap();
        backend.retain(&path).unwrap();
        backend.retain(&path).unwrap();
        assert_eq!(backend.directories.get(&path), Some(&2));
        backend.release(&path);
        assert_eq!(backend.directories.get(&path), Some(&1));
        backend.release(&path);
        assert!(backend.directories.is_empty());
    }
}
