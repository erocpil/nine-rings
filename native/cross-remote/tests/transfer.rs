use cross_remote::transfer::{review, Copy, Endpoint, Operation, Receiver};
use nine_rings_file_host::file_core::{
    transfer::{CHUNK, UNKNOWN},
    ScopedDirectory,
};
use serde_json::Value;
use std::fs;
use tempfile::TempDir;

struct Fixture {
    scope: ScopedDirectory,
    _temp: TempDir,
    receiver: Receiver,
    read_only: bool,
    lose_receipt: bool,
    offline: bool,
    publications: usize,
}

impl Fixture {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        Self {
            scope: ScopedDirectory::new(dir.path()).unwrap(),
            _temp: dir,
            receiver: Receiver::default(),
            read_only: false,
            lose_receipt: false,
            offline: false,
            publications: 0,
        }
    }
    fn path(&self) -> std::path::PathBuf {
        self.scope.root().join("笔记.bin")
    }
    fn count(&self) -> usize {
        fs::read_dir(self.scope.root()).unwrap().count()
    }
}

impl Endpoint for Fixture {
    fn send(&mut self, operation: Operation) -> Result<Value, String> {
        let publish = matches!(operation, Operation::Publish { .. });
        let request = serde_json::from_value(serde_json::to_value(operation).unwrap()).unwrap();
        if self.offline && self.publications > 0 {
            return Err("offline".into());
        }
        let result = self.receiver.apply(&self.scope, self.read_only, request)?;
        if publish {
            self.publications += 1;
            if self.lose_receipt {
                return Err(UNKNOWN.into());
            }
        }
        Ok(result)
    }
}

fn copy<'a>(plan: &'a cross_remote::transfer::Plan) -> Copy<'a> {
    Copy {
        id: "job",
        from: "笔记.bin",
        to: "笔记.bin",
        plan,
    }
}

#[test]
fn binary_and_empty_round_trip_and_no_replay_after_lost_reply() {
    for bytes in [vec![], vec![0, 255, 1, 13, 10], vec![17; CHUNK * 2 + 1]] {
        let (mut a, mut b) = (Fixture::new(), Fixture::new());
        a.read_only = true;
        b.lose_receipt = true;
        fs::write(a.path(), &bytes).unwrap();
        let plan = review(&mut a, &mut b, "笔记.bin", "笔记.bin").unwrap();
        let mut progress = Vec::new();
        let receipt = copy(&plan)
            .run(&mut a, &mut b, |n| {
                progress.push(n);
                Ok(())
            })
            .unwrap();
        assert_eq!(progress.last(), Some(&(bytes.len() as u64)));
        assert_eq!(
            receipt.file.unwrap().digest,
            plan.source.file.unwrap().digest
        );
        assert_eq!(b.publications, 1);
        assert_eq!(b.count(), 1);
        assert_eq!(fs::read(b.path()).unwrap(), bytes);
        assert!(review(&mut a, &mut b, "笔记.bin", "笔记.bin").is_err());
    }
}

#[test]
fn missing_receipt_and_disconnection_are_uncertain() {
    let (mut a, mut b) = (Fixture::new(), Fixture::new());
    fs::write(a.path(), b"test").unwrap();
    let plan = review(&mut a, &mut b, "笔记.bin", "笔记.bin").unwrap();
    b.lose_receipt = true;
    b.offline = true;
    assert!(copy(&plan)
        .run(&mut a, &mut b, |_| Ok(()))
        .unwrap_err()
        .starts_with(UNKNOWN));
    assert_eq!(b.publications, 1);
    assert_eq!(fs::read(b.path()).unwrap(), b"test");
}

#[test]
fn cancellation_readonly_replaced_source_and_late_conflicts_do_not_publish() {
    for scenario in 0..5 {
        let (mut a, mut b) = (Fixture::new(), Fixture::new());
        fs::write(a.path(), vec![33; CHUNK + 1]).unwrap();
        let plan = review(&mut a, &mut b, "笔记.bin", "笔记.bin").unwrap();
        let (from, to) = (a.path(), b.path());
        if scenario == 1 {
            b.read_only = true;
        }
        if scenario == 2 {
            fs::write(&from, b"new").unwrap();
        }
        let result = copy(&plan).run(&mut a, &mut b, |n| {
            if n == CHUNK as u64 {
                match scenario {
                    0 => return Err("stop".into()),
                    3 => fs::write(&from, b"other").unwrap(),
                    4 => fs::write(&to, b"other").unwrap(),
                    _ => (),
                }
            }
            Ok(())
        });
        assert!(result.is_err());
        assert_eq!(b.publications, 0);
        assert_eq!(b.count(), usize::from(scenario == 4));
        if scenario == 4 {
            assert_eq!(fs::read(b.path()).unwrap(), b"other");
        }
    }
}

#[test]
fn invalid_chunks_stale_ids_and_disconnect_leave_no_partial_file() {
    let (mut a, mut b) = (Fixture::new(), Fixture::new());
    fs::write(a.path(), b"abc").unwrap();
    let plan = review(&mut a, &mut b, "笔记.bin", "笔记.bin").unwrap();
    let begin = || Operation::Begin {
        id: "a".into(),
        node: "笔记.bin".into(),
        expected: plan.target.clone(),
        source: plan.source.file.clone().unwrap(),
    };
    b.send(begin()).unwrap();
    assert!(b.send(begin()).is_err());
    for (id, offset, bytes) in [
        ("a", 1, "YQ=="),
        ("a", 0, ""),
        ("a", 0, "AAAAAA=="),
        ("b", 0, "YQ=="),
        ("a", 0, "?"),
    ] {
        assert!(b
            .send(Operation::Append {
                id: id.into(),
                offset,
                bytes: bytes.into()
            })
            .is_err());
    }
    assert!(b.send(Operation::Publish { id: "b".into() }).is_err());
    assert!(b.send(Operation::Publish { id: "a".into() }).is_err());
    assert_eq!(b.count(), 0);
    b.send(begin()).unwrap();
    b.send(Operation::Append {
        id: "a".into(),
        offset: 0,
        bytes: "AAAA".into(),
    })
    .unwrap();
    assert!(b.send(Operation::Publish { id: "a".into() }).is_err());
    assert_eq!(b.count(), 0);
    b.send(begin()).unwrap();
    assert_eq!(b.count(), 1);
    b.receiver = Receiver::default();
    assert_eq!(b.count(), 0);
}

#[test]
fn rejected_nodes_and_replaced_parent() {
    let (mut a, mut b) = (Fixture::new(), Fixture::new());
    for invalid in [
        "",
        "/",
        "/file",
        "..",
        "../file",
        "sub/../file",
        "sub//file",
        "a:b",
        "a\\b",
        ".cross-part-test",
    ] {
        assert!(a.inspect(invalid).is_err(), "{invalid}");
    }
    fs::write(a.path(), b"abc").unwrap();
    let dir = b.scope.root().join("sub");
    fs::create_dir(&dir).unwrap();
    let plan = review(&mut a, &mut b, "笔记.bin", "sub/file").unwrap();
    fs::rename(&dir, b.scope.root().join("other")).unwrap();
    fs::create_dir(&dir).unwrap();
    let job = Copy {
        to: "sub/file",
        ..copy(&plan)
    };
    assert!(job.run(&mut a, &mut b, |_| Ok(())).is_err());
    assert!(!dir.join("file").exists());
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(a.path(), b.path()).unwrap();
        assert!(b.inspect("笔记.bin").is_err());
        std::os::unix::fs::symlink(a.scope.root(), dir.join("ref")).unwrap();
        assert!(b.inspect("sub/ref/笔记.bin").is_err());
    }
}
