use cross_library::{
    valid_id, Change, Error, Library, NewDocument, MAX_SOURCE_BYTES, MAX_TITLE_CHARS,
};
use rusqlite::Connection;
use std::{
    fs,
    path::PathBuf,
    sync::{Arc, Barrier},
    thread,
};

fn fixture() -> (tempfile::TempDir, PathBuf) {
    let root = tempfile::tempdir().unwrap();
    let path = root
        .path()
        .canonicalize()
        .unwrap()
        .join("documents.sqlite3");
    (root, path)
}
fn doc(title: &str, source: &str, parent_index: Option<usize>) -> NewDocument {
    NewDocument {
        title: title.to_owned(),
        source: source.to_owned(),
        parent_index,
    }
}
fn save(source: &str) -> Change {
    Change::Save {
        source: source.into(),
    }
}
fn checkpoint(source: &str) -> Change {
    Change::Checkpoint {
        source: source.into(),
    }
}

#[test]
fn recovery_survives_restart_and_only_a_current_save_can_clear_it() {
    let (_temp, path) = fixture();
    let mut first = Library::open(&path).unwrap();
    assert!(first.list().unwrap().is_empty());
    let entry = first.create(None, "  同名.md  ").unwrap();
    assert_eq!(entry.title, "同名.md");
    assert!(valid_id(&entry.id));
    assert_eq!(entry.size, 0);
    let duplicate = first.create(Some(&entry.id), "同名.md").unwrap();
    assert_eq!(duplicate.parent_id.as_ref(), Some(&entry.id));
    assert_ne!(entry.id, duplicate.id);
    let id = &duplicate.id;
    let text = "## 标题\n\n  原文\n";
    let saved = first.write(id, 1, save(text)).unwrap();
    assert_eq!((saved.version, saved.revision), (2, 2));
    let raw = first
        .write(id, saved.version, checkpoint("第二版"))
        .unwrap();
    assert_eq!(
        (raw.version, raw.revision, raw.modified_ms),
        (3, 2, saved.modified_ms)
    );
    assert!(matches!(
        first.write(id, 2, Change::DiscardDraft),
        Err(Error::Changed)
    ));
    drop(first);
    let mut second = Library::open(&path).unwrap();
    let list = second.list().unwrap();
    assert_eq!(list[0], entry);
    assert_eq!(list[1].size, text.len());
    assert!(list[1].has_draft);
    let doc = second.read(id).unwrap();
    assert_eq!(doc.source, text);
    assert_eq!(doc.draft.as_deref(), Some("第二版"));
    assert_eq!(doc.stamp, raw);
    let next = second.write(id, raw.version, save("第二版")).unwrap();
    assert_eq!((next.version, next.revision), (4, 3));
    assert!(!second.entry(id).unwrap().unwrap().has_draft);
    assert_eq!(second.read(id).unwrap().draft, None);
    assert_eq!(second.read(id).unwrap().source, "第二版");
    assert_eq!(second.read(&entry.id).unwrap().source, "");
    second.write(id, 4, checkpoint("new")).unwrap();
    second.write(id, 5, checkpoint("第二版")).unwrap();
    assert_eq!(second.read(id).unwrap().draft, None);
    second.write(id, 6, checkpoint("discard")).unwrap();
    second.write(id, 7, Change::DiscardDraft).unwrap();
    let last = second.read(id).unwrap();
    assert_eq!((last.stamp.version, last.stamp.revision), (8, 3));
    assert_eq!(last.source, "第二版");
    assert_eq!(last.draft, None);
}

#[test]
fn unrelated_or_newer_databases_are_never_migrated() {
    let (_temp, path) = fixture();
    for sql in [
        "CREATE TABLE notes (data TEXT); INSERT INTO notes VALUES ('original');",
        "PRAGMA application_id=1234",
        "PRAGMA user_version = 42",
    ] {
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch(sql).unwrap();
        drop(conn);
        let original = fs::read(&path).unwrap();
        assert!(matches!(Library::open(&path), Err(Error::Invalid(_))));
        assert_eq!(fs::read(&path).unwrap(), original);
        fs::remove_file(&path).unwrap();
    }
    fs::write(&path, "invalid database contents").unwrap();
    assert!(Library::open(&path).is_err());
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        "invalid database contents"
    );
}

#[cfg(unix)]
#[test]
fn database_path_does_not_follow_symlinks() {
    let (_temp, path) = fixture();
    let alias = path.with_extension("link");
    Library::open(&path).unwrap();
    std::os::unix::fs::symlink(&path, &alias).unwrap();
    assert!(Library::open(&alias).is_err());
}

#[test]
fn invalid_roots_and_oversize_entries_do_not_leave_partial_trees() {
    let (_temp, path) = fixture();
    let mut db = Library::open(&path).unwrap();
    for id in [
        "",
        "bad",
        "A12",
        "../data.md",
        &"A".repeat(32),
        &"a".repeat(33),
    ] {
        assert!(!valid_id(id));
        assert!(db.entry(id).unwrap().is_none());
        assert!(matches!(db.read(id), Err(Error::Missing)));
        assert!(matches!(db.create(Some(id), "child"), Err(Error::Missing)));
    }
    assert!(db.insert_batch(None, &[]).is_err());
    for title in [
        "",
        "  ",
        "invalid\nname",
        "invalid\0name",
        &"文".repeat(MAX_TITLE_CHARS + 1),
    ] {
        assert!(db.create(None, title).is_err());
    }
    let excessive = "a".repeat(MAX_SOURCE_BYTES + 1);
    for broken in [
        doc("cycle", "", Some(1)),
        doc("missing", "", Some(2)),
        doc("", "", None),
        doc("binary", "abc\0", None),
        doc("huge", &excessive, Some(0)),
    ] {
        assert!(db
            .insert_batch(None, &[doc("root", "ok", None), broken])
            .is_err());
        assert_eq!(db.list().unwrap().len(), 0);
    }
    let last = db.create(None, &"文".repeat(MAX_TITLE_CHARS)).unwrap();
    assert!(db.write(&last.id, 1, save(&excessive)).is_err());
    assert!(db.write(&last.id, 1, checkpoint(&excessive)).is_err());
    db.write(&last.id, 1, save(&excessive[1..])).unwrap();
    assert_eq!(db.read(&last.id).unwrap().source.len(), MAX_SOURCE_BYTES);
}

#[test]
fn importing_twice_assigns_fresh_ids_and_search_uses_only_committed_text() {
    let (_temp, path) = fixture();
    let mut db = Library::open(&path).unwrap();
    let root = db.create(None, "root").unwrap();
    let tree = [
        doc("First title", "100% _a", None),
        doc("Second", "Übung", Some(0)),
        doc("Third", "三", Some(1)),
        doc("last", "Ending", None),
    ];
    let ids = db.insert_batch(Some(&root.id), &tree).unwrap();
    let others = db.insert_batch(None, &tree).unwrap();
    for (index, id) in ids.iter().enumerate() {
        let parent = tree[index]
            .parent_index
            .map(|i| ids[i].clone())
            .unwrap_or_else(|| root.id.clone());
        assert_eq!(
            db.entry(id).unwrap().unwrap().parent_id.as_ref(),
            Some(&parent)
        );
        assert_eq!(db.read(id).unwrap().source, tree[index].source);
        assert!(!others.contains(id));
    }
    db.write(&ids[1], 1, checkpoint("secret draft")).unwrap();
    assert!(db.search("secret").unwrap().is_empty());
    assert!(db.search("").unwrap().is_empty());
    for (query, index) in [
        (" first ", 0),
        ("%", 0),
        ("_a", 0),
        ("üBUNG", 1),
        ("三", 2),
        ("ending", 3),
    ] {
        assert_eq!(
            db.search(query).unwrap(),
            vec![ids[index].clone(), others[index].clone()]
        );
    }
}

#[test]
fn simultaneous_first_open_and_writers_never_reset_or_overwrite() {
    let (_temp, path) = fixture();
    let gate = Arc::new(Barrier::new(2));
    let open = || {
        let (gate, path) = (gate.clone(), path.clone());
        thread::spawn(move || {
            gate.wait();
            Library::open(&path)
                .unwrap()
                .create(None, "parallel")
                .unwrap()
        })
    };
    let a = open();
    let b = open();
    let id = a.join().unwrap().id;
    let other = b.join().unwrap().id;
    assert_ne!(id, other);
    let db = Library::open(&path).unwrap();
    assert_eq!(db.list().unwrap().len(), 2);
    let write = |text: &'static str| {
        let (gate, path, id) = (gate.clone(), path.clone(), id.clone());
        thread::spawn(move || {
            let mut connection = Library::open(&path).unwrap();
            let version = connection.read(&id).unwrap().stamp.version;
            gate.wait();
            connection.write(&id, version, save(text))
        })
    };
    let a = write("first");
    let b = write("second");
    let results = [a.join().unwrap(), b.join().unwrap()];
    assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
    assert_eq!(
        results
            .iter()
            .filter(|r| matches!(r, Err(Error::Changed)))
            .count(),
        1
    );
    assert_eq!(
        db.read(&id).unwrap().source,
        if results[0].is_ok() {
            "first"
        } else {
            "second"
        }
    );
}

#[test]
fn failed_metadata_publish_rolls_back_the_body_and_keeps_the_recovery_draft() {
    let (_temp, path) = fixture();
    let mut db = Library::open(&path).unwrap();
    let entry = db.create(None, "book").unwrap();
    let id = &entry.id;
    let stamp = db.write(id, 1, checkpoint("recoverable")).unwrap();
    Connection::open(&path)
        .unwrap()
        .execute_batch(
            "CREATE TRIGGER fail_publish BEFORE UPDATE ON documents
         BEGIN SELECT RAISE(ABORT, 'publish failed'); END;",
        )
        .unwrap();
    assert!(matches!(
        db.write(id, stamp.version, save("submitted")),
        Err(Error::Sql(_))
    ));
    let reopened = Library::open(&path).unwrap();
    let doc = reopened.read(id).unwrap();
    assert_eq!(doc.stamp, stamp);
    assert_eq!(doc.source, "");
    assert_eq!(doc.draft.as_deref(), Some("recoverable"));
    assert!(reopened.entry(id).unwrap().unwrap().has_draft);
}

#[test]
fn batch_limits_include_group_titles_and_do_not_change_existing_documents() {
    let (_root, path) = fixture();
    let mut db = Library::open(&path).unwrap();
    let existing = db.create(None, "existing").unwrap();
    let oversized_tree: Vec<_> = (0..=cross_library::MAX_IMPORT_ENTRIES)
        .map(|_| doc("a", "", None))
        .collect();
    assert!(matches!(
        db.insert_batch(None, &oversized_tree),
        Err(Error::Invalid(_))
    ));
    drop(oversized_tree);
    let oversized_sources: Vec<_> = (0..cross_library::MAX_IMPORT_BYTES / MAX_SOURCE_BYTES)
        .map(|_| NewDocument {
            title: "a".into(),
            parent_index: None,
            source: "x".repeat(MAX_SOURCE_BYTES),
        })
        .collect();
    assert!(matches!(
        db.insert_batch(Some(&existing.id), &oversized_sources),
        Err(Error::Invalid(_))
    ));
    assert_eq!(db.list().unwrap(), [existing]);
}
