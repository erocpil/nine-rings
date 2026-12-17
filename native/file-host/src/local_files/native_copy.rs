//! One cancellation token per active main-window invocation. No queued cancels:
//! a delayed or duplicate request must not affect a different copy.
use std::{
    collections::HashMap,
    fs,
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};

#[cfg(target_os = "macos")]
mod macos;
#[cfg(windows)]
mod windows;

pub(super) const CANCELLED: &str = "TRANSFER_CANCELLED: 已停止传输，目标未发布。";

#[derive(Default, Clone)]
pub(super) struct Registry(Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>);

pub(super) struct Ticket {
    registry: Registry,
    id: String,
    cancelled: Arc<AtomicBool>,
}

impl Registry {
    pub(super) fn start(&self, id: String) -> Result<Ticket, String> {
        if uuid::Uuid::parse_str(&id).is_err() {
            return Err("传输编号无效".into());
        }
        let mut jobs = self.0.lock().map_err(|_| "传输状态不可用")?;
        if jobs.contains_key(&id) {
            return Err("传输编号已在使用".into());
        }
        let cancelled = Arc::new(AtomicBool::new(false));
        jobs.insert(id.clone(), cancelled.clone());
        Ok(Ticket {
            registry: self.clone(),
            id,
            cancelled,
        })
    }

    pub(super) fn cancel(&self, id: &str) -> Result<bool, String> {
        let jobs = self.0.lock().map_err(|_| "传输状态不可用")?;
        if let Some(cancelled) = jobs.get(id) {
            cancelled.store(true, Ordering::Relaxed);
            return Ok(true);
        }
        Ok(false)
    }
}

impl Ticket {
    pub(super) fn check(&self) -> Result<(), String> {
        if self.cancelled.load(Ordering::Relaxed) {
            Err(CANCELLED.into())
        } else {
            Ok(())
        }
    }
}

impl Drop for Ticket {
    fn drop(&mut self) {
        self.registry
            .0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&self.id);
    }
}

pub(super) enum Update {
    Started,
    Current(u64, u64),
    Verified(u64),
}

// A callback borrows the observer only for the synchronous native call. Catch
// panics before the ABI boundary, even if the observer is a test fixture.
#[cfg(any(target_os = "macos", windows))]
struct Callback<'a> {
    report: &'a mut dyn FnMut(u64) -> Result<(), String>,
    error: Option<String>,
}
#[cfg(any(target_os = "macos", windows))]
impl Callback<'_> {
    fn update(&mut self, bytes: u64) -> bool {
        if self.error.is_none() {
            self.error =
                std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| (self.report)(bytes)))
                    .unwrap_or_else(|_| Err("复制进度处理失败".into()))
                    .err();
        }
        self.error.is_none()
    }
}

pub(super) fn copy(
    source: &Path,
    target: &Path,
    meta: &fs::Metadata,
    mut report: impl FnMut(u64) -> Result<(), String>,
) -> Result<u64, String> {
    report(0)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        let mut input = fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(source)
            .map_err(|e| e.to_string())?;
        if !crate::file_core::same_digest_identity(
            meta,
            &input.metadata().map_err(|e| e.to_string())?,
        ) {
            return Err("复制前来源文件已变化".into());
        }
        #[cfg(target_os = "macos")]
        if macos::clone_file(&input, target)? {
            return length(target);
        }
        let mut output = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(target)
            .map_err(|e| e.to_string())?;
        #[cfg(target_os = "macos")]
        macos::copy_data(&mut input, &mut output, &mut report)?;
        #[cfg(not(target_os = "macos"))]
        {
            use std::io::Read;
            let mut left = meta.len();
            while left != 0 {
                let n = std::io::copy(
                    &mut (&mut input).take(left.min(4 * 1024 * 1024)),
                    &mut output,
                )
                .map_err(|e| e.to_string())?;
                if n == 0 {
                    break;
                }
                left -= n;
                report(meta.len() - left)?;
            }
        }
    }
    #[cfg(windows)]
    windows::copy(source, target, meta.len(), &mut report)?;
    #[cfg(not(any(unix, windows)))]
    fs::copy(source, target).map_err(|e| e.to_string())?;
    length(target)
}

fn length(path: &Path) -> Result<u64, String> {
    let metadata = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if !metadata.is_file() || crate::file_core::is_link(&metadata) {
        return Err("暂存文件不再是普通文件".into());
    }
    Ok(metadata.len())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{cell::Cell, io, path::PathBuf};

    struct Temp(PathBuf);
    impl Temp {
        fn new() -> Self {
            let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
            fs::create_dir(&root).unwrap();
            Self(root.canonicalize().unwrap())
        }
    }
    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn isolated_tokens_expire_even_if_the_worker_unwinds() {
        let jobs = Registry::default();
        let a = uuid::Uuid::new_v4().to_string();
        let b = uuid::Uuid::new_v4().to_string();
        assert!(jobs.start("".into()).is_err());
        let first = jobs.start(a.clone()).unwrap();
        let other = jobs.start(b.clone()).unwrap();
        assert!(jobs.start(a.clone()).is_err());
        assert!(jobs.cancel(&a).unwrap());
        assert!(jobs.cancel(&a).unwrap());
        assert_eq!(first.check().unwrap_err(), CANCELLED);
        other.check().unwrap();
        let _ = std::panic::catch_unwind(move || {
            let _job = first;
            panic!("worker stopped");
        });
        assert!(!jobs.cancel(&a).unwrap());
        other.check().unwrap();
        drop(other);
        assert!(!jobs.cancel(&b).unwrap());
    }

    #[test]
    fn stop_before_publication_removes_nested_staging_and_keeps_other_entries() {
        let temp = Temp::new();
        let root = &temp.0;
        fs::create_dir(root.join("src")).unwrap();
        fs::create_dir(root.join("to")).unwrap();
        fs::write(root.join("src/file"), b"original").unwrap();
        fs::write(root.join("to/.nine-rings-copy-other"), b"other").unwrap();
        let jobs = Registry::default();
        let id = uuid::Uuid::new_v4().to_string();
        let ticket = jobs.start(id.clone()).unwrap();
        let error = super::super::guarded_transfer_entry_reporting(
            root,
            "src",
            root,
            "to",
            "dst",
            false,
            || Ok(()),
            &|| ticket.check(),
            &mut |_, update| {
                if matches!(update, Update::Verified(8)) {
                    jobs.cancel(&id).unwrap();
                }
            },
        )
        .unwrap_err();
        assert_eq!(error, CANCELLED);
        assert_eq!(fs::read_dir(root.join("to")).unwrap().count(), 1);
        assert_eq!(
            fs::read(root.join("to/.nine-rings-copy-other")).unwrap(),
            b"other"
        );
        assert_eq!(fs::read(root.join("src/file")).unwrap(), b"original");
    }

    #[test]
    fn cross_device_stop_in_hash_does_not_publish_but_late_stop_finishes() {
        for late in [false, true] {
            let temp = Temp::new();
            let source = temp.0.join("src");
            let target = temp.0.join("dst");
            fs::write(&source, vec![5; 256 * 1024]).unwrap();
            let retired = Cell::new(false);
            let published = Cell::new(false);
            let ticks = Cell::new(0);
            let outcome = crate::local_file_transfer::move_checked(
                &source,
                &target,
                || Ok(()),
                |from, to| {
                    if from == source {
                        Err(io::ErrorKind::CrossesDevices.into())
                    } else {
                        fs::rename(from, to)?;
                        published.set(true);
                        Ok(())
                    }
                },
                |from, to| fs::copy(from, to).map(|_| ()).map_err(|e| e.to_string()),
                |_| {
                    retired.set(true);
                    Ok(())
                },
                &|| {
                    ticks.set(ticks.get() + 1);
                    if published.get() || (!late && ticks.get() >= 4) {
                        Err(CANCELLED.into())
                    } else {
                        Ok(())
                    }
                },
            );
            if late {
                outcome.unwrap();
                assert_eq!(fs::read(&target).unwrap(), fs::read(&source).unwrap());
            } else {
                assert_eq!(outcome.unwrap_err(), CANCELLED);
            }
            assert_eq!(retired.get(), late);
            assert_eq!(target.exists(), late);
            assert_eq!(
                fs::read_dir(&temp.0).unwrap().count(),
                if late { 2 } else { 1 }
            );
        }
    }

    #[test]
    fn data_copy_can_stop_inside_one_file_and_does_not_touch_the_source() {
        let temp = Temp::new();
        let src = temp.0.join("src");
        let dst = temp.0.join("dst");
        let data = vec![9; 16 * 1024 * 1024];
        fs::write(&src, &data).unwrap();
        let mut seen = 0;
        let mut report = |n: u64| {
            seen = n;
            if n > 0 {
                Err(CANCELLED.to_owned())
            } else {
                Ok(())
            }
        };
        // Exercise fcopyfile even on APFS where a normal copy is an instant clone.
        #[cfg(target_os = "macos")]
        let result = macos::copy_data(
            &mut fs::File::open(&src).unwrap(),
            &mut fs::File::create_new(&dst).unwrap(),
            &mut report,
        );
        #[cfg(not(target_os = "macos"))]
        let result = copy(&src, &dst, &src.metadata().unwrap(), &mut report);
        assert_eq!(result.unwrap_err(), CANCELLED);
        assert!(seen > 0 && seen <= data.len() as u64);
        assert_eq!(fs::read(&src).unwrap(), data);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn clone_and_data_copy_preserve_extended_attributes() {
        use std::os::{fd::AsRawFd, unix::fs::PermissionsExt};
        let temp = Temp::new();
        let src = temp.0.join("src");
        fs::write(&src, vec![8; 1024 * 1024]).unwrap();
        fs::set_permissions(&src, fs::Permissions::from_mode(0o640)).unwrap();
        let mut input = fs::File::open(&src).unwrap();
        let key = c"org.ninerings.test";
        let value = [1u8, 0, 42];
        assert_eq!(
            unsafe {
                libc::fsetxattr(
                    input.as_raw_fd(),
                    key.as_ptr(),
                    value.as_ptr().cast(),
                    value.len(),
                    0,
                    0,
                )
            },
            0
        );
        for clone in [false, true] {
            let dst = temp.0.join(format!("dst-{clone}"));
            if clone {
                super::super::copy_tree(&src, &dst, 0, &mut 1).unwrap();
            } else {
                let mut bytes = Vec::new();
                macos::copy_data(
                    &mut input,
                    &mut fs::File::create_new(&dst).unwrap(),
                    &mut |n| {
                        bytes.push(n);
                        Ok(())
                    },
                )
                .unwrap();
                assert_eq!(bytes.last(), Some(&1048576));
                assert!(bytes.windows(2).all(|pair| pair[0] <= pair[1]));
            }
            let file = fs::File::open(&dst).unwrap();
            assert_eq!(file.metadata().unwrap().permissions().mode() & 0o777, 0o640);
            assert_eq!(fs::read(&src).unwrap(), fs::read(&dst).unwrap());
            let mut result = [0u8; 3];
            assert_eq!(
                unsafe {
                    libc::fgetxattr(
                        file.as_raw_fd(),
                        key.as_ptr(),
                        result.as_mut_ptr().cast(),
                        result.len(),
                        0,
                        0,
                    )
                },
                3
            );
            assert_eq!(result, value);
        }
    }

    #[cfg(windows)]
    #[test]
    fn windows_copy_includes_named_stream_but_reports_only_primary_bytes() {
        let temp = Temp::new();
        let src = temp.0.join("src");
        let dst = temp.0.join("dst");
        fs::write(&src, b"body").unwrap();
        fs::write(temp.0.join("src:note"), [0u8; 2056]).unwrap();
        let mut last = 0;
        assert_eq!(
            copy(&src, &dst, &src.metadata().unwrap(), |n| {
                assert!(n >= last && n <= 4);
                last = n;
                Ok(())
            })
            .unwrap(),
            4
        );
        assert_eq!(last, 4);
        assert_eq!(fs::read(temp.0.join("dst:note")).unwrap(), vec![0u8; 2056]);
    }
}
