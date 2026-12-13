use super::*;

#[derive(Debug, Serialize)]
pub struct Endpoints {
    head: Option<String>,
    branch: String,
    pub(super) references: Vec<Reference>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Trees {
    pub(super) left_count: usize,
    pub(super) right_count: usize,
    pub(super) changes: Vec<Change>,
}

pub(super) fn endpoints(repo: &Repository, git: &Path) -> Result<Endpoints, String> {
    Ok(Endpoints {
        head: current_head(repo, git)?,
        branch: current_branch(repo, git)?,
        references: references(repo, git)?,
    })
}

pub(super) fn commits_only(
    repo: &Repository,
    git: &Path,
    left: &str,
    right: &str,
) -> Result<(), String> {
    for id in [oid(left)?, oid(right)?] {
        let actual = repo.run(git, &args(["cat-file", "-t", id]), 64)?;
        if actual != b"commit\n" {
            return Err("Select two Git commits.".into());
        }
    }
    Ok(())
}

pub(super) fn trees(
    repo: &Repository,
    git: &Path,
    left: &str,
    right: &str,
) -> Result<Trees, String> {
    commits_only(repo, git, left, right)?;
    let range = format!("{left}...{right}");
    let output = repo.run(
        git,
        &args(["rev-list", "--left-right", "--count", &range, "--"]),
        128,
    )?;
    let counts: Vec<usize> = String::from_utf8_lossy(&output)
        .split_ascii_whitespace()
        .map(str::parse)
        .collect::<Result<_, _>>()
        .map_err(|_| "Could not read the Git comparison counts.")?;
    let [left_count, right_count] = counts.as_slice() else {
        return Err("Could not read the Git comparison counts.".into());
    };
    let output = repo.run(
        git,
        &args([
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--name-status",
            "-z",
            "--ignore-submodules=all",
            "-M",
            left,
            right,
            "--",
        ]),
        STATUS_LIMIT,
    )?;
    Ok(Trees {
        left_count: *left_count,
        right_count: *right_count,
        changes: parse_name_status(&output)?,
    })
}

pub(super) fn commits(
    repo: &Repository,
    git: &Path,
    left: &str,
    right: &str,
    right_side: bool,
    offset: usize,
) -> Result<Vec<Commit>, String> {
    if offset > HISTORY_MAX_OFFSET {
        return Err("Git comparison exceeds the history review limit.".into());
    }
    commits_only(repo, git, left, right)?;
    let range = if right_side {
        format!("{left}..{right}")
    } else {
        format!("{right}..{left}")
    };
    let output = repo.run(
        git,
        &args([
            "log",
            "-z",
            "--no-notes",
            "--no-show-signature",
            "--format=%H%x00%h%x00%an%x00%aI%x00%s%x00%P",
            &format!("--max-count={HISTORY_PAGE}"),
            &format!("--skip={offset}"),
            &range,
            "--",
        ]),
        512 * 1024,
    )?;
    if output.is_empty() {
        return Ok(Vec::new());
    }
    let fields: Vec<_> = nul_fields(&output).collect();
    let (rows, remainder) = fields.as_chunks::<6>();
    if !remainder.is_empty() {
        return Err("Could not read the Git comparison history.".into());
    }
    rows.iter().map(|row| history_commit(row, None)).collect()
}

pub(super) fn patch(
    repo: &Repository,
    git: &Path,
    left: &str,
    right: &str,
    path: &str,
    old: Option<&str>,
    expanded: bool,
) -> Result<Diff, String> {
    commits_only(repo, git, left, right)?;
    // These are paths inside committed trees. The current checkout can have
    // different types at the same paths, including a symlink in a parent.
    repository::validate_relative_path(path)?;
    if let Some(old) = old {
        repository::validate_relative_path(old)?;
    }
    patch_for_paths(
        repo,
        git,
        args(["diff", left, right]),
        path,
        old,
        if expanded {
            PATCH_EXPANDED_LIMIT
        } else {
            PATCH_PREVIEW_LIMIT
        },
    )
}
