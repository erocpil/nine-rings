//! Bounded, read-only Git queries. Window grants and presentation belong to the host.
mod comparison;
mod conflict;
mod initialize;
mod process;
mod repository;
mod upstream;
mod workspace;

pub use initialize::{initialization_available, initialize};
pub use repository::{Repository, RepositoryInfo};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    ffi::OsString,
    path::Path,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
pub use workspace::{
    list_branches, list_stashes, prepare, write, write_index, write_reported, LocalBranch,
    StashEntry, WorkspaceAction, WorkspacePlan, WorkspaceResult,
};

const STATUS_LIMIT: usize = 2 * 1024 * 1024;
const PATCH_PREVIEW_LIMIT: usize = 256 * 1024;
const PATCH_EXPANDED_LIMIT: usize = 1024 * 1024;
const HISTORY_PAGE: usize = 40;
const HISTORY_MAX_OFFSET: usize = 100_000;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Query {
    Status {
        full: bool,
        #[serde(default)]
        refresh: bool,
    },
    History {
        reference: Option<String>,
        offset: usize,
        #[serde(alias = "fileOnly")]
        scope_only: bool,
        #[serde(default)]
        search: Option<HistorySearch>,
        #[serde(default)]
        graph: bool,
    },
    HistoryCount {
        anchor: String,
        #[serde(alias = "fileOnly")]
        scope_only: bool,
        #[serde(default)]
        search: Option<HistorySearch>,
    },
    HistoryTip {
        reference: Option<HistoryReference>,
    },
    Commit {
        oid: String,
        #[serde(default)]
        parent: Option<String>,
    },
    Diff {
        kind_of_diff: DiffKind,
        path: String,
        old_path: Option<String>,
        oid: Option<String>,
        #[serde(default)]
        parent: Option<String>,
        #[serde(default)]
        expanded: bool,
    },
    Compare {
        before: RevisionFile,
        after: RevisionFile,
    },
    CompareRefs,
    CompareTrees {
        left: String,
        right: String,
    },
    CompareCommits {
        left: String,
        right: String,
        right_side: bool,
        offset: usize,
    },
    ComparePatch {
        left: String,
        right: String,
        path: String,
        old_path: Option<String>,
        expanded: bool,
    },
    Blame {
        line: usize,
        revision: String,
    },
    LineChanges {
        revision: String,
    },
    Conflict {
        path: String,
    },
}
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct RevisionFile {
    oid: String,
    path: String,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct HistoryReference {
    name: String,
    #[serde(default)]
    tag: bool,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistorySearch {
    field: HistorySearchField,
    term: String,
    since: Option<String>,
    until: Option<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum HistorySearchField {
    Message,
    Author,
    Id,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum DiffKind {
    Staged,
    Working,
    Untracked,
    Commit,
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", content = "value", rename_all = "camelCase")]
pub enum ResultData {
    Status(Status),
    History(History),
    HistoryCount(Option<usize>),
    HistoryTip(Option<HistoryTip>),
    Commit(Vec<Change>),
    Diff(Diff),
    Compare(RevisionComparison),
    CompareRefs(comparison::Endpoints),
    CompareTrees(comparison::Trees),
    CompareCommits(Vec<Commit>),
    ComparePatch(Diff),
    Blame(Option<Commit>),
    LineChanges(Vec<LineChange>),
    Conflict(conflict::ConflictVersions),
}

#[derive(Debug, Serialize)]
pub struct LineChange {
    start: usize,
    end: usize,
    kind: &'static str,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    branch: Option<String>,
    head: Option<String>,
    upstream: Option<String>,
    ahead: u32,
    behind: u32,
    changes: Vec<Change>,
    #[serde(skip_serializing_if = "Option::is_none")]
    merge: Option<workspace::MergeState>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    path: String,
    old_path: Option<String>,
    index: char,
    working: char,
    conflict: bool,
    addressable: bool,
}
impl Change {
    fn new(path: &[u8], old: Option<&[u8]>, index: char, working: char, conflict: bool) -> Self {
        let valid =
            |path: &[u8]| std::str::from_utf8(path).is_ok_and(|path| !path.contains(['\\', ':']));
        Self {
            path: String::from_utf8_lossy(path).into_owned(),
            old_path: old.map(|path| String::from_utf8_lossy(path).into_owned()),
            index,
            working,
            conflict,
            addressable: valid(path) && old.is_none_or(valid),
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct History {
    commits: Vec<Commit>,
    references: Vec<Reference>,
    next_offset: Option<usize>,
    total_commits: Option<usize>,
    anchor: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    head_branch: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct HistoryTip {
    oid: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    branch: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct Commit {
    oid: String,
    short: String,
    author: String,
    date: String,
    subject: String,
    parents: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    graph: Option<Vec<String>>,
    #[serde(rename = "filePath", skip_serializing_if = "Option::is_none")]
    file_path: Option<String>,
}

#[derive(Debug, Serialize)]
struct Reference {
    oid: String,
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    tag: Option<bool>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Diff {
    patch: String,
    text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    summary: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    limit_bytes: Option<usize>,
}

#[derive(Debug, Serialize)]
pub struct RevisionComparison {
    before: Option<String>,
    after: Option<String>,
    summary: Option<String>,
}

type CachedStatus = Arc<Mutex<Option<(Instant, Status)>>>;
#[derive(Default)]
pub struct Reader {
    status: Mutex<HashMap<(Repository, bool), CachedStatus>>,
}

impl Reader {
    pub fn read(
        &self,
        repo: &Repository,
        scope: &Path,
        query: Query,
    ) -> Result<ResultData, String> {
        let git = process::executable(&repo.worktree)?;
        if let Query::Status { full, refresh } = query {
            return self
                .status(repo, &git, full, refresh)
                .map(ResultData::Status);
        }
        repo.check_configuration(&git)?;
        match query {
            Query::History {
                reference,
                offset,
                scope_only,
                search,
                graph,
            } => {
                let (anchor, head_branch) = match reference {
                    Some(anchor) => (Some(anchor), None),
                    None => (current_head(repo, &git)?, Some(current_branch(repo, &git)?)),
                };
                let path = history_path(repo, scope, scope_only)?;
                if graph && (path.is_some() || search.is_some()) {
                    return Err("Commit graph requires an unfiltered repository history.".into());
                }
                let mut page = if graph {
                    graph_history(repo, &git, anchor, offset)?
                } else {
                    history(repo, &git, anchor, offset, path.as_ref(), search.as_ref())?
                };
                page.head_branch = head_branch;
                Ok(ResultData::History(page))
            }
            Query::HistoryCount {
                anchor,
                scope_only,
                search,
            } => {
                let path = history_path(repo, scope, scope_only)?;
                history_count(repo, &git, &anchor, path.as_ref(), search.as_ref())
                    .map(ResultData::HistoryCount)
            }
            Query::HistoryTip { reference } => {
                history_tip(repo, &git, reference.as_ref()).map(ResultData::HistoryTip)
            }
            Query::Commit { oid, parent } => {
                commit_files(repo, &git, &oid, parent.as_deref()).map(ResultData::Commit)
            }
            Query::Diff {
                kind_of_diff,
                path,
                old_path,
                oid,
                parent,
                expanded,
            } => diff(
                repo,
                &git,
                kind_of_diff,
                &path,
                old_path.as_deref(),
                (oid.as_deref(), parent.as_deref()),
                if expanded {
                    PATCH_EXPANDED_LIMIT
                } else {
                    PATCH_PREVIEW_LIMIT
                },
            )
            .map(ResultData::Diff),
            Query::Compare { before, after } => {
                compare_versions(repo, &git, &before, &after).map(ResultData::Compare)
            }
            Query::CompareRefs => comparison::endpoints(repo, &git).map(ResultData::CompareRefs),
            Query::CompareTrees { left, right } => {
                comparison::trees(repo, &git, &left, &right).map(ResultData::CompareTrees)
            }
            Query::CompareCommits {
                left,
                right,
                right_side,
                offset,
            } => comparison::commits(repo, &git, &left, &right, right_side, offset)
                .map(ResultData::CompareCommits),
            Query::ComparePatch {
                left,
                right,
                path,
                old_path,
                expanded,
            } => comparison::patch(
                repo,
                &git,
                &left,
                &right,
                &path,
                old_path.as_deref(),
                expanded,
            )
            .map(ResultData::ComparePatch),
            Query::Blame { line, .. } => blame_line(repo, &git, scope, line).map(ResultData::Blame),
            Query::LineChanges { .. } => {
                line_changes(repo, &git, scope).map(ResultData::LineChanges)
            }
            Query::Conflict { path } => {
                conflict::versions(repo, &git, &path).map(ResultData::Conflict)
            }
            Query::Status { .. } => unreachable!(),
        }
    }

    fn status(
        &self,
        repo: &Repository,
        git: &Path,
        full: bool,
        refresh: bool,
    ) -> Result<Status, String> {
        let entry = {
            let mut cache = self
                .status
                .lock()
                .map_err(|_| "Git status is temporarily unavailable")?;
            let key = (repo.clone(), full);
            if cache.len() >= 24 && !cache.contains_key(&key) {
                if let Some(key) = cache
                    .keys()
                    .find(|key| Arc::strong_count(&cache[*key]) == 1)
                    .cloned()
                {
                    cache.remove(&key);
                } else {
                    return Err("Too many Git queries are running. Try again shortly.".into());
                }
            }
            cache.entry(key).or_default().clone()
        };
        let mut slot = entry
            .lock()
            .map_err(|_| "Git status is temporarily unavailable")?;
        if let Some((at, value)) = &*slot {
            if !refresh && at.elapsed() < Duration::from_millis(900) {
                return Ok(value.clone());
            }
        }
        repo.check_configuration(git)?;
        let bytes = repo.run(
            git,
            &args([
                "status",
                "--porcelain=v2",
                "--branch",
                "-z",
                "--ignore-submodules=all",
                if full {
                    "--untracked-files=all"
                } else {
                    "--untracked-files=normal"
                },
                "-M",
            ]),
            STATUS_LIMIT,
        )?;
        let mut status = parse_status(&bytes)?;
        status.merge = workspace::merge_state(repo, &status);
        *slot = Some((Instant::now(), status.clone()));
        Ok(status)
    }
}

fn args<const N: usize>(values: [&str; N]) -> Vec<OsString> {
    values.into_iter().map(Into::into).collect()
}

fn oid(value: &str) -> Result<&str, String> {
    if matches!(value.len(), 40 | 64) && value.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        Ok(value)
    } else {
        Err("Invalid Git commit ID.".into())
    }
}

fn parse_status(bytes: &[u8]) -> Result<Status, String> {
    let mut status = Status {
        branch: None,
        head: None,
        upstream: None,
        ahead: 0,
        behind: 0,
        changes: Vec::new(),
        merge: None,
    };
    let mut records = bytes
        .split(|byte| *byte == 0)
        .filter(|record| !record.is_empty());
    while let Some(record) = records.next() {
        if let Some(value) = record.strip_prefix(b"# ") {
            let value = String::from_utf8_lossy(value);
            if let Some(branch) = value.strip_prefix("branch.head ") {
                if branch != "(detached)" {
                    status.branch = Some(branch.to_owned());
                }
            } else if let Some(head) = value.strip_prefix("branch.oid ") {
                status.head = oid(head).ok().map(str::to_owned);
            } else if let Some(upstream) = value.strip_prefix("branch.upstream ") {
                status.upstream = Some(upstream.to_owned());
            } else if let Some((ahead, behind)) = value
                .strip_prefix("branch.ab ")
                .and_then(|value| value.split_once(' '))
            {
                status.ahead = ahead.trim_start_matches('+').parse().unwrap_or(0);
                status.behind = behind.trim_start_matches('-').parse().unwrap_or(0);
            }
            continue;
        }
        if let Some(path) = record.strip_prefix(b"? ") {
            status
                .changes
                .push(Change::new(path, None, '.', '?', false));
            continue;
        }
        let fields = match record[0] {
            b'1' => 9,
            b'2' => 10,
            b'u' => 11,
            _ => return Err("Could not parse a Git status record.".into()),
        };
        let fields: Vec<_> = record.splitn(fields, |byte| *byte == b' ').collect();
        let xy = fields
            .get(1)
            .filter(|xy| xy.len() == 2)
            .ok_or("Could not parse Git status.")?;
        let path = *fields.last().ok_or("Could not parse the Git file entry.")?;
        let old = if record[0] == b'2' {
            Some(
                records
                    .next()
                    .ok_or("The Git rename record is incomplete.")?,
            )
        } else {
            None
        };
        status.changes.push(Change::new(
            path,
            old,
            xy[0] as char,
            xy[1] as char,
            record[0] == b'u',
        ));
    }
    Ok(status)
}

fn nul_fields(bytes: &[u8]) -> impl Iterator<Item = &[u8]> {
    bytes
        .strip_suffix(&[0])
        .unwrap_or(bytes)
        .split(|byte| *byte == 0)
}

struct HistoryPath {
    node: String,
    follow: bool,
}

fn current_head(repo: &Repository, git: &Path) -> Result<Option<String>, String> {
    let bytes = repo.run(
        git,
        &args(["rev-parse", "--revs-only", "HEAD^{commit}"]),
        128,
    )?;
    let head = std::str::from_utf8(&bytes)
        .map_err(|_| "Could not read the Git HEAD.")?
        .trim();
    if head.is_empty() {
        return Ok(None);
    }
    Ok(Some(oid(head)?.to_owned()))
}

fn current_branch(repo: &Repository, git: &Path) -> Result<String, String> {
    let bytes = repo.run(git, &args(["branch", "--show-current"]), 4096)?;
    let branch = std::str::from_utf8(&bytes).map_err(|_| "Could not read the Git branch.")?;
    Ok(branch.trim_end_matches(['\r', '\n']).to_owned())
}

fn history_tip(
    repo: &Repository,
    git: &Path,
    reference: Option<&HistoryReference>,
) -> Result<Option<HistoryTip>, String> {
    if let Some(reference) = reference {
        let tag = format!("refs/tags/{}", reference.name);
        let local = format!("refs/heads/{}", reference.name);
        let remote = format!("refs/remotes/{}", reference.name);
        let patterns: &[&str] = if reference.tag {
            &[&tag]
        } else {
            &[&local, &remote]
        };
        return Ok(read_references(repo, git, patterns)?
            .into_iter()
            .find(|item| item.name == reference.name && item.tag.unwrap_or(false) == reference.tag)
            .map(|item| HistoryTip {
                oid: Some(item.oid),
                branch: None,
            }));
    }
    Ok(Some(HistoryTip {
        oid: current_head(repo, git)?,
        branch: Some(current_branch(repo, git)?),
    }))
}

fn history_path(
    repo: &Repository,
    scope: &Path,
    scope_only: bool,
) -> Result<Option<HistoryPath>, String> {
    if !scope_only || scope == repo.worktree {
        return Ok(None);
    }
    Ok(Some(HistoryPath {
        node: repo.path_id(&repo.worktree, scope)?,
        follow: scope.is_file(),
    }))
}

fn history_scope(
    argv: &mut Vec<OsString>,
    anchor: &str,
    path: Option<&HistoryPath>,
) -> Result<(), String> {
    if path.is_some_and(|path| path.follow) {
        argv.push("--follow".into());
    }
    argv.push(oid(anchor)?.into());
    argv.push("--".into());
    if let Some(path) = path {
        argv.push(path.node.clone().into());
    }
    Ok(())
}

fn history_count(
    repo: &Repository,
    git: &Path,
    anchor: &str,
    path: Option<&HistoryPath>,
    search: Option<&HistorySearch>,
) -> Result<Option<usize>, String> {
    if path.is_some_and(|path| path.follow) && search.is_some() {
        return history(repo, git, Some(anchor.to_owned()), 0, path, search)
            .map(|result| result.total_commits);
    }
    let limit = HISTORY_MAX_OFFSET + HISTORY_PAGE + 1;
    let mut argv = args(["log", "--no-notes", "--no-show-signature", "--format=%x2e"]);
    if history_search_args(&mut argv, search)?.is_some() {
        return Ok(None);
    }
    argv.push(format!("--max-count={limit}").into());
    history_scope(&mut argv, anchor, path)?;
    let output = repo.run(git, &argv, limit * 3)?;
    let count = output.iter().filter(|byte| **byte == b'\n').count();
    Ok((count < limit).then_some(count))
}

fn history_search_args<'a>(
    argv: &mut Vec<OsString>,
    search: Option<&'a HistorySearch>,
) -> Result<Option<&'a str>, String> {
    let Some(search) = search else {
        return Ok(None);
    };
    let text = search.term.trim();
    if text.len() > 256 || text.chars().any(char::is_control) {
        return Err(
            "Git search text must contain at most 256 bytes without control characters.".into(),
        );
    }
    for (date, option, time) in [
        (search.since.as_deref(), "--since-as-filter=", "00:00:00"),
        (search.until.as_deref(), "--until=", "23:59:59"),
    ] {
        if let Some(date) = date {
            if date.len() != 10
                || !date.bytes().enumerate().all(|(i, c)| {
                    if i == 4 || i == 7 {
                        c == b'-'
                    } else {
                        c.is_ascii_digit()
                    }
                })
            {
                return Err("Use YYYY-MM-DD for Git history dates.".into());
            }
            argv.push(format!("{option}{date} {time}").into());
        }
    }
    if search
        .since
        .as_ref()
        .zip(search.until.as_ref())
        .is_some_and(|(a, b)| a > b)
    {
        return Err("The start date must precede the end date.".into());
    }
    if text.is_empty() {
        return Ok(None);
    }
    let option = match search.field {
        HistorySearchField::Message => "--grep=",
        HistorySearchField::Author => "--author=",
        HistorySearchField::Id => {
            if !(4..=64).contains(&text.len()) || !text.bytes().all(|c| c.is_ascii_hexdigit()) {
                return Err("Enter at least 4 hexadecimal characters of the commit ID.".into());
            }
            return Ok(Some(text));
        }
    };
    argv.extend(args(["--fixed-strings", "--regexp-ignore-case"]));
    argv.push(format!("{option}{text}").into());
    Ok(None)
}

fn matches_id(field: &[u8], prefix: Option<&str>) -> bool {
    prefix.is_none_or(|prefix| {
        field
            .get(..prefix.len())
            .is_some_and(|actual| actual.eq_ignore_ascii_case(prefix.as_bytes()))
    })
}

fn followed_search_matches(
    search: &HistorySearch,
    row: &[&[u8]; 6],
    email: &[u8],
    date: &[u8],
    message: &[u8],
) -> bool {
    let day = std::str::from_utf8(date.get(..10).unwrap_or_default()).unwrap_or_default();
    if search.since.as_deref().is_some_and(|since| day < since)
        || search.until.as_deref().is_some_and(|until| day > until)
    {
        return false;
    }
    let term = search.term.trim().to_lowercase();
    if term.is_empty() {
        return true;
    }
    let contains = |field| {
        String::from_utf8_lossy(field)
            .to_lowercase()
            .contains(&term)
    };
    match search.field {
        HistorySearchField::Message => contains(message),
        HistorySearchField::Author => contains(row[2]) || contains(email),
        HistorySearchField::Id => matches_id(row[0], Some(&term)),
    }
}

fn history_commit(row: &[&[u8]; 6], file_path: Option<&[u8]>) -> Result<Commit, String> {
    let field = |index: usize| String::from_utf8_lossy(row[index]).into_owned();
    let id = field(0);
    oid(&id)?;
    Ok(Commit {
        oid: id,
        short: field(1),
        author: field(2),
        date: field(3),
        subject: field(4),
        parents: field(5)
            .split_whitespace()
            .map(|parent| oid(parent).map(str::to_owned))
            .collect::<Result<_, _>>()?,
        graph: None,
        file_path: file_path
            .and_then(|path| std::str::from_utf8(path).ok())
            .map(str::to_owned),
    })
}

fn followed_commits(
    bytes: &[u8],
    offset: usize,
    commits: &mut Vec<Commit>,
    search: Option<&HistorySearch>,
) -> Result<(usize, usize), String> {
    let invalid = "Could not read the renamed file's Git history.";
    let mut fields = nul_fields(bytes).peekable();
    let mut count = 0;
    let mut scanned = 0;
    while let Some(marker) = fields.next() {
        scanned += 1;
        if !marker.is_empty() {
            return Err(invalid.into());
        }
        let mut row = [&[][..]; 6];
        for field in &mut row {
            *field = fields.next().ok_or(invalid)?;
        }
        let matched = if let Some(search) = search {
            let email = fields.next().ok_or(invalid)?;
            let date = fields.next().ok_or(invalid)?;
            let message = fields.next().ok_or(invalid)?;
            followed_search_matches(search, &row, email, date, message)
        } else {
            true
        };
        let mut file_path = None;
        while fields.peek().is_some_and(|field| !field.is_empty()) {
            let action = fields.next().ok_or(invalid)?;
            let action = action.strip_prefix(b"\n").unwrap_or(action);
            let mut path = fields.next().ok_or(invalid)?;
            if matches!(action.first(), Some(b'R' | b'C')) {
                path = fields.next().ok_or(invalid)?;
            }
            file_path.get_or_insert(path);
        }
        if matched {
            if count >= offset && commits.len() < HISTORY_PAGE {
                commits.push(history_commit(&row, file_path)?);
            }
            count += 1;
        }
    }
    Ok((count.saturating_sub(offset), scanned))
}

fn references(repo: &Repository, git: &Path) -> Result<Vec<Reference>, String> {
    read_references(repo, git, &["refs/heads", "refs/remotes", "refs/tags"])
}

fn read_references(
    repo: &Repository,
    git: &Path,
    patterns: &[&str],
) -> Result<Vec<Reference>, String> {
    let mut argv = args([
        "for-each-ref",
        "--count=300",
        "--format=%(objectname)%00%(objecttype)%00%(*objectname)%00%(*objecttype)%00%(refname)",
    ]);
    argv.extend(patterns.iter().map(OsString::from));
    let refs = repo.run(git, &argv, 192 * 1024)?;
    Ok(refs
        .split(|byte| *byte == b'\n')
        .filter_map(|line| {
            let mut fields = std::str::from_utf8(line).ok()?.split('\0');
            let (id, kind, peeled, peeled_kind, name) = (
                fields.next()?,
                fields.next()?,
                fields.next()?,
                fields.next()?,
                fields.next()?,
            );
            let id = if kind == "commit" {
                id
            } else if peeled_kind == "commit" {
                peeled
            } else {
                return None;
            };
            let tag = name.starts_with("refs/tags/");
            let name = name
                .strip_prefix("refs/heads/")
                .or_else(|| name.strip_prefix("refs/remotes/"))
                .or_else(|| name.strip_prefix("refs/tags/"))?;
            Some(Reference {
                oid: oid(id).ok()?.into(),
                name: name.into(),
                tag: tag.then_some(true),
            })
        })
        .collect())
}

fn history(
    repo: &Repository,
    git: &Path,
    anchor: Option<String>,
    offset: usize,
    path: Option<&HistoryPath>,
    search: Option<&HistorySearch>,
) -> Result<History, String> {
    if offset > HISTORY_MAX_OFFSET {
        return Err("Git history exceeds the review limit.".into());
    }
    let mut history = History {
        commits: Vec::new(),
        references: references(repo, git)?,
        next_offset: None,
        total_commits: (offset == 0).then_some(0),
        anchor,
        head_branch: None,
    };
    if let Some(anchor) = &history.anchor {
        let follows_rename = path.is_some_and(|path| path.follow);
        let mut argv = args(["log", "-z", "--no-notes", "--no-show-signature"]);
        // Git's metadata filters can skip the rename commit itself and make
        // --follow lose the older path. Match only after following that path.
        let followed_search = follows_rename.then_some(search).flatten();
        let id_prefix = if followed_search.is_some() {
            history_search_args(&mut Vec::new(), search)?;
            None
        } else {
            history_search_args(&mut argv, search)?
        };
        let scan_limit = HISTORY_MAX_OFFSET + HISTORY_PAGE + 1;
        // --skip prevents Git from discovering some renames in earlier pages.
        // Walk the prefix for a file history, keeping only the requested page.
        let cap = if follows_rename {
            argv.extend(args(["--root", "--name-status"]));
            argv.push(
                if followed_search.is_some() {
                    "--format=%x00%H%x00%h%x00%an%x00%aI%x00%s%x00%P%x00%ae%x00%cI%x00%B"
                } else {
                    "--format=%x00%H%x00%h%x00%an%x00%aI%x00%s%x00%P"
                }
                .into(),
            );
            let limit = if followed_search.is_some() {
                scan_limit
            } else {
                offset + HISTORY_PAGE + 1
            };
            argv.push(format!("--max-count={limit}").into());
            if followed_search.is_some() {
                24 * 1024 * 1024
            } else {
                8 * 1024 * 1024
            }
        } else {
            argv.push("--format=%H%x00%h%x00%an%x00%aI%x00%s%x00%P".into());
            if id_prefix.is_some() {
                argv.push(format!("--max-count={scan_limit}").into());
                24 * 1024 * 1024
            } else {
                argv.push(format!("--max-count={}", HISTORY_PAGE + 1).into());
                argv.push(format!("--skip={offset}").into());
                512 * 1024
            }
        };
        history_scope(&mut argv, anchor, path)?;
        let bytes = repo.run(git, &argv, cap)?;
        let rows = if bytes.is_empty() {
            0
        } else if follows_rename {
            let (matches, scanned) =
                followed_commits(&bytes, offset, &mut history.commits, followed_search)?;
            if followed_search.is_some() && scanned >= scan_limit {
                return Err("Git file history search exceeds the review limit.".into());
            }
            matches
        } else {
            let fields: Vec<_> = nul_fields(&bytes).collect();
            let (rows, remainder) = fields.as_chunks::<6>();
            if !remainder.is_empty() {
                return Err("Could not read the Git commit history.".into());
            }
            if id_prefix.is_some() && rows.len() >= scan_limit {
                return Err(
                    "Git commit ID search exceeds the review limit. Narrow the date range or path."
                        .into(),
                );
            }
            let matching = rows.iter().filter(|row| matches_id(row[0], id_prefix));
            let matched = matching.clone().count();
            let skip = if id_prefix.is_some() { offset } else { 0 };
            for row in matching.skip(skip).take(HISTORY_PAGE) {
                history.commits.push(history_commit(row, None)?);
            }
            matched.saturating_sub(skip)
        };
        let next = offset + HISTORY_PAGE;
        history.next_offset = (rows > HISTORY_PAGE && next <= HISTORY_MAX_OFFSET).then_some(next);
        // An arbitrary offset can be past the end; use the separate anchored count.
        history.total_commits =
            ((rows <= HISTORY_PAGE || followed_search.is_some() || id_prefix.is_some())
                && (rows > 0 || offset == 0))
                .then_some(offset + rows);
    }
    Ok(history)
}

fn graph_history(
    repo: &Repository,
    git: &Path,
    anchor: Option<String>,
    offset: usize,
) -> Result<History, String> {
    if offset > HISTORY_MAX_OFFSET {
        return Err("Git graph history exceeds the review limit.".into());
    }
    let mut page = History {
        commits: Vec::new(),
        references: references(repo, git)?,
        next_offset: None,
        total_commits: Some(0),
        anchor,
        head_branch: None,
    };
    let Some(anchor) = &page.anchor else {
        return Ok(page);
    };
    let limit = format!("--max-count={}", offset + HISTORY_PAGE + 1);
    // Walk from the anchored tip, so Git uses the same lanes on every page.
    let bytes = repo.run(
        git,
        &args([
            "log",
            "--graph",
            "--topo-order",
            "--no-color",
            "--no-notes",
            "--no-show-signature",
            "--format=%x1e%H%x00%h%x00%an%x00%aI%x00%s%x00%P",
            &limit,
            oid(anchor)?,
            "--",
        ]),
        24 * 1024 * 1024,
    )?;
    let mut count = 0;
    let mut keep = false;
    for line in bytes
        .split(|byte| *byte == b'\n')
        .filter(|line| !line.is_empty())
    {
        if let Some(marker) = line.iter().position(|byte| *byte == 0x1e) {
            keep = count >= offset && page.commits.len() < HISTORY_PAGE;
            count += 1;
            if !keep {
                continue;
            }
            let fields: Vec<_> = line[marker + 1..].split(|byte| *byte == 0).collect();
            let row = fields
                .as_slice()
                .try_into()
                .map_err(|_| "Could not read a Git graph record.")?;
            let mut commit = history_commit(row, None)?;
            commit.graph = Some(vec![graph_line(&line[..marker])]);
            page.commits.push(commit);
        } else if keep {
            if let Some(graph) = page
                .commits
                .last_mut()
                .and_then(|commit| commit.graph.as_mut())
            {
                if graph.len() < 64 {
                    graph.push(graph_line(line));
                }
            }
        }
    }
    let next = offset + HISTORY_PAGE;
    page.next_offset = (count > next && next <= HISTORY_MAX_OFFSET).then_some(next);
    page.total_commits = (count <= next).then_some(count);
    Ok(page)
}

fn graph_line(line: &[u8]) -> String {
    let text = String::from_utf8_lossy(line);
    let text = text.trim_end();
    if text.len() <= 96 {
        text.to_owned()
    } else {
        text.chars().take(96).chain(['…']).collect()
    }
}

fn blame_path(line: &[u8]) -> Option<String> {
    let Some(value) = line
        .strip_prefix(b"\"")
        .and_then(|value| value.strip_suffix(b"\""))
    else {
        return String::from_utf8(line.to_vec()).ok();
    };
    let mut bytes = value.iter().copied();
    let mut path = Vec::new();
    while let Some(byte) = bytes.next() {
        if byte != b'\\' {
            path.push(byte);
            continue;
        }
        path.push(match bytes.next()? {
            b'"' => b'"',
            b'\\' => b'\\',
            b't' => b'\t',
            b'n' => b'\n',
            b'r' => b'\r',
            b'a' => 7,
            b'b' => 8,
            b'v' => 11,
            b'f' => 12,
            first @ b'0'..=b'3' => {
                let next = |value: u8| (b'0'..=b'7').contains(&value).then(|| value - b'0');
                (first - b'0') * 64 + next(bytes.next()?)? * 8 + next(bytes.next()?)?
            }
            _ => return None,
        });
    }
    String::from_utf8(path).ok()
}

fn blame_line(
    repo: &Repository,
    git: &Path,
    scope: &Path,
    line: usize,
) -> Result<Option<Commit>, String> {
    if !scope.is_file() || !(1..=4 * 1024 * 1024).contains(&line) {
        return Err("Select a valid line in a working-tree file.".into());
    }
    let path = repo.path_id(&repo.worktree, scope)?;
    repo.validate_path(&path)?;
    if current_head(repo, git)?.is_none()
        || repo
            .run(git, &args(["ls-files", "-z", "--", &path]), 64 * 1024)?
            .is_empty()
    {
        return Ok(None);
    }
    let range = format!("{line},{line}");
    let bytes = repo.run(
        git,
        &args([
            "-c",
            "core.quotePath=false",
            "blame",
            "--line-porcelain",
            "--no-progress",
            "--no-textconv",
            "-L",
            &range,
            "--",
            &path,
        ]),
        512 * 1024,
    )?;
    let id = std::str::from_utf8(bytes.split(|byte| *byte == b' ').next().unwrap_or_default())
        .map_err(|_| "Could not read line attribution.")?;
    let id = oid(id)?;
    if id.bytes().all(|byte| byte == b'0') {
        return Ok(None);
    }
    let file = bytes
        .split(|byte| *byte == b'\n')
        .find_map(|line| line.strip_prefix(b"filename "))
        .and_then(blame_path);
    let record = repo.run(
        git,
        &args([
            "log",
            "-1",
            "-z",
            "--no-notes",
            "--no-show-signature",
            "--format=%H%x00%h%x00%an%x00%aI%x00%s%x00%P",
            id,
            "--",
        ]),
        128 * 1024,
    )?;
    let fields: Vec<_> = nul_fields(&record).collect();
    let row = fields
        .as_slice()
        .try_into()
        .map_err(|_| "Could not read the attributed commit.")?;
    history_commit(row, file.as_deref().map(str::as_bytes)).map(Some)
}

fn line_changes(repo: &Repository, git: &Path, scope: &Path) -> Result<Vec<LineChange>, String> {
    let path = repo.path_id(&repo.worktree, scope)?;
    repo.validate_path(&path)?;
    let head = current_head(repo, git)?;
    let tracked = !repo
        .run(git, &args(["ls-files", "-z", "--", &path]), 32 * 1024)?
        .is_empty();
    if head.is_none() || !tracked {
        if !tracked
            && repo
                .run(
                    git,
                    &args([
                        "ls-files",
                        "--others",
                        "--exclude-standard",
                        "-z",
                        "--",
                        &path,
                    ]),
                    32 * 1024,
                )?
                .is_empty()
        {
            return Ok(Vec::new());
        }
        let Some(bytes) = repository::read_file_limited(scope, PATCH_EXPANDED_LIMIT as u64)? else {
            return Ok(Vec::new());
        };
        return Ok(std::str::from_utf8(&bytes)
            .ok()
            .filter(|text| !text.is_empty() && !text.contains('\0'))
            .map(|text| {
                vec![LineChange {
                    start: 1,
                    end: text.lines().count(),
                    kind: "added",
                }]
            })
            .unwrap_or_default());
    }
    let Some(raw) = repo.run_limited(
        git,
        &args([
            "diff",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--ignore-submodules=all",
            "--unified=0",
            "--inter-hunk-context=0",
            head.as_deref().unwrap_or("HEAD"),
            "--",
            &path,
        ]),
        PATCH_EXPANDED_LIMIT,
    )?
    else {
        return Ok(Vec::new());
    };
    let patch = String::from_utf8_lossy(&raw);
    let range = |word: &str| -> Option<(usize, usize)> {
        let (line, length) = word
            .get(1..)?
            .split_once(',')
            .unwrap_or((word.get(1..)?, "1"));
        Some((line.parse().ok()?, length.parse().ok()?))
    };
    Ok(patch
        .lines()
        .filter_map(|line| {
            let mut tokens = line.strip_prefix("@@ ")?.split_whitespace();
            let (_, old) = range(tokens.next()?)?;
            let (start, new) = range(tokens.next()?)?;
            if tokens.next()? != "@@" {
                return None;
            }
            let start = start.max(1);
            Some(LineChange {
                start,
                end: start + new.saturating_sub(1),
                kind: if old == 0 {
                    "added"
                } else if new == 0 {
                    "removed"
                } else {
                    "modified"
                },
            })
        })
        .collect())
}

fn commit_arguments(
    repo: &Repository,
    git: &Path,
    id: &str,
    parent: Option<&str>,
) -> Result<Vec<OsString>, String> {
    let id = oid(id)?;
    if let Some(parent) = parent {
        let parent = oid(parent)?;
        let result = repo.run(
            git,
            &args([
                "show",
                "-s",
                "--no-notes",
                "--no-show-signature",
                "--format=%P",
                id,
                "--",
            ]),
            64 * 1024,
        )?;
        if !String::from_utf8_lossy(&result)
            .split_ascii_whitespace()
            .any(|actual| actual.eq_ignore_ascii_case(parent))
        {
            return Err("The selected revision is not a parent of this commit.".into());
        }
        return Ok(args(["diff", parent, id]));
    }
    Ok(args([
        "show",
        "--format=",
        "--no-notes",
        "--no-show-signature",
        "--root",
        "--diff-merges=first-parent",
        id,
    ]))
}

fn commit_files(
    repo: &Repository,
    git: &Path,
    id: &str,
    parent: Option<&str>,
) -> Result<Vec<Change>, String> {
    let mut argv = commit_arguments(repo, git, id, parent)?;
    argv.extend(args([
        "--no-ext-diff",
        "--no-textconv",
        "--name-status",
        "-z",
        "-M",
        "--",
    ]));
    let bytes = repo.run(git, &argv, STATUS_LIMIT)?;
    parse_name_status(&bytes)
}

fn parse_name_status(bytes: &[u8]) -> Result<Vec<Change>, String> {
    if bytes.is_empty() {
        return Ok(Vec::new());
    }
    let mut records = nul_fields(bytes);
    let mut changes = Vec::new();
    while let Some(action) = records.next() {
        let status = *action
            .first()
            .ok_or("Could not read the committed file status.")? as char;
        let path = records
            .next()
            .ok_or("The committed file status is incomplete.")?;
        let (path, old) = if matches!(status, 'R' | 'C') {
            (
                records
                    .next()
                    .ok_or("The Git rename record is incomplete.")?,
                Some(path),
            )
        } else {
            (path, None)
        };
        changes.push(Change::new(path, old, status, '.', false));
    }
    Ok(changes)
}

fn diff(
    repo: &Repository,
    git: &Path,
    mode: DiffKind,
    path: &str,
    old: Option<&str>,
    (commit, parent): (Option<&str>, Option<&str>),
    limit: usize,
) -> Result<Diff, String> {
    let work_path = repo.validate_path(path)?;
    if let Some(old) = old {
        repo.validate_path(old)?;
    }
    let argv = match mode {
        DiffKind::Untracked => {
            return match repository::read_file_limited(&work_path, limit as u64)? {
                Some(bytes) => Ok(Diff {
                    patch: String::new(),
                    text: String::from_utf8(bytes)
                        .ok()
                        .filter(|text| !text.contains('\0')),
                    summary: None,
                    limit_bytes: None,
                }),
                None => Ok(Diff {
                    patch: String::new(),
                    text: None,
                    summary: Some("New untracked file.".into()),
                    limit_bytes: Some(limit),
                }),
            };
        }
        DiffKind::Commit => {
            commit_arguments(repo, git, commit.ok_or("Missing Git commit ID.")?, parent)?
        }
        DiffKind::Staged => args(["diff", "--cached"]),
        DiffKind::Working => args(["diff"]),
    };
    patch_for_paths(repo, git, argv, path, old, limit)
}

fn patch_for_paths(
    repo: &Repository,
    git: &Path,
    mut argv: Vec<OsString>,
    path: &str,
    old: Option<&str>,
    limit: usize,
) -> Result<Diff, String> {
    let options = args([
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--ignore-submodules=all",
        "-M",
    ]);
    argv.extend(options);
    let paths_at = argv.len();
    argv.extend(args(["--", path]));
    if let Some(old) = old {
        argv.push(old.into());
    }
    let Some(patch) = repo.run_limited(git, &argv, limit)? else {
        argv.splice(paths_at..paths_at, args(["--shortstat", "--summary"]));
        let summary = repo.run_limited(git, &argv, 16 * 1024)?;
        return Ok(Diff {
            patch: String::new(),
            text: None,
            summary: Some(
                summary
                    .as_deref()
                    .map(String::from_utf8_lossy)
                    .map(|summary| summary.trim().to_owned())
                    .filter(|summary| !summary.is_empty())
                    .unwrap_or_else(|| "The selected file has a large Git change.".into()),
            ),
            limit_bytes: Some(limit),
        });
    };
    Ok(Diff {
        patch: String::from_utf8_lossy(&patch).into_owned(),
        text: None,
        summary: None,
        limit_bytes: None,
    })
}

enum RevisionContents {
    Missing,
    Text(String),
    Unavailable(&'static str),
}

fn revision_contents(
    repo: &Repository,
    git: &Path,
    file: &RevisionFile,
) -> Result<RevisionContents, String> {
    use RevisionContents::*;
    repo.validate_path(&file.path)?;
    let commit = format!("{}^{{commit}}", oid(&file.oid)?);
    let entries = repo.run(
        git,
        &args(["ls-tree", "--full-tree", "-z", &commit, "--", &file.path]),
        32 * 1024,
    )?;
    if entries.is_empty() {
        return Ok(Missing);
    }
    let record = entries
        .strip_suffix(&[0])
        .ok_or("Invalid Git tree entry.")?;
    let separator = record
        .iter()
        .position(|byte| *byte == b'\t')
        .ok_or("Invalid Git tree entry.")?;
    let mut metadata = std::str::from_utf8(&record[..separator])
        .map_err(|_| "Invalid Git tree entry.")?
        .split_ascii_whitespace();
    let kind = (metadata.next(), metadata.next());
    if record[separator + 1..] != *file.path.as_bytes() {
        return Err("The Git tree returned an unexpected path.".into());
    }
    if !matches!(kind, (Some("100644" | "100755"), Some("blob"))) {
        return Ok(Unavailable(
            "The selected revision is not a regular text file.",
        ));
    }
    let object = oid(metadata.next().ok_or("Missing Git blob ID.")?)?;
    let Some(bytes) = repo.run_limited(
        git,
        &args(["cat-file", "blob", object]),
        PATCH_PREVIEW_LIMIT,
    )?
    else {
        return Ok(Unavailable(
            "A revision exceeds the 256 KiB side-by-side comparison limit.",
        ));
    };
    let too_many_lines = bytes.iter().filter(|byte| **byte == b'\n').count() > 4_000;
    if too_many_lines {
        return Ok(Unavailable(
            "A revision exceeds the 4,000-line side-by-side comparison limit.",
        ));
    }
    Ok(String::from_utf8(bytes)
        .ok()
        .filter(|text| !text.contains('\0'))
        .map(Text)
        .unwrap_or(Unavailable("The selected revision is not UTF-8 text.")))
}

fn compare_versions(
    repo: &Repository,
    git: &Path,
    before: &RevisionFile,
    after: &RevisionFile,
) -> Result<RevisionComparison, String> {
    use RevisionContents::*;
    let left = revision_contents(repo, git, before)?;
    let right = revision_contents(repo, git, after)?;
    let mut comparison = RevisionComparison {
        before: None,
        after: None,
        summary: None,
    };
    match (left, right) {
        (Unavailable(reason), _) | (_, Unavailable(reason)) => {
            comparison.summary = Some(reason.into())
        }
        (Missing, Missing) => {
            comparison.summary = Some("The file does not exist in either revision.".into())
        }
        (left, right) => {
            if let Text(text) = left {
                comparison.before = Some(text);
            }
            if let Text(text) = right {
                comparison.after = Some(text);
            }
        }
    }
    Ok(comparison)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        path::PathBuf,
        sync::atomic::{AtomicU64, Ordering},
    };

    static NEXT: AtomicU64 = AtomicU64::new(0);
    struct Fixture {
        root: PathBuf,
        git: PathBuf,
    }
    impl Fixture {
        fn new() -> Self {
            let temp = std::env::temp_dir().canonicalize().unwrap();
            let root = temp.join(format!(
                "workbench-git-test-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&root).unwrap();
            let git = process::executable(&root)
                .expect("Git must be available for real repository tests");
            let fixture = Self { root, git };
            fixture.run(&["init", "-q", "-b", "main"]);
            fixture.run(&["config", "user.name", "Git Reader Fixture"]);
            fixture.run(&["config", "user.email", "fixture@example.invalid"]);
            fixture.run(&["config", "commit.gpgsign", "false"]);
            fixture
        }
        fn run(&self, command: &[&str]) -> Vec<u8> {
            let args: Vec<_> = command.iter().map(Into::into).collect();
            process::command(&self.git, &self.root, &args, STATUS_LIMIT).unwrap()
        }
        fn write(&self, path: &str, text: &str) {
            fs::write(self.root.join(path), text).unwrap();
        }
        fn repo(&self) -> Repository {
            Repository::discover(&self.root, &self.root)
                .unwrap()
                .unwrap()
        }
        fn change(&self, path: &str, text: &str) {
            self.write(path, text);
            self.run(&["--literal-pathspecs", "add", "--", path]);
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn repository_comparison_pins_refs_and_reads_divergence_renames_and_patches() {
        let fixture = Fixture::new();
        let content = "First line\nStable line two\nStable line three\nStable line four\n";
        fixture.change("original.txt", content);
        fixture.run(&["commit", "-qm", "Base"]);
        fixture.run(&["switch", "-qc", "feature"]);
        fixture.run(&["mv", "original.txt", "renamed.txt"]);
        fixture.change("renamed.txt", &content.replace("First line", "New line"));
        fixture.run(&["commit", "-qm", "Rename on feature"]);
        fixture.run(&["tag", "-a", "release", "-m", "Release"]);
        fixture.run(&["switch", "-q", "main"]);
        fixture.change("main.txt", "Main only\n");
        fixture.run(&["commit", "-qm", "Main only"]);
        fixture.write("unstaged.txt", "Do not touch\n");
        let index = fs::read(fixture.root.join(".git/index")).unwrap();
        let repo = fixture.repo();
        let references = comparison::endpoints(&repo, &fixture.git)
            .unwrap()
            .references;
        let left = &references
            .iter()
            .find(|reference| reference.name == "main")
            .unwrap()
            .oid;
        let right = &references
            .iter()
            .find(|reference| reference.name == "release" && reference.tag == Some(true))
            .unwrap()
            .oid;
        fixture.run(&["branch", "-f", "feature", "main"]);
        let summary = comparison::trees(&repo, &fixture.git, left, right).unwrap();
        assert_eq!((summary.left_count, summary.right_count), (1, 1));
        assert!(summary
            .changes
            .iter()
            .any(|change| change.path == "renamed.txt"
                && change.old_path.as_deref() == Some("original.txt")
                && change.index == 'R'));
        assert_eq!(
            comparison::commits(&repo, &fixture.git, left, right, true, 0).unwrap()[0].subject,
            "Rename on feature"
        );
        assert_eq!(
            comparison::commits(&repo, &fixture.git, left, right, false, 0).unwrap()[0].subject,
            "Main only"
        );
        assert!(
            comparison::commits(&repo, &fixture.git, left, left, false, 0)
                .unwrap()
                .is_empty()
        );
        let patch = comparison::patch(
            &repo,
            &fixture.git,
            left,
            right,
            "renamed.txt",
            Some("original.txt"),
            false,
        )
        .unwrap();
        assert!(
            patch.patch.contains("rename from original.txt") && patch.patch.contains("+New line")
        );
        assert!(comparison::trees(&repo, &fixture.git, "--all", right).is_err());
        assert_eq!(fs::read(fixture.root.join(".git/index")).unwrap(), index);
        assert_eq!(
            fs::read_to_string(fixture.root.join("unstaged.txt")).unwrap(),
            "Do not touch\n"
        );
    }

    #[test]
    fn switch_receipt_distinguishes_failed_checkout_and_reports_applied_paths() {
        let fixture = Fixture::new();
        let repo = fixture.repo();
        fixture.change("notes.txt", "Original\n");
        fixture.run(&["commit", "-qm", "Base"]);
        fixture.run(&["switch", "-qc", "feature"]);
        fixture.change("notes.txt", "Feature\n");
        fixture.run(&["commit", "-qm", "Feature"]);
        fixture.run(&["switch", "-q", "main"]);
        let switch = WorkspaceAction::SwitchBranch {
            branch: "feature".into(),
        };
        let preview = prepare(&repo, &switch).unwrap();
        fixture.write(".git/index.lock", "");
        let failed = write_reported(&repo, &switch, &preview.revision, None)
            .unwrap()
            .operation
            .unwrap();
        assert_eq!(failed.failure.unwrap().step, "Switch branch");
        assert_eq!(failed.branch_after.as_deref(), Some("main"));
        assert!(failed.changed_files.unwrap().is_empty());
        fs::remove_file(fixture.root.join(".git/index.lock")).unwrap();
        let applied = write_reported(&repo, &switch, &preview.revision, None)
            .unwrap()
            .operation
            .unwrap();
        assert!(applied.failure.is_none());
        assert_eq!(applied.branch_after.as_deref(), Some("feature"));
        assert_eq!(applied.changed_files.unwrap()[0].path, "notes.txt");
        assert!(applied.pending_files.unwrap().is_empty());
    }

    #[test]
    fn completes_only_the_reviewed_two_parent_merge_and_preserves_unstaged_edits() {
        let fixture = Fixture::new();
        let repo = fixture.repo();
        fixture.change("notes.txt", "Base\n");
        fixture.run(&["commit", "-qm", "Base"]);
        fixture.run(&["switch", "-qc", "other"]);
        fixture.change("notes.txt", "Other\n");
        fixture.run(&["commit", "-qm", "Other"]);
        fixture.run(&["switch", "-q", "main"]);
        fixture.change("notes.txt", "Main\n");
        fixture.run(&["commit", "-qm", "Main"]);
        let merge_args = args(["merge", "other"]);
        assert!(process::command(&fixture.git, &fixture.root, &merge_args, STATUS_LIMIT).is_err());
        assert!(prepare(&repo, &WorkspaceAction::CompleteMerge).is_err());
        let status = Reader::default()
            .read(
                &repo,
                &fixture.root,
                Query::Status {
                    full: true,
                    refresh: true,
                },
            )
            .unwrap();
        assert!(matches!(
            status,
            ResultData::Status(Status { merge: Some(_), .. })
        ));
        fixture.write("notes.txt", "Resolution\n");
        let resolve = WorkspaceAction::ResolveConflict {
            path: "notes.txt".into(),
        };
        let resolution = prepare(&repo, &resolve).unwrap();
        write(&repo, &resolve, &resolution.revision, None).unwrap();
        fixture.write("notes.txt", "Unstaged draft\n");
        let merge = WorkspaceAction::CompleteMerge;
        let reviewed = prepare(&repo, &merge).unwrap();
        fixture.write(".git/MERGE_AUTOSTASH", "unsupported\n");
        assert!(write(&repo, &merge, &reviewed.revision, Some("Merge other")).is_err());
        fs::remove_file(fixture.root.join(".git/MERGE_AUTOSTASH")).unwrap();
        let landed = write(&repo, &merge, &reviewed.revision, Some("Merge other"))
            .unwrap()
            .commit
            .unwrap();
        assert_eq!(
            String::from_utf8(fixture.run(&["show", "-s", "--format=%P", &landed]))
                .unwrap()
                .split_whitespace()
                .count(),
            2
        );
        assert_eq!(fixture.run(&["show", "HEAD:notes.txt"]), b"Resolution\n");
        assert_eq!(
            fs::read_to_string(fixture.root.join("notes.txt")).unwrap(),
            "Unstaged draft\n"
        );
        assert!(!fixture.root.join(".git/MERGE_HEAD").exists());
    }

    #[test]
    fn file_staging_and_commit_preserve_unstaged_versions_and_reject_stale_reviews() {
        let fixture = Fixture::new();
        let repo = fixture.repo();
        let stage = WorkspaceAction::Stage {
            path: "chapter.md".into(),
            old_path: None,
        };
        let unstage = WorkspaceAction::Unstage {
            path: "chapter.md".into(),
            old_path: None,
        };
        fixture.write("chapter.md", "Original\n");
        let preview = prepare(&repo, &stage).unwrap();
        fixture.write("chapter.md", "Reviewed\n");
        assert!(write(&repo, &stage, &preview.revision, None).is_err());
        write(
            &repo,
            &stage,
            &prepare(&repo, &stage).unwrap().revision,
            None,
        )
        .unwrap();
        write(
            &repo,
            &unstage,
            &prepare(&repo, &unstage).unwrap().revision,
            None,
        )
        .unwrap();
        assert_eq!(
            fs::read(fixture.root.join("chapter.md")).unwrap(),
            b"Reviewed\n"
        );
        write(
            &repo,
            &stage,
            &prepare(&repo, &stage).unwrap().revision,
            None,
        )
        .unwrap();
        fixture.write("chapter.md", "Working\n");
        fixture.change("outside.c", "staged outside the review scope\n");
        let preview = prepare(&repo, &WorkspaceAction::Commit).unwrap();
        assert_eq!(preview.changes.len(), 2);
        fixture.change("outside.c", "new version\n");
        assert!(write(
            &repo,
            &WorkspaceAction::Commit,
            &preview.revision,
            Some("Stale review")
        )
        .is_err());
        let preview = prepare(&repo, &WorkspaceAction::Commit).unwrap();
        let receipt = write(
            &repo,
            &WorkspaceAction::Commit,
            &preview.revision,
            Some("Reviewed commit"),
        )
        .unwrap();
        assert!(receipt.commit.is_some());
        assert_eq!(fixture.run(&["show", "HEAD:chapter.md"]), b"Reviewed\n");
        assert_eq!(fixture.run(&["show", "HEAD:outside.c"]), b"new version\n");
        assert_eq!(
            fs::read(fixture.root.join("chapter.md")).unwrap(),
            b"Working\n"
        );
    }

    #[test]
    fn index_batches_use_literal_selected_paths_and_reject_stale_reviews() {
        let fixture = Fixture::new();
        let repo = fixture.repo();
        let literal = if cfg!(windows) {
            "literal [x] name.txt"
        } else {
            "literal [x]\nname.txt"
        };
        let selected = ["first.txt", literal];
        for name in selected.into_iter().chain(["unselected.txt"]) {
            fixture.write(name, "Initial\n");
        }
        let files = || {
            selected
                .iter()
                .map(|path| workspace::WorkspaceFile {
                    path: (*path).into(),
                    old_path: None,
                })
                .collect()
        };
        let stage = WorkspaceAction::StageFiles { files: files() };
        let unstage = WorkspaceAction::UnstageFiles { files: files() };
        let staged = || fixture.run(&["diff", "--cached", "--name-only", "-z"]);
        let preview = prepare(&repo, &stage).unwrap();
        fixture.change("unselected.txt", "Externally staged\n");
        assert!(write(&repo, &stage, &preview.revision, None).is_err());
        assert_eq!(staged(), b"unselected.txt\0");
        write(
            &repo,
            &stage,
            &prepare(&repo, &stage).unwrap().revision,
            None,
        )
        .unwrap();
        assert_eq!(
            staged(),
            format!("first.txt\0{literal}\0unselected.txt\0").as_bytes()
        );
        write(
            &repo,
            &unstage,
            &prepare(&repo, &unstage).unwrap().revision,
            None,
        )
        .unwrap();
        assert_eq!(staged(), b"unselected.txt\0");
        fixture.run(&["commit", "-qm", "Base"]);
        write(
            &repo,
            &stage,
            &prepare(&repo, &stage).unwrap().revision,
            None,
        )
        .unwrap();
        write(
            &repo,
            &unstage,
            &prepare(&repo, &unstage).unwrap().revision,
            None,
        )
        .unwrap();
        assert!(staged().is_empty());
        assert_eq!(
            fs::read_to_string(fixture.root.join(selected[1])).unwrap(),
            "Initial\n"
        );
    }

    #[test]
    fn stash_previews_tracks_and_keeps_the_record_after_application() {
        let fixture = Fixture::new();
        let repo = fixture.repo();
        fixture.change("tracked.md", "Original\n");
        fixture.run(&["commit", "-qm", "Base"]);
        fixture.write("tracked.md", "Changed\n");
        fixture.write("new.txt", "Untracked\n");
        let create = WorkspaceAction::CreateStash {
            include_untracked: true,
        };
        let preview = prepare(&repo, &create).unwrap();
        assert_eq!(preview.changes.len(), 2);
        write(&repo, &create, &preview.revision, Some("Editor stash")).unwrap();
        assert_eq!(fixture.run(&["status", "--short"]), b"");
        let stash = list_stashes(&repo).unwrap().into_iter().next().unwrap();
        assert!(stash.title.contains("Editor stash"));
        assert!(stash.untracked.is_some());
        let apply = WorkspaceAction::ApplyStash {
            oid: stash.oid.clone(),
        };
        let preview = prepare(&repo, &apply).unwrap();
        fixture.write("tracked.md", "Concurrent\n");
        assert!(write(&repo, &apply, &preview.revision, None).is_err());
        assert_eq!(
            fs::read(fixture.root.join("tracked.md")).unwrap(),
            b"Concurrent\n"
        );
        fixture.write("tracked.md", "Original\n");
        write(
            &repo,
            &apply,
            &prepare(&repo, &apply).unwrap().revision,
            None,
        )
        .unwrap();
        assert_eq!(
            fs::read(fixture.root.join("tracked.md")).unwrap(),
            b"Changed\n"
        );
        assert_eq!(
            fs::read(fixture.root.join("new.txt")).unwrap(),
            b"Untracked\n"
        );
        assert_eq!(list_stashes(&repo).unwrap()[0].oid, stash.oid);
        fs::remove_file(fixture.root.join("new.txt")).unwrap();
        fixture.change("tracked.md", "Diverged\n");
        fixture.run(&["commit", "-qm", "Diverged"]);
        let preview = prepare(&repo, &apply).unwrap();
        let receipt = write(&repo, &apply, &preview.revision, None).unwrap();
        assert_eq!(receipt.conflicts, ["tracked.md"]);
        assert!(fixture
            .run(&["status", "--short"])
            .starts_with(b"UU tracked.md"));
        assert_eq!(list_stashes(&repo).unwrap()[0].oid, stash.oid);
    }

    #[test]
    fn conflict_review_reads_three_stages_and_stages_only_the_saved_resolution() {
        let fixture = Fixture::new();
        fixture.change("text.md", "Base\n");
        fixture.run(&["commit", "-qm", "Base"]);
        fixture.run(&["switch", "-qc", "topic"]);
        fixture.change("text.md", "Topic\n");
        fixture.run(&["commit", "-qm", "Topic"]);
        fixture.run(&["switch", "-q", "main"]);
        fixture.change("text.md", "Main\n");
        fixture.run(&["commit", "-qm", "Main"]);
        assert!(process::command(
            &fixture.git,
            &fixture.root,
            &args(["merge", "topic"]),
            STATUS_LIMIT
        )
        .is_err());
        let repo = fixture.repo();
        let versions = conflict::versions(&repo, &fixture.git, "text.md").unwrap();
        assert_eq!(versions.base.unwrap().text.as_deref(), Some("Base\n"));
        assert_eq!(versions.ours.unwrap().text.as_deref(), Some("Main\n"));
        assert_eq!(versions.theirs.unwrap().text.as_deref(), Some("Topic\n"));
        assert!(versions
            .working
            .unwrap()
            .text
            .unwrap()
            .contains("<<<<<<< HEAD"));
        let resolve = WorkspaceAction::ResolveConflict {
            path: "text.md".into(),
        };
        assert!(prepare(&repo, &resolve)
            .unwrap_err()
            .contains("conflict markers"));
        fixture.write("text.md", "First resolution\n");
        let old = prepare(&repo, &resolve).unwrap();
        assert_eq!(old.resolution.as_deref(), Some("First resolution\n"));
        fixture.write("text.md", "Saved resolution\n");
        assert!(write(&repo, &resolve, &old.revision, None).is_err());
        assert!(!fixture.run(&["ls-files", "-u"]).is_empty());
        write(
            &repo,
            &resolve,
            &prepare(&repo, &resolve).unwrap().revision,
            None,
        )
        .unwrap();
        assert!(fixture.run(&["ls-files", "-u"]).is_empty());
        assert_eq!(fixture.run(&["show", ":text.md"]), b"Saved resolution\n");
        assert!(fixture.root.join(".git/MERGE_HEAD").is_file());
    }

    #[test]
    fn fast_forward_uses_only_the_reviewed_upstream_commit() {
        let fixture = Fixture::new();
        fixture.change("note.md", "base\n");
        fixture.run(&["commit", "-qm", "base"]);
        fixture.run(&["switch", "-qc", "upstream"]);
        fixture.change("note.md", "upstream\n");
        fixture.run(&["commit", "-qm", "upstream"]);
        fixture.run(&["update-ref", "refs/remotes/origin/main", "HEAD"]);
        fixture.run(&["switch", "-q", "main"]);
        fixture.run(&[
            "remote",
            "add",
            "origin",
            "https://example.invalid/project.git",
        ]);
        fixture.run(&["branch", "--set-upstream-to", "origin/main"]);
        let repo = fixture.repo();
        let action = WorkspaceAction::FastForwardUpstream;
        let preview = prepare(&repo, &action).unwrap();
        fixture.run(&[
            "remote",
            "set-url",
            "origin",
            "https://other.invalid/project.git",
        ]);
        assert!(write(&repo, &action, &preview.revision, None).is_err());
        fixture.write("note.md", "local edit\n");
        assert!(prepare(&repo, &action).is_err());
        fixture.run(&["restore", "note.md"]);
        write(
            &repo,
            &action,
            &prepare(&repo, &action).unwrap().revision,
            None,
        )
        .unwrap();
        assert_eq!(
            fs::read_to_string(fixture.root.join("note.md")).unwrap(),
            "upstream\n"
        );
        assert_eq!(
            fixture.run(&["rev-parse", "main"]),
            fixture.run(&["rev-parse", "upstream"])
        );
        fixture.run(&[
            "config",
            "url.ext::custom.insteadOf",
            "https://other.invalid",
        ]);
        assert!(prepare(&repo, &WorkspaceAction::FetchUpstream).is_err());
    }

    #[test]
    fn drop_stash_checks_order_and_preserves_the_other_entry() {
        let fixture = Fixture::new();
        let repo = fixture.repo();
        fixture.change("tracked.md", "Original\n");
        fixture.run(&["commit", "-qm", "Base"]);
        fixture.write("tracked.md", "First stash\n");
        fixture.run(&["stash", "push", "-qm", "First"]);
        let first = list_stashes(&repo).unwrap().remove(0).oid;
        let drop = WorkspaceAction::DropStash { oid: first.clone() };
        let stale = prepare(&repo, &drop).unwrap();
        fixture.write("tracked.md", "Second stash\n");
        fixture.run(&["stash", "push", "-qm", "Second"]);
        let second = list_stashes(&repo).unwrap().remove(0).oid;
        assert!(write(&repo, &drop, &stale.revision, None).is_err());
        assert_eq!(list_stashes(&repo).unwrap().len(), 2);
        write(&repo, &drop, &prepare(&repo, &drop).unwrap().revision, None).unwrap();
        assert_eq!(
            list_stashes(&repo)
                .unwrap()
                .into_iter()
                .map(|item| item.oid)
                .collect::<Vec<_>>(),
            [second]
        );
        assert_eq!(fixture.run(&["status", "--short"]), b"");
    }

    #[test]
    fn hunk_staging_and_line_ranges_keep_other_working_changes() {
        let fixture = Fixture::new();
        let repo = fixture.repo();
        let original: String = (1..40).map(|line| format!("line {line}\n")).collect();
        fixture.change("text.md", &original);
        fixture.run(&["commit", "-qm", "Base"]);
        let working = original
            .replace("line 2\n", "first\n")
            .replace("line 32\n", "second\n");
        fixture.write("text.md", &working);
        let git = &fixture.git;
        let marks = line_changes(&repo, git, &repo.worktree.join("text.md")).unwrap();
        assert_eq!((marks[0].start, marks[1].start), (2, 32));
        assert_eq!(marks[1].kind, "modified");
        let action = WorkspaceAction::StageHunk {
            path: "text.md".into(),
            hunk: 1,
        };
        let preview = prepare(&repo, &action).unwrap();
        assert!(preview.patch.unwrap().contains("+second"));
        fixture.write("text.md", &working.replace("second", "other"));
        assert!(write(&repo, &action, &preview.revision, None).is_err());
        fixture.write("text.md", &working);
        write(
            &repo,
            &action,
            &prepare(&repo, &action).unwrap().revision,
            None,
        )
        .unwrap();
        assert_eq!(
            fixture.run(&["show", ":text.md"]),
            original.replace("line 32\n", "second\n").as_bytes()
        );
        let action = WorkspaceAction::UnstageHunk {
            path: "text.md".into(),
            hunk: 0,
        };
        write(
            &repo,
            &action,
            &prepare(&repo, &action).unwrap().revision,
            None,
        )
        .unwrap();
        assert_eq!(fixture.run(&["show", ":text.md"]), original.as_bytes());
        assert_eq!(
            fs::read(fixture.root.join("text.md")).unwrap(),
            working.as_bytes()
        );
    }

    #[test]
    fn unborn_and_partially_staged_changes_are_read_without_writing_index() {
        let fixture = Fixture::new();
        let repo = fixture.repo();
        let reader = Reader::default();
        assert!(reader
            .status(&repo, &fixture.git, false, false)
            .unwrap()
            .head
            .is_none());
        fixture.change("tracked.txt", "base\n");
        fixture.run(&["commit", "-qm", "base"]);
        fixture.change("tracked.txt", "index\n");
        fixture.write("tracked.txt", "disk\n");
        fixture.write("未跟踪 [x].txt", "new\n");
        let before = fs::read(fixture.root.join(".git/index")).unwrap();
        let status = reader.status(&repo, &fixture.git, true, false).unwrap();
        assert_eq!(status.branch.as_deref(), Some("main"));
        assert!(status
            .changes
            .iter()
            .any(|change| change.path == "tracked.txt"
                && change.index == 'M'
                && change.working == 'M'));
        assert!(status
            .changes
            .iter()
            .any(|change| change.path == "未跟踪 [x].txt" && change.working == '?'));
        for (kind, expected) in [(DiffKind::Staged, "+index"), (DiffKind::Working, "+disk")] {
            let diff = diff(
                &repo,
                &fixture.git,
                kind,
                "tracked.txt",
                None,
                (None, None),
                PATCH_PREVIEW_LIMIT,
            )
            .unwrap();
            assert!(diff.patch.contains(expected));
        }
        assert_eq!(fs::read(fixture.root.join(".git/index")).unwrap(), before);
        assert_eq!(
            fs::read_to_string(fixture.root.join("tracked.txt")).unwrap(),
            "disk\n"
        );
        assert!(diff(
            &repo,
            &fixture.git,
            DiffKind::Working,
            "../outside",
            None,
            (None, None),
            PATCH_PREVIEW_LIMIT
        )
        .is_err());
    }

    #[test]
    fn git_history_crosses_a_rename_and_reads_the_selected_commit() {
        let fixture = Fixture::new();
        fixture.change("old.md", "base\n");
        fixture.run(&["commit", "-qm", "base"]);
        fixture.run(&["mv", "--", "old.md", "新.md"]);
        let repo = fixture.repo();
        let reader = Reader::default();
        let changes = reader
            .status(&repo, &fixture.git, true, false)
            .unwrap()
            .changes;
        assert_eq!(changes[0].path, "新.md");
        assert_eq!(changes[0].old_path.as_deref(), Some("old.md"));
        fixture.run(&["commit", "-qm", "rename"]);
        let head = String::from_utf8(fixture.run(&["rev-parse", "HEAD"]))
            .unwrap()
            .trim()
            .to_owned();
        let scope = history_path(&repo, &fixture.root.join("新.md"), true).unwrap();
        let history = history(
            &repo,
            &fixture.git,
            Some(head.clone()),
            0,
            scope.as_ref(),
            None,
        )
        .unwrap();
        assert_eq!(
            history
                .commits
                .iter()
                .map(|commit| commit.subject.as_str())
                .collect::<Vec<_>>(),
            ["rename", "base"]
        );
        assert_eq!(history.total_commits, Some(2));
        assert_eq!(history.commits[0].file_path.as_deref(), Some("新.md"));
        assert_eq!(history.commits[1].file_path.as_deref(), Some("old.md"));
        fixture.run(&["commit", "--allow-empty", "-qm", "unrelated"]);
        let new_head = String::from_utf8(fixture.run(&["rev-parse", "HEAD"]))
            .unwrap()
            .trim()
            .to_owned();
        assert_eq!(
            history_count(&repo, &fixture.git, &new_head, None, None).unwrap(),
            Some(3)
        );
        assert_eq!(
            history_count(&repo, &fixture.git, &head, None, None).unwrap(),
            Some(2)
        );
        assert_eq!(
            history_count(&repo, &fixture.git, &new_head, scope.as_ref(), None).unwrap(),
            Some(2)
        );
        let files = commit_files(&repo, &fixture.git, &head, None).unwrap();
        assert_eq!(files[0].old_path.as_deref(), Some("old.md"));
        let patch = diff(
            &repo,
            &fixture.git,
            DiffKind::Commit,
            "新.md",
            Some("old.md"),
            (Some(&head), None),
            PATCH_PREVIEW_LIMIT,
        )
        .unwrap();
        assert!(patch.patch.contains("rename from old.md"));
        let first = RevisionFile {
            oid: history.commits[1].oid.clone(),
            path: "old.md".into(),
        };
        let second = RevisionFile {
            oid: head.clone(),
            path: "新.md".into(),
        };
        let compared = compare_versions(&repo, &fixture.git, &first, &second).unwrap();
        assert_eq!(compared.before.as_deref(), Some("base\n"));
        assert_eq!(compared.after.as_deref(), Some("base\n"));
        let missing = RevisionFile {
            path: "old.md".into(),
            ..second
        };
        let compared = compare_versions(&repo, &fixture.git, &first, &missing).unwrap();
        assert!(compared.after.is_none() && compared.summary.is_none());
    }

    #[test]
    fn merge_review_uses_the_selected_parent_for_paths_and_patch() {
        let fixture = Fixture::new();
        fixture.change("base.txt", "base\n");
        fixture.run(&["commit", "-qm", "base"]);
        let repo = fixture.repo();
        let root = current_head(&repo, &fixture.git).unwrap().unwrap();
        fixture.run(&["checkout", "-qb", "side"]);
        fixture.change("side.txt", "side change\n");
        fixture.run(&["commit", "-qm", "side"]);
        let side = current_head(&repo, &fixture.git).unwrap().unwrap();
        fixture.run(&["checkout", "-q", "main"]);
        fixture.change("main.txt", "main change\n");
        fixture.run(&["commit", "-qm", "main"]);
        fixture.run(&["merge", "--no-ff", "-qm", "merge", "side"]);
        let merge = current_head(&repo, &fixture.git).unwrap().unwrap();
        let history = history(&repo, &fixture.git, Some(merge.clone()), 0, None, None).unwrap();
        assert_eq!(history.commits[0].parents[1], side);
        let first = commit_files(&repo, &fixture.git, &merge, None).unwrap();
        let selected = commit_files(&repo, &fixture.git, &merge, Some(&side)).unwrap();
        assert_eq!(first[0].path, "side.txt");
        assert_eq!(selected[0].path, "main.txt");
        let patch = diff(
            &repo,
            &fixture.git,
            DiffKind::Commit,
            "main.txt",
            None,
            (Some(&merge), Some(&side)),
            PATCH_PREVIEW_LIMIT,
        )
        .unwrap();
        assert!(patch.patch.contains("+main change"));
        assert!(commit_files(&repo, &fixture.git, &merge, Some(&root)).is_err());

        fixture.run(&["tag", "side", &root]);
        fixture.run(&["tag", "-am", "release", "release", &merge]);
        let graph = graph_history(&repo, &fixture.git, Some(merge.clone()), 0).unwrap();
        assert_eq!(graph.commits[0].oid, merge);
        assert_eq!(graph.total_commits, Some(4));
        assert!(graph.commits[0]
            .graph
            .as_ref()
            .unwrap()
            .iter()
            .any(|line| line.contains('\\')));
        assert!(graph
            .references
            .iter()
            .any(|r| r.name == "side" && r.oid == side && r.tag.is_none()));
        assert!(graph
            .references
            .iter()
            .any(|r| r.name == "side" && r.oid == root && r.tag == Some(true)));
        assert!(graph
            .references
            .iter()
            .any(|r| r.name == "release" && r.oid == merge && r.tag == Some(true)));
        for _ in 1..HISTORY_PAGE {
            fixture.run(&["commit", "--allow-empty", "-qm", "after merge"]);
        }
        let tip = current_head(&repo, &fixture.git).unwrap();
        let first_page = graph_history(&repo, &fixture.git, tip.clone(), 0).unwrap();
        let second_page = graph_history(&repo, &fixture.git, tip, HISTORY_PAGE).unwrap();
        assert_eq!(first_page.next_offset, Some(HISTORY_PAGE));
        assert_eq!(first_page.commits.last().unwrap().oid, merge);
        assert_eq!(second_page.total_commits, Some(HISTORY_PAGE + 3));
        for (later, from_merge) in second_page.commits.iter().zip(graph.commits.iter().skip(1)) {
            assert_eq!(later.oid, from_merge.oid);
            assert_eq!(later.graph, from_merge.graph);
        }
    }

    #[test]
    fn history_tip_identifies_checkout_even_when_the_commit_does_not_move() {
        let fixture = Fixture::new();
        let repo = fixture.repo();
        let unborn = history_tip(&repo, &fixture.git, None).unwrap().unwrap();
        assert!(unborn.oid.is_none());
        assert_eq!(unborn.branch.as_deref(), Some("main"));
        fixture.change("tracked.txt", "original\n");
        fixture.run(&["commit", "-qm", "initial commit"]);
        let main = history_tip(&repo, &fixture.git, None).unwrap().unwrap();
        fixture.run(&["checkout", "-qb", "topic"]);
        let topic = history_tip(&repo, &fixture.git, None).unwrap().unwrap();
        assert_eq!(main.oid, topic.oid);
        assert_eq!(topic.branch.as_deref(), Some("topic"));
        fixture.run(&["tag", "-am", "release", "topic"]);
        fixture.run(&["commit", "--allow-empty", "-qm", "advance topic"]);
        let tag = HistoryReference {
            name: "topic".into(),
            tag: true,
        };
        let branch = HistoryReference {
            name: "topic".into(),
            tag: false,
        };
        assert_eq!(
            history_tip(&repo, &fixture.git, Some(&tag))
                .unwrap()
                .unwrap()
                .oid,
            main.oid
        );
        assert_ne!(
            history_tip(&repo, &fixture.git, Some(&branch))
                .unwrap()
                .unwrap()
                .oid,
            main.oid
        );
        fixture.run(&["checkout", "-q", "--detach"]);
        assert_eq!(
            history_tip(&repo, &fixture.git, None)
                .unwrap()
                .unwrap()
                .branch
                .as_deref(),
            Some("")
        );
        fixture.run(&["tag", "-d", "topic"]);
        assert!(history_tip(&repo, &fixture.git, Some(&tag))
            .unwrap()
            .is_none());
    }

    #[test]
    fn blame_checks_the_working_file_and_follows_a_rename() {
        let fixture = Fixture::new();
        let old_path = "旧 file.txt";
        fixture.change(old_path, "first line\nsecond line\n");
        fixture.run(&["commit", "-qm", "original name"]);
        let repo = fixture.repo();
        let original = current_head(&repo, &fixture.git).unwrap().unwrap();
        fixture.run(&["mv", "--", old_path, "new.txt"]);
        fixture.run(&["commit", "-qm", "rename"]);
        let scope = fixture.root.join("new.txt");
        let first = blame_line(&repo, &fixture.git, &scope, 1).unwrap().unwrap();
        assert_eq!(first.oid, original);
        assert_eq!(first.file_path.as_deref(), Some(old_path));
        std::fs::write(&scope, "first line\nuncommitted line\n").unwrap();
        assert!(blame_line(&repo, &fixture.git, &scope, 2)
            .unwrap()
            .is_none());
        let untracked = fixture.root.join("untracked.txt");
        std::fs::write(&untracked, "new line\n").unwrap();
        assert!(blame_line(&repo, &fixture.git, &untracked, 1)
            .unwrap()
            .is_none());
        fixture.run(&["add", "--", "untracked.txt"]);
        assert!(blame_line(&repo, &fixture.git, &untracked, 1)
            .unwrap()
            .is_none());
        assert!(blame_line(&repo, &fixture.git, &scope, 0).is_err());
        assert_eq!(blame_path(br#""old\tfile""#).as_deref(), Some("old\tfile"));
    }

    #[test]
    fn scoped_pagination_keeps_changes_before_a_rename() {
        let fixture = Fixture::new();
        for index in 0..HISTORY_PAGE + 2 {
            fixture.change("old.md", &format!("version {index}\n"));
            fixture.run(&["commit", "-qm", &format!("edit {index}")]);
        }
        fixture.run(&["mv", "--", "old.md", "新.md"]);
        fixture.run(&["commit", "-qm", "rename"]);
        fixture.change("新.md", "after the rename\n");
        fixture.run(&["commit", "-qm", "new name edit"]);
        let repo = fixture.repo();
        let scope = history_path(&repo, &fixture.root.join("新.md"), true).unwrap();
        let anchor = current_head(&repo, &fixture.git).unwrap();
        let first = history(&repo, &fixture.git, anchor.clone(), 0, scope.as_ref(), None).unwrap();
        assert_eq!(first.next_offset, Some(HISTORY_PAGE));
        let second = history(
            &repo,
            &fixture.git,
            anchor,
            HISTORY_PAGE,
            scope.as_ref(),
            None,
        )
        .unwrap();
        assert_eq!(second.total_commits, Some(HISTORY_PAGE + 4));
        assert_eq!(second.commits[0].subject, "edit 3");
        for commit in second.commits {
            assert_eq!(commit.file_path.as_deref(), Some("old.md"));
        }
    }

    #[test]
    fn history_search_crosses_pages_and_renames_and_keeps_scope() {
        let fixture = Fixture::new();
        fixture.change("old.md", "base\n");
        fixture.run(&[
            "-c",
            "user.name=Earlier [Author]",
            "commit",
            "-qm",
            "original",
            "-m",
            "Unique [migration]",
        ]);
        let initial = String::from_utf8(fixture.run(&["rev-parse", "HEAD"])).unwrap();
        fixture.run(&["mv", "--", "old.md", "new.md"]);
        fixture.run(&["commit", "-qm", "rename"]);
        for index in 0..HISTORY_PAGE + 1 {
            fixture.change("new.md", &format!("version {index}\n"));
            fixture.run(&["commit", "-qm", "later"]);
        }
        fixture.change("other.md", "other\n");
        fixture.run(&["commit", "-qm", "Unique [migration]"]);
        let repo = fixture.repo();
        let scope = history_path(&repo, &fixture.root.join("new.md"), true).unwrap();
        let anchor = current_head(&repo, &fixture.git).unwrap().unwrap();
        for (field, term) in [
            (HistorySearchField::Message, "[migration]"),
            (HistorySearchField::Author, "earlier [author]"),
            (HistorySearchField::Id, &initial[..9]),
        ] {
            let search = HistorySearch {
                field,
                term: term.into(),
                since: None,
                until: None,
            };
            let page = history(
                &repo,
                &fixture.git,
                Some(anchor.clone()),
                0,
                scope.as_ref(),
                Some(&search),
            )
            .unwrap();
            assert_eq!(page.total_commits, Some(1));
            assert_eq!(page.commits[0].oid, initial.trim());
            assert_eq!(page.commits[0].file_path.as_deref(), Some("old.md"));
        }
        let search = HistorySearch {
            field: HistorySearchField::Message,
            term: "".into(),
            since: None,
            until: Some("2000-01-01".into()),
        };
        assert_eq!(
            history_count(&repo, &fixture.git, &anchor, None, Some(&search)).unwrap(),
            Some(0)
        );
    }

    #[test]
    fn history_count_and_page_boundaries_use_the_same_anchor() {
        let fixture = Fixture::new();
        for index in 0..HISTORY_PAGE + 2 {
            fixture.run(&["commit", "--allow-empty", "-qm", &format!("commit {index}")]);
        }
        let repo = fixture.repo();
        let head = String::from_utf8(fixture.run(&["rev-parse", "HEAD"]))
            .unwrap()
            .trim()
            .to_owned();
        let first = history(&repo, &fixture.git, Some(head.clone()), 0, None, None).unwrap();
        assert_eq!(first.commits.len(), HISTORY_PAGE);
        assert_eq!(first.next_offset, Some(HISTORY_PAGE));
        assert_eq!(first.total_commits, None);
        assert_eq!(
            history_count(&repo, &fixture.git, &head, None, None).unwrap(),
            Some(HISTORY_PAGE + 2)
        );
        fixture.run(&["commit", "--allow-empty", "-qm", "new tip"]);
        let end = history(&repo, &fixture.git, Some(head), HISTORY_PAGE, None, None).unwrap();
        assert_eq!(end.commits[0].subject, "commit 1");
        assert_eq!(end.next_offset, None);
        assert_eq!(end.total_commits, Some(HISTORY_PAGE + 2));
    }

    #[test]
    fn directory_history_and_count_take_the_same_path_without_follow() {
        let fixture = Fixture::new();
        fs::create_dir(fixture.root.join("docs")).unwrap();
        fixture.change("docs/guide.md", "guide\n");
        fixture.run(&["commit", "-qm", "guide"]);
        fixture.change("top.txt", "top\n");
        fixture.run(&["commit", "-qm", "elsewhere"]);
        fixture.change("docs/guide.md", "guide revised\n");
        fixture.run(&["commit", "-qm", "guide revised"]);
        let repo = fixture.repo();
        let reader = Reader::default();
        let scope = fixture.root.join("docs");
        let ResultData::History(page) = reader
            .read(
                &repo,
                &scope,
                Query::History {
                    reference: None,
                    offset: 0,
                    scope_only: true,
                    search: None,
                    graph: false,
                },
            )
            .unwrap()
        else {
            panic!("Expected history");
        };
        assert_eq!(page.total_commits, Some(2));
        assert_eq!(
            page.commits
                .iter()
                .map(|commit| commit.subject.as_str())
                .collect::<Vec<_>>(),
            ["guide revised", "guide"]
        );
        assert!(matches!(
            reader.read(
                &repo,
                &scope,
                Query::HistoryCount {
                    anchor: page.anchor.unwrap(),
                    scope_only: true,
                    search: None,
                }
            ),
            Ok(ResultData::HistoryCount(Some(2)))
        ));
    }

    #[test]
    fn oversized_git_diffs_keep_a_bounded_summary_and_can_be_expanded() {
        let fixture = Fixture::new();
        fixture.write("large.txt", &"old line\n".repeat(30_000));
        fixture.run(&["add", "."]);
        fixture.run(&["commit", "-qm", "base"]);
        fixture.write("large.txt", &"new line\n".repeat(30_000));
        fixture.write("untracked.txt", &"new line\n".repeat(30_000));
        let repo = fixture.repo();
        for mode in [DiffKind::Working, DiffKind::Staged, DiffKind::Commit] {
            if matches!(mode, DiffKind::Staged) {
                fixture.run(&["add", "large.txt"]);
            }
            let commit = if matches!(mode, DiffKind::Commit) {
                fixture.run(&["commit", "-qm", "large change"]);
                Some(
                    String::from_utf8(fixture.run(&["rev-parse", "HEAD"]))
                        .unwrap()
                        .trim()
                        .to_owned(),
                )
            } else {
                None
            };
            let result = diff(
                &repo,
                &fixture.git,
                mode.clone(),
                "large.txt",
                None,
                (commit.as_deref(), None),
                PATCH_PREVIEW_LIMIT,
            )
            .unwrap();
            let summary = result.summary.unwrap();
            assert_eq!(result.limit_bytes, Some(PATCH_PREVIEW_LIMIT));
            assert!(result.patch.is_empty() && result.text.is_none());
            assert!(
                summary.contains("30000 insertions") && summary.contains("30000 deletions"),
                "{summary}"
            );
            let expanded = diff(
                &repo,
                &fixture.git,
                mode,
                "large.txt",
                None,
                (commit.as_deref(), None),
                PATCH_EXPANDED_LIMIT,
            )
            .unwrap();
            assert!(expanded.summary.is_none() && expanded.limit_bytes.is_none());
            assert_eq!(
                expanded
                    .patch
                    .lines()
                    .filter(|line| *line == "+new line")
                    .count(),
                30_000
            );
        }
        let untracked = diff(
            &repo,
            &fixture.git,
            DiffKind::Untracked,
            "untracked.txt",
            None,
            (None, None),
            PATCH_PREVIEW_LIMIT,
        )
        .unwrap();
        assert!(untracked.summary.is_some() && untracked.text.is_none());
    }

    #[test]
    fn expanded_query_still_has_a_hard_limit() {
        let fixture = Fixture::new();
        fixture.change("long-line.txt", &format!("{}\n", "a".repeat(600_000)));
        fixture.run(&["commit", "-qm", "base"]);
        fixture.write("long-line.txt", &format!("{}\n", "b".repeat(600_000)));
        fixture.write("new.txt", &"x".repeat(PATCH_EXPANDED_LIMIT));
        let repo = fixture.repo();
        let reader = Reader::default();
        let query = |kind_of_diff, path: &str, expanded| {
            let ResultData::Diff(result) = reader
                .read(
                    &repo,
                    &fixture.root,
                    Query::Diff {
                        kind_of_diff,
                        path: path.to_owned(),
                        old_path: None,
                        oid: None,
                        parent: None,
                        expanded,
                    },
                )
                .unwrap()
            else {
                panic!("expected a diff");
            };
            result
        };
        let preview = query(DiffKind::Untracked, "new.txt", false);
        assert_eq!(preview.limit_bytes, Some(PATCH_PREVIEW_LIMIT));
        let full = query(DiffKind::Untracked, "new.txt", true);
        assert_eq!(full.text.unwrap().len(), PATCH_EXPANDED_LIMIT);
        fixture.write("new.txt", &"x".repeat(PATCH_EXPANDED_LIMIT + 1));
        let over = query(DiffKind::Untracked, "new.txt", true);
        assert!(over.text.is_none() && over.patch.is_empty());
        assert_eq!(over.limit_bytes, Some(PATCH_EXPANDED_LIMIT));
        let over = query(DiffKind::Working, "long-line.txt", true);
        assert!(over.patch.is_empty() && over.text.is_none());
        assert_eq!(over.limit_bytes, Some(PATCH_EXPANDED_LIMIT));
        assert!(over.summary.unwrap().contains("1 insertion"));
    }

    #[test]
    fn local_branches_and_worktrees_validate_targets_before_writing() {
        let grant = Fixture::new();
        let project = grant.root.join("project");
        fs::create_dir(&project).unwrap();
        fs::rename(grant.root.join(".git"), project.join(".git")).unwrap();
        let fixture = Fixture {
            root: project,
            git: grant.git.clone(),
        };
        fixture.change("tracked.md", "first\n");
        fixture.change(".gitignore", "local.txt\n");
        fixture.run(&["commit", "-qm", "base"]);
        let repo = fixture.repo();
        let create = WorkspaceAction::CreateBranch {
            branch: "topic/feature".into(),
        };
        let plan = prepare(&repo, &create).unwrap();
        write(&repo, &create, &plan.revision, None).unwrap();
        assert!(prepare(&repo, &create).is_err());
        assert!(prepare(
            &repo,
            &WorkspaceAction::CreateBranch {
                branch: "-bad".into()
            }
        )
        .is_err());
        assert_eq!(list_branches(&repo).unwrap().current, "main");
        let switch = WorkspaceAction::SwitchBranch {
            branch: "topic/feature".into(),
        };
        fixture.write("tracked.md", "dirty\n");
        assert!(prepare(&repo, &switch)
            .unwrap_err()
            .contains("clean working tree"));
        fixture.write("tracked.md", "first\n");
        let stale = prepare(&repo, &switch).unwrap();
        fixture.run(&["switch", "-q", "topic/feature"]);
        fixture.change("tracked.md", "target\n");
        fixture.write("local.txt", "tracked on branch\n");
        fixture.run(&["add", "-f", "local.txt"]);
        fixture.run(&["commit", "-qm", "topic"]);
        fixture.run(&["switch", "-q", "main"]);
        assert!(write(&repo, &switch, &stale.revision, None).is_err());
        fixture.write("local.txt", "ignored local contents\n");
        let plan = prepare(&repo, &switch).unwrap();
        assert!(write(&repo, &switch, &plan.revision, None).is_err());
        assert_eq!(
            fs::read_to_string(fixture.root.join("local.txt")).unwrap(),
            "ignored local contents\n"
        );
        fs::remove_file(fixture.root.join("local.txt")).unwrap();
        write(
            &repo,
            &switch,
            &prepare(&repo, &switch).unwrap().revision,
            None,
        )
        .unwrap();
        assert_eq!(
            fs::read_to_string(fixture.root.join("tracked.md")).unwrap(),
            "target\n"
        );
        fixture.run(&["switch", "-q", "main"]);
        let destination = grant.root.join("topic worktree");
        let add = WorkspaceAction::AddWorktree {
            branch: "topic/feature".into(),
            path: destination.to_str().unwrap().into(),
        };
        let reviewed = prepare(&repo, &add).unwrap();
        fs::create_dir(&destination).unwrap();
        assert!(write(&repo, &add, &reviewed.revision, None).is_err());
        fs::remove_dir(&destination).unwrap();
        write(&repo, &add, &prepare(&repo, &add).unwrap().revision, None).unwrap();
        assert_eq!(
            fs::read_to_string(destination.join("tracked.md")).unwrap(),
            "target\n"
        );
        assert_eq!(
            fs::read_to_string(fixture.root.join("tracked.md")).unwrap(),
            "first\n"
        );
        let state = list_branches(&repo).unwrap();
        assert_eq!(state.current, "main");
        assert!(state
            .worktrees
            .iter()
            .any(
                |tree| tree.path.canonicalize().ok().as_deref() == Some(destination.as_path())
                    && tree.branch.as_deref() == Some("topic/feature")
            ));
        assert!(prepare(&repo, &switch)
            .unwrap_err()
            .contains("already checked out"));
        let rename = WorkspaceAction::RenameBranch {
            branch: "topic/feature".into(),
            name: "topic/renamed".into(),
        };
        assert!(prepare(&repo, &rename).is_err());
        let remove = WorkspaceAction::RemoveWorktree {
            path: destination.to_str().unwrap().into(),
        };
        let preview = prepare(&repo, &remove).unwrap();
        fixture.write(".git/info/exclude", "ignored-test.tmp\n");
        fs::write(destination.join("ignored-test.tmp"), "Ignored file\n").unwrap();
        assert!(write(&repo, &remove, &preview.revision, None).is_err());
        fs::remove_file(destination.join("ignored-test.tmp")).unwrap();
        write(
            &repo,
            &remove,
            &prepare(&repo, &remove).unwrap().revision,
            None,
        )
        .unwrap();
        assert!(!destination.exists());
        write(
            &repo,
            &rename,
            &prepare(&repo, &rename).unwrap().revision,
            None,
        )
        .unwrap();
        let delete = WorkspaceAction::DeleteBranch {
            branch: "topic/renamed".into(),
        };
        assert!(prepare(&repo, &delete).is_err());
        fixture.run(&["merge", "--ff-only", "topic/renamed"]);
        write(
            &repo,
            &delete,
            &prepare(&repo, &delete).unwrap().revision,
            None,
        )
        .unwrap();
        assert!(list_branches(&repo)
            .unwrap()
            .branches
            .iter()
            .all(|item| item.name != "topic/renamed"));
    }

    #[test]
    fn linked_worktrees_require_grants_covering_both_locations() {
        let fixture = Fixture::new();
        fixture.change("main.txt", "main\n");
        fixture.run(&["commit", "-qm", "base"]);
        let linked = fixture.root.join("linked");
        fixture.run(&["worktree", "add", "-qb", "feature", "linked"]);
        let main = fixture.repo();
        let worktree = Repository::discover(&fixture.root, &linked)
            .unwrap()
            .unwrap();
        assert_eq!(worktree.common, main.common);
        assert_ne!(worktree.metadata, main.metadata);
        assert_eq!(
            Reader::default()
                .status(&worktree, &fixture.git, false, false)
                .unwrap()
                .branch
                .as_deref(),
            Some("feature")
        );
        assert!(Repository::discover(&linked, &linked).is_err());
        let deeper = fixture.root.join("deeper");
        fs::create_dir(&deeper).unwrap();
        assert!(Repository::discover(&deeper, &deeper).unwrap().is_none());
    }

    #[test]
    fn prevents_shell_filters_and_alternates_from_entering_read_commands() {
        let fixture = Fixture::new();
        let repo = fixture.repo();
        fixture.run(&["config", "filter.example.clean", "example-command"]);
        assert!(Reader::default()
            .status(&repo, &fixture.git, false, false)
            .unwrap_err()
            .contains("configuration that Git Review does not support"));
        fixture.run(&["config", "--unset", "filter.example.clean"]);
        fixture.write(".git/objects/info/alternates", "outside\n");
        assert!(Reader::default()
            .status(&repo, &fixture.git, false, false)
            .unwrap_err()
            .contains("external object store"));
    }
}
