use super::*;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OperationReport {
    pub failure: Option<OperationFailure>,
    pub branch_before: String,
    pub head_before: Option<String>,
    pub branch_after: Option<String>,
    pub head_after: Option<String>,
    pub reference: Option<ReferenceUpdate>,
    pub remote_reference: Option<ReferenceUpdate>,
    pub changed_files: Option<Vec<Change>>,
    pub pending_files: Option<Vec<Change>>,
    pub verification_notes: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct OperationFailure {
    pub step: &'static str,
    pub message: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReferenceUpdate {
    name: String,
    before: Option<ObservedTip>,
    after: Option<ObservedTip>,
}

#[derive(Debug, Serialize)]
struct ObservedTip {
    oid: Option<String>,
}

pub(super) fn reports(action: &WorkspaceAction) -> bool {
    matches!(
        action,
        WorkspaceAction::FetchUpstream
            | WorkspaceAction::PushUpstream
            | WorkspaceAction::FastForwardUpstream
            | WorkspaceAction::SwitchBranch { .. }
    )
}

pub fn write_reported(
    repo: &Repository,
    action: &WorkspaceAction,
    expected: &str,
    message: Option<&str>,
) -> Result<WorkspaceResult, String> {
    let git = process::executable(&repo.worktree)?;
    let reviewed =
        plan(repo, &git, action).map_err(|error| format!("Review Git state: {error}"))?;
    if reviewed.revision != expected {
        return Err(
            "Review Git state: The reviewed Git state changed. Review it again before proceeding."
                .into(),
        );
    }
    if reports(action) {
        let operation = execute(repo, &git, action, &reviewed);
        return Ok(WorkspaceResult {
            commit: None,
            conflicts: Vec::new(),
            operation: Some(operation),
        });
    }
    write_reviewed(repo, &git, action, reviewed, message)
}

fn observe<T>(result: Result<T, String>, notes: &mut Vec<String>, label: &str) -> Option<T> {
    match result {
        Ok(value) => Some(value),
        Err(error) => {
            notes.push(format!("{label}: {error}"));
            None
        }
    }
}

pub(super) fn execute(
    repo: &Repository,
    git: &Path,
    action: &WorkspaceAction,
    reviewed: &WorkspacePlan,
) -> OperationReport {
    let mut notes = Vec::new();
    let endpoint = reviewed.upstream.as_ref();
    let mut remote_reference =
        if let (WorkspaceAction::PushUpstream, Some((remote, _))) = (action, endpoint) {
            Some(ReferenceUpdate {
                name: format!("{} · {}", remote.host, remote.reference),
                before: observe(
                    remote.remote_tip(repo, git),
                    &mut notes,
                    "Read remote before push",
                )
                .map(|oid| ObservedTip { oid }),
                after: None,
            })
        } else {
            None
        };
    let perform = || -> Result<(&'static str, Result<(), String>), String> {
        let switch = |options: &[OsString]| worktree_command(repo, git, options).map(|_| ());
        Ok(match action {
            WorkspaceAction::SwitchBranch { branch } => (
                "Switch branch",
                switch(&args([
                    "switch",
                    "--no-guess",
                    "--no-overwrite-ignore",
                    "--no-recurse-submodules",
                    "--",
                    branch,
                ])),
            ),
            WorkspaceAction::FetchUpstream => (
                "Fetch tracking reference",
                endpoint
                    .ok_or("The reviewed upstream is unavailable.")?
                    .0
                    .fetch(repo, git),
            ),
            WorkspaceAction::PushUpstream => {
                let head = reviewed
                    .head
                    .as_deref()
                    .ok_or("The reviewed HEAD is unavailable.")?;
                let remote = &endpoint.ok_or("The reviewed upstream is unavailable.")?.0;
                let before = remote_reference
                    .as_ref()
                    .and_then(|reference| reference.before.as_ref())
                    .and_then(|tip| tip.oid.as_deref());
                if plan(repo, git, action)?.revision != reviewed.revision {
                    return Err("HEAD, the index or the configured upstream changed. Review the current state.".into());
                }
                (
                    "Push reviewed commit",
                    if before == Some(head) {
                        Ok(())
                    } else {
                        remote.push(repo, git, head)
                    },
                )
            }
            WorkspaceAction::FastForwardUpstream => {
                let target = endpoint
                    .and_then(|(_, tip)| tip.as_deref())
                    .ok_or("The fetched reference is unavailable.")?;
                (
                    "Fast-forward working tree",
                    switch(&args([
                        "merge",
                        "--ff-only",
                        "--no-edit",
                        "--no-overwrite-ignore",
                        "--no-autostash",
                        target,
                    ])),
                )
            }
            _ => unreachable!(),
        })
    };
    let failure = match perform() {
        Ok((step, result)) => result
            .err()
            .map(|message| OperationFailure { step, message }),
        Err(message) => Some(OperationFailure {
            step: "Review Git state",
            message,
        }),
    };
    let branch_after = observe(current_branch(repo, git), &mut notes, "Read current branch");
    let head_after = observe(current_head(repo, git), &mut notes, "Read current HEAD");
    let reference = endpoint.map(|(remote, before)| ReferenceUpdate {
        name: remote.tracking.clone(),
        before: Some(ObservedTip {
            oid: before.clone(),
        }),
        after: observe(remote.tip(repo, git), &mut notes, "Read tracking reference")
            .map(|oid| ObservedTip { oid }),
    });
    if let (Some(remote_reference), Some((remote, _))) = (&mut remote_reference, endpoint) {
        remote_reference.after = observe(
            remote.remote_tip(repo, git),
            &mut notes,
            "Verify remote branch",
        )
        .map(|oid| ObservedTip { oid });
    }
    let after_commit = head_after.as_ref().and_then(Option::as_deref);
    let changed_files = if action.touches_worktree() {
        match (reviewed.head.as_deref(), after_commit) {
            (Some(before), Some(after)) => observe(
                repo.run(
                    git,
                    &args([
                        "diff",
                        "--no-ext-diff",
                        "--no-textconv",
                        "--name-status",
                        "-z",
                        "--ignore-submodules=all",
                        "-M",
                        before,
                        after,
                        "--",
                    ]),
                    STATUS_LIMIT,
                )
                .and_then(|output| super::super::parse_name_status(&output)),
                &mut notes,
                "Read changed checkout paths",
            ),
            _ => None,
        }
    } else {
        None
    };
    let pending_files = if action.touches_worktree() {
        observe(
            status(repo, git).map(|status| status.changes),
            &mut notes,
            "Read status after checkout",
        )
    } else {
        None
    };
    let failure = failure.or_else(|| {
        let verified = match action {
            WorkspaceAction::SwitchBranch { branch } => branch_after.as_ref() == Some(branch) && after_commit == reviewed.switch_target.as_deref(),
            WorkspaceAction::FastForwardUpstream => after_commit.is_some() && after_commit == endpoint.and_then(|(_, tip)| tip.as_deref()),
            WorkspaceAction::FetchUpstream => reference.as_ref().and_then(|state| state.after.as_ref()).is_some_and(|tip| tip.oid.is_some()),
            WorkspaceAction::PushUpstream => remote_reference.as_ref().and_then(|state| state.after.as_ref()).and_then(|tip| tip.oid.as_deref()) == reviewed.head.as_deref(),
            _ => unreachable!(),
        };
        (!verified).then(|| OperationFailure {
            step: "Verify result",
            message: "The current Git state could not be confirmed at the expected revision. Inspect the recorded state before continuing.".into(),
        })
    });
    OperationReport {
        failure,
        branch_before: reviewed.branch.clone(),
        head_before: reviewed.head.clone(),
        branch_after,
        head_after: head_after.flatten(),
        reference,
        remote_reference,
        changed_files,
        pending_files,
        verification_notes: notes,
    }
}
