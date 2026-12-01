use std::{
    fs::{File, Permissions},
    io::{self, Write},
    path::Path,
};

pub(super) fn write_staged(
    file: &mut File,
    bytes: &[u8],
    permissions: Option<&Permissions>,
) -> io::Result<()> {
    #[cfg(test)]
    faults::write(file, bytes)?;
    #[cfg(not(test))]
    file.write_all(bytes)?;
    if let Some(permissions) = permissions {
        super::apply_save_permissions(file, permissions)?;
    }
    #[cfg(test)]
    faults::before_file_sync()?;
    file.sync_all()
}

pub(super) fn sync_publication(parent: &Path) -> Result<(), String> {
    #[cfg(all(test, unix))]
    faults::before_directory_sync()?;
    crate::local_file_transfer::sync_directory(parent)
}

#[cfg(test)]
pub(super) mod faults {
    use super::*;
    use std::cell::Cell;

    #[derive(Clone, Copy, Debug)]
    pub(in crate::local_files) enum Fault {
        DiskFull,
        Interrupted,
        FileSync,
        #[cfg(unix)]
        DirectorySync,
    }

    thread_local! {
        static NEXT: Cell<Option<Fault>> = const { Cell::new(None) };
    }

    pub(in crate::local_files) fn injecting<T>(fault: Fault, operation: impl FnOnce() -> T) -> T {
        struct Reset;
        impl Drop for Reset {
            fn drop(&mut self) {
                NEXT.set(None);
            }
        }

        assert!(NEXT.replace(Some(fault)).is_none(), "nested save fault");
        let _reset = Reset;
        let result = operation();
        assert!(NEXT.get().is_none(), "save did not reach {fault:?}");
        result
    }

    fn take_if(matches: impl FnOnce(Fault) -> bool) -> Option<Fault> {
        let fault = NEXT.get().filter(|fault| matches(*fault))?;
        NEXT.set(None);
        Some(fault)
    }

    pub(in crate::local_files) fn disk_full() -> io::Error {
        #[cfg(unix)]
        return io::Error::from_raw_os_error(libc::ENOSPC);
        #[cfg(windows)]
        return io::Error::from_raw_os_error(windows::Win32::Foundation::ERROR_DISK_FULL.0 as i32);
        #[cfg(not(any(unix, windows)))]
        io::ErrorKind::StorageFull.into()
    }

    pub(super) fn before_file_sync() -> io::Result<()> {
        if take_if(|fault| matches!(fault, Fault::FileSync)).is_some() {
            return Err(io::Error::other("injected staged file sync failure"));
        }
        Ok(())
    }

    #[cfg(unix)]
    pub(super) fn before_directory_sync() -> Result<(), String> {
        if take_if(|fault| matches!(fault, Fault::DirectorySync)).is_some() {
            return Err("injected publication directory sync failure".into());
        }
        Ok(())
    }

    struct ShortWriter<'a> {
        file: &'a mut File,
        fault: Fault,
        writes: usize,
    }

    impl Write for ShortWriter<'_> {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            self.writes += 1;
            match self.writes {
                1 => self.file.write(&bytes[..1]),
                2 if matches!(self.fault, Fault::DiskFull) => Err(disk_full()),
                2 => Err(io::ErrorKind::Interrupted.into()),
                _ => self.file.write(bytes),
            }
        }

        fn flush(&mut self) -> io::Result<()> {
            self.file.flush()
        }
    }

    pub(super) fn write(file: &mut File, bytes: &[u8]) -> io::Result<()> {
        if let Some(fault) = take_if(|fault| matches!(fault, Fault::DiskFull | Fault::Interrupted))
        {
            assert!(bytes.len() > 1, "short write fixture needs multiple bytes");
            return ShortWriter {
                file,
                fault,
                writes: 0,
            }
            .write_all(bytes);
        }
        file.write_all(bytes)
    }
}
