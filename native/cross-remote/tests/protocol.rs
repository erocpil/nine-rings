use cross_remote::{read_frame, serve, write_frame, Configuration, VERSION};
use serde_json::{json, Value};
use std::{fs, io::Cursor};

fn session(directory: &std::path::Path, read_only: bool, requests: Vec<Value>) -> Vec<Value> {
    let mut input = Vec::new();
    for mut request in requests {
        if request.get("version").is_none() {
            request["version"] = json!(VERSION);
        }
        write_frame(&mut input, &request).unwrap();
    }
    let mut output = Vec::new();
    serve(
        Configuration {
            directory: directory.into(),
            read_only,
        },
        input.as_slice(),
        &mut output,
    )
    .unwrap();
    let mut frames = Cursor::new(output);
    std::iter::from_fn(|| read_frame(&mut frames).unwrap())
        .map(|frame| serde_json::from_slice(&frame).unwrap())
        .collect()
}

#[test]
fn pages_preview_and_version_checked_saves_use_the_same_scoped_tree() {
    let root = tempfile::tempdir().unwrap();
    let document = root.path().join("notes.md");
    fs::write(&document, b"\xEF\xBB\xBFone\r\ntwo\r\n").unwrap();
    fs::write(root.path().join("fixture.png"), b"abcxyz").unwrap();
    for index in 0..220 {
        fs::write(root.path().join(format!("file-{index:03}.txt")), b"").unwrap();
    }
    let replies = session(
        root.path(),
        false,
        vec![
            json!({"version": 999, "action": "hello"}),
            json!({"action": "hello"}),
            json!({"action": "list", "node": "", "offset": 0, "options": {"sort":"name"}}),
            json!({"action": "list", "node": "", "offset": 200, "options": {"sort":"name"}}),
            json!({"action": "preview", "node": "fixture.png", "offset": 3, "length": 3}),
            json!({"action": "read", "node": "notes.md"}),
        ],
    );
    assert_eq!(replies[0]["status"], "error");
    assert_eq!(replies[1]["value"]["readOnly"], false);
    let first = &replies[2]["value"];
    let second = &replies[3]["value"];
    assert_eq!(first["next"], 200);
    assert_eq!(first["nodes"].as_array().unwrap().len(), 200);
    assert_eq!(second["nodes"].as_array().unwrap().len(), 22);
    assert!(second["next"].is_null());
    assert_eq!(replies[4]["value"], json!([120, 121, 122]));
    let snapshot = &replies[5]["value"];
    assert_eq!(snapshot["source"], "one\ntwo\n");
    assert_eq!(snapshot["bom"], true);
    assert_eq!(snapshot["lineEnding"], "crlf");
    let write = json!({"action":"write", "node":"notes.md", "revision":snapshot["revision"],
        "source":"three\nfour\n", "bom":true, "lineEnding":"crlf"});
    let denied = session(root.path(), true, vec![write.clone()]);
    assert_eq!(denied[0]["status"], "error");
    assert_eq!(fs::read(&document).unwrap(), b"\xEF\xBB\xBFone\r\ntwo\r\n");
    let saved = session(root.path(), false, vec![write.clone(), write]);
    assert_eq!(saved[0]["status"], "ok", "{}", saved[0]["message"]);
    assert_eq!(saved[0]["value"]["source"], "three\nfour\n");
    assert_eq!(saved[1]["status"], "error");
    assert!(saved[1]["message"]
        .as_str()
        .unwrap()
        .contains("STALE_REVISION"));
    assert_eq!(
        fs::read(&document).unwrap(),
        b"\xEF\xBB\xBFthree\r\nfour\r\n"
    );
}

#[test]
fn rejects_outside_paths_and_rejects_oversized_or_truncated_frames() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("scope");
    fs::create_dir(&root).unwrap();
    fs::write(fixture.path().join("outside.txt"), "outside").unwrap();
    let requests = vec![
        json!({"action":"read", "node":"../outside.txt"}),
        json!({"action":"read", "node":fixture.path().join("outside.txt")}),
        json!({"action":"list", "node":"..", "offset":0, "options":{}}),
    ];
    assert!(session(&root, false, requests)
        .iter()
        .all(|reply| reply["status"] == "error"));
    assert!(read_frame(&mut u32::MAX.to_be_bytes().as_slice()).is_err());
    assert!(read_frame(&mut &[0, 0, 0, 2, 17][..]).is_err());
    assert!(read_frame(&mut &[1, 0][..]).is_err());
}

#[test]
fn git_review_reads_the_server_repository_inside_the_grant() {
    use std::process::Command;
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().canonicalize().unwrap();
    let repo = root.join("project");
    fs::create_dir(&repo).unwrap();
    let git = |args: &[&str]| {
        let output = Command::new("git")
            .current_dir(&repo)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    };
    git(&["init", "-qb", "main"]);
    git(&["config", "user.name", "Cross Fixture"]);
    git(&["config", "user.email", "fixture@example.invalid"]);
    git(&["config", "commit.gpgsign", "false"]);
    fs::write(repo.join("doc.txt"), "Base text\n").unwrap();
    git(&["add", "doc.txt"]);
    git(&["commit", "-qm", "Base"]);
    fs::write(repo.join("doc.txt"), "Changed text\n").unwrap();
    let index = fs::read(repo.join(".git/index")).unwrap();
    let request = |key: &std::path::Path, query: Value| {
        json!({
            "action":"gitRead", "node":"project/doc.txt", "repositoryKey":key, "query":query,
        })
    };
    let replies = session(
        &root,
        true,
        vec![
            json!({"action":"gitRepository", "node":"project/doc.txt"}),
            json!({"action":"gitRepository", "node":"../outside"}),
            request(&repo, json!({"kind":"status", "full":true})),
            request(
                &repo,
                json!({"kind":"diff", "kindOfDiff":"working", "path":"doc.txt", "oldPath":null, "oid":null}),
            ),
            request(
                &repo,
                json!({"kind":"history", "reference":null, "offset":0, "scopeOnly":true}),
            ),
            request(&root, json!({"kind":"status", "full":true})),
            request(
                &repo,
                json!({"kind":"diff", "kindOfDiff":"working", "path":"../outside", "oldPath":null, "oid":null}),
            ),
            json!({"action":"gitWrite", "node":"project/doc.txt"}),
        ],
    );
    assert_eq!(replies[0]["value"]["repoNode"], "project");
    assert_eq!(replies[0]["value"]["scopePath"], "doc.txt");
    assert_eq!(replies[0]["value"]["indexWrites"], false);
    assert_eq!(replies[1]["status"], "error");
    assert_eq!(
        replies[2]["value"]["value"]["changes"][0]["path"],
        "doc.txt"
    );
    assert!(replies[3]["value"]["value"]["patch"]
        .as_str()
        .unwrap()
        .contains("+Changed text"));
    assert_eq!(
        replies[4]["value"]["value"]["commits"][0]["subject"],
        "Base"
    );
    assert!(replies[5..].iter().all(|reply| reply["status"] == "error"));
    assert_eq!(fs::read(repo.join(".git/index")).unwrap(), index);

    let file = |operation, path| json!({"operation":operation, "path":path, "oldPath":null});
    let prepare = |file: Value| json!({"action":"gitPrepareIndex", "node":"project", "repositoryKey":repo, "file":file});
    let write = |file: Value, expected: Value| json!({"action":"gitWriteIndex", "node":"project", "repositoryKey":repo, "file":file, "expected":expected});
    let stage = file("stage", "doc.txt");
    let unstage = file("unstage", "doc.txt");
    let denied = session(
        &root,
        true,
        vec![prepare(stage.clone()), write(stage.clone(), json!("stale"))],
    );
    assert!(denied.iter().all(|reply| reply["status"] == "error"
        && reply["message"] == "This remote directory is read-only."));
    let reviewed = session(
        &root,
        false,
        vec![
            json!({"action":"gitRepository", "node":"project"}),
            prepare(stage.clone()),
            prepare(file("commit", "doc.txt")),
            prepare(file("stage", "../outside")),
        ],
    );
    assert_eq!(reviewed[0]["value"]["indexWrites"], true);
    assert_eq!(reviewed[1]["status"], "ok");
    assert!(reviewed[2..].iter().all(|reply| reply["status"] == "error"));
    let existing_lock = repo.join(".git/index.lock");
    fs::write(&existing_lock, "another Git process").unwrap();
    let blocked = session(
        &root,
        false,
        vec![write(
            stage.clone(),
            reviewed[1]["value"]["revision"].clone(),
        )],
    );
    assert_eq!(blocked[0]["status"], "error");
    assert_eq!(fs::read(&existing_lock).unwrap(), b"another Git process");
    fs::remove_file(existing_lock).unwrap();
    fs::write(repo.join("doc.txt"), "New revision\n").unwrap();
    let stale = session(
        &root,
        false,
        vec![write(
            stage.clone(),
            reviewed[1]["value"]["revision"].clone(),
        )],
    );
    assert_eq!(stale[0]["status"], "error");
    assert_eq!(fs::read(repo.join(".git/index")).unwrap(), index);
    let reviewed = session(&root, false, vec![prepare(stage.clone())]);
    let staged = session(
        &root,
        false,
        vec![
            write(stage.clone(), reviewed[0]["value"]["revision"].clone()),
            write(stage, reviewed[0]["value"]["revision"].clone()),
            request(
                &repo,
                json!({"kind":"diff", "kindOfDiff":"staged", "path":"doc.txt", "oldPath":null, "oid":null}),
            ),
            prepare(unstage.clone()),
        ],
    );
    assert_eq!(staged[0]["status"], "ok", "{staged:?}");
    assert_eq!(staged[1]["status"], "error");
    assert!(staged[2]["value"]["value"]["patch"]
        .as_str()
        .unwrap()
        .contains("+New revision"));
    let reverted = session(
        &root,
        false,
        vec![
            write(unstage, staged[3]["value"]["revision"].clone()),
            request(&repo, json!({"kind":"status","full":true})),
        ],
    );
    assert_eq!(reverted[0]["status"], "ok", "{reverted:?}");
    assert_eq!(reverted[1]["value"]["value"]["changes"][0]["index"], ".");
    assert_eq!(reverted[1]["value"]["value"]["changes"][0]["working"], "M");
    assert_eq!(fs::read(repo.join("doc.txt")).unwrap(), b"New revision\n");
    assert!(!repo.join(".git/index.lock").exists());
}

#[cfg(unix)]
#[test]
fn remote_link_resolution_is_scoped_and_never_used_for_implicit_reads() {
    use std::os::unix::fs::symlink;

    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("scope");
    fs::create_dir(&root).unwrap();
    fs::write(root.join("inner.txt"), "inner").unwrap();
    fs::write(fixture.path().join("outside.txt"), "outside").unwrap();
    symlink("inner.txt", root.join("safe")).unwrap();
    symlink("../outside.txt", root.join("escape")).unwrap();
    let replies = session(
        &root,
        false,
        vec![
            json!({"action":"resolveLink", "node":"safe"}),
            json!({"action":"resolveLink", "node":"escape"}),
            json!({"action":"read", "node":"safe"}),
            json!({"action":"read", "node":"escape"}),
        ],
    );
    assert_eq!(replies[0]["value"]["id"], "inner.txt");
    assert!(replies[1..].iter().all(|reply| reply["status"] == "error"));
}

#[test]
fn transfer_is_scoped_and_read_only_peers_can_only_send() {
    let root = tempfile::tempdir().unwrap();
    fs::write(root.path().join("data"), [0, 255, 1]).unwrap();
    let transfer = |operation: Value| json!({"action":"transfer","operation":operation});
    let replies = session(
        root.path(),
        true,
        vec![
            transfer(json!({"kind":"inspect","node":"data"})),
            transfer(json!({"kind":"inspect","node":"copy"})),
            transfer(json!({"kind":"inspect","node":"../outside"})),
        ],
    );
    assert_eq!(replies[2]["status"], "error");
    let source = &replies[0]["value"];
    let target = &replies[1]["value"];
    let steps = vec![
        transfer(json!({"kind":"read","node":"data","expected":source,"offset":0})),
        transfer(
            json!({"kind":"begin","node":"copy","expected":target,"source":source["file"],"id":"1"}),
        ),
        transfer(json!({"kind":"append","id":"1","offset":0,"bytes":"AP8B"})),
        transfer(json!({"kind":"publish","id":"1"})),
    ];
    let denied = session(root.path(), true, steps.clone());
    assert_eq!(denied[0]["value"], "AP8B");
    assert!(denied[1..].iter().all(|reply| reply["status"] == "error"));
    assert!(!root.path().join("copy").exists());
    let ok = session(root.path(), false, steps);
    assert_eq!(ok[3]["value"]["file"]["digest"], source["file"]["digest"]);
    assert_eq!(fs::read(root.path().join("copy")).unwrap(), [0, 255, 1]);
}

#[test]
fn negotiated_text_encodings_validate_remote_content_before_publication() {
    use nine_rings_file_host::file_core::{encoded_text_digest, TextEncoding};
    let root = tempfile::tempdir().unwrap();
    let file = root.path().join("text");
    let fixture = [0xd6, 0xd0, 0x0d, 0x0a];
    fs::write(&file, fixture).unwrap();
    let responses = session(
        root.path(),
        false,
        vec![
            json!({"action":"hello"}),
            json!({"action":"read", "node":"text"}),
            json!({"action":"readEncoded","node":"text","encoding":"gb18030"}),
            json!({"action":"readEncoded","node":"../other","encoding":"gb18030"}),
        ],
    );
    assert_eq!(responses[0]["value"]["textEncodings"], true);
    assert_eq!(responses[1]["status"], "error");
    assert_eq!(responses[2]["value"]["source"], "中\n");
    assert_eq!(responses[3]["status"], "error");
    let revision = &responses[2]["value"]["revision"];
    let request = json!({"action":"writeEncoded","node":"text","encoding":"gb18030",
                 "revision":revision,"source":"文\n","bom":false,"lineEnding":"crlf"});
    assert_eq!(
        session(root.path(), true, vec![request.clone()])[0]["status"],
        "error"
    );
    let mut invalid = request.clone();
    invalid["source"] = json!("\u{e5e5}");
    assert_eq!(
        session(root.path(), false, vec![invalid])[0]["status"],
        "error"
    );
    assert_eq!(fs::read(&file).unwrap(), fixture);
    let saved = session(root.path(), false, vec![request.clone(), request]);
    assert_eq!(saved[0]["status"], "ok", "{}", saved[0]["message"]);
    assert_eq!(saved[0]["value"]["encoding"], "gb18030");
    assert_eq!(
        saved[0]["value"]["revision"],
        encoded_text_digest("文\n", TextEncoding::Gb18030, false, "crlf").unwrap()
    );
    assert_eq!(fs::read(&file).unwrap(), [0xce, 0xc4, 0x0d, 0x0a]);
    assert_eq!(saved[1]["status"], "error");
    let legacy: cross_remote::Hello =
        serde_json::from_value(json!({"directory":"/fixture","readOnly":false})).unwrap();
    assert!(!legacy.text_encodings);
}
