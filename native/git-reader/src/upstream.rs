use super::{args, oid, Repository, STATUS_LIMIT};
use std::{ffi::OsString, path::Path};

#[derive(Debug)]
pub struct Upstream {
    pub tracking: String,
    pub reference: String,
    pub label: String,
    pub host: String,
    url: String,
    protocol: &'static str,
}

fn config(repo: &Repository, git: &Path, key: &str) -> Result<Option<String>, String> {
    let value = repo.run(git, &args(["config", "--null", "--list"]), STATUS_LIMIT)?;
    let mut entries = value.split(|byte| *byte == 0).filter_map(|entry| {
        let split = entry.iter().position(|byte| *byte == b'\n')?;
        (&entry[..split] == key.as_bytes()).then(|| std::str::from_utf8(&entry[split + 1..]))
    });
    let result = entries
        .next()
        .transpose()
        .map_err(|_| "The Git remote configuration is not UTF-8.")?;
    if entries.next().is_some() {
        return Err(
            "This Git remote has several configured values. Use your configured Git client.".into(),
        );
    }
    Ok(result.map(str::to_owned))
}

pub fn current(
    repo: &Repository,
    git: &Path,
    branch: &str,
    push: bool,
) -> Result<Upstream, String> {
    if branch.is_empty() {
        return Err("Check out a local branch with an upstream first.".into());
    }
    let remote = config(repo, git, &format!("branch.{branch}.remote"))?
        .filter(|name| {
            !name.is_empty()
                && !name.starts_with(['-', '.'])
                && name
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
        })
        .ok_or("Set a named upstream remote in Git before synchronizing.")?;
    let reference = config(repo, git, &format!("branch.{branch}.merge"))?
        .filter(|value| value.starts_with("refs/heads/"))
        .ok_or("This branch has no upstream branch.")?;
    repo.run(git, &args(["check-ref-format", &reference]), 256)?;
    let upstream_branch = &reference["refs/heads/".len()..];
    let tracking = format!("refs/remotes/{remote}/{upstream_branch}");
    repo.run(git, &args(["check-ref-format", &tracking]), 256)?;
    let label = format!("{remote}/{upstream_branch}");
    let push_url = if push {
        config(repo, git, &format!("remote.{remote}.pushurl"))?
    } else {
        None
    };
    let url = match push_url {
        Some(url) => url,
        None => config(repo, git, &format!("remote.{remote}.url"))?
            .ok_or("The upstream remote has no URL.")?,
    };
    let keys = repo.run(
        git,
        &args(["config", "--name-only", "--null", "--list"]),
        STATUS_LIMIT,
    )?;
    if keys.split(|byte| *byte == 0).any(|key| {
        let lower = String::from_utf8_lossy(key).to_ascii_lowercase();
        lower.starts_with("url.")
            || lower.starts_with("http.")
            || lower.starts_with("credential.")
            || lower == "core.sshcommand"
            || (push
                && matches!(
                    lower.as_str(),
                    "core.hookspath" | "push.pushoption" | "push.gpgsign"
                ))
    }) {
        return Err("This repository uses custom transport or push settings. Use your configured Git client.".into());
    }
    if push && std::fs::symlink_metadata(repo.common.join("hooks/pre-push")).is_ok() {
        return Err(
            "This repository uses a pre-push hook. Push using your configured Git client.".into(),
        );
    }
    let (protocol, host) = endpoint(&url)?;
    Ok(Upstream {
        tracking,
        reference,
        label,
        host,
        url,
        protocol,
    })
}

fn endpoint(url: &str) -> Result<(&'static str, String), String> {
    let invalid =
        || "Use HTTPS, SSH, or an HTTP loopback remote without embedded credentials.".to_owned();
    if url.len() > 4096
        || !url
            .bytes()
            .all(|byte| byte.is_ascii_graphic() && !b"\\\"'`?#".contains(&byte))
    {
        return Err(invalid());
    }
    let (protocol, authority) = if let Some((scheme, location)) = url.split_once("://") {
        let (authority, path) = location.split_once('/').ok_or_else(invalid)?;
        if path.is_empty() {
            return Err(invalid());
        }
        (
            match scheme {
                "https" => "https",
                "http" => "http",
                "ssh" => "ssh",
                _ => return Err(invalid()),
            },
            authority,
        )
    } else {
        let (authority, path) = url.split_once(':').ok_or_else(invalid)?;
        if path.is_empty() || !authority.contains('@') {
            return Err(invalid());
        }
        ("ssh", authority)
    };
    let server = match authority.split_once('@') {
        Some((user, server))
            if protocol == "ssh"
                && !user.is_empty()
                && !user.starts_with('-')
                && user
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte)) =>
        {
            server
        }
        Some(_) => return Err(invalid()),
        None => authority,
    };
    let host = if let Some(ipv6) = server.strip_prefix('[') {
        let (host, suffix) = ipv6.split_once(']').ok_or_else(invalid)?;
        host.parse::<std::net::Ipv6Addr>().map_err(|_| invalid())?;
        if !suffix.is_empty()
            && suffix
                .strip_prefix(':')
                .and_then(|port| port.parse::<u16>().ok())
                .is_none()
        {
            return Err(invalid());
        }
        host
    } else {
        let (host, port) = server
            .split_once(':')
            .map_or((server, None), |(host, port)| (host, Some(port)));
        if host.is_empty()
            || host.starts_with('-')
            || !host
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b".-".contains(&byte))
            || port.is_some_and(|port| port.parse::<u16>().is_err())
        {
            return Err(invalid());
        }
        host
    };
    if protocol == "http" && !matches!(host, "127.0.0.1" | "localhost" | "::1") {
        return Err(invalid());
    }
    Ok((protocol, server.into()))
}

impl Upstream {
    pub fn reviewed_url(&self, repo: &Repository, git: &Path) -> Result<String, String> {
        let digest = repo.run_with_input(
            git,
            &args(["hash-object", "--stdin"]),
            256,
            self.url.as_bytes().to_vec(),
        )?;
        Ok(oid(std::str::from_utf8(&digest)
            .map_err(|_| "Could not verify the remote URL.")?
            .trim())?
        .into())
    }

    pub fn tip(&self, repo: &Repository, git: &Path) -> Result<Option<String>, String> {
        let reference = format!("{}^{{commit}}", self.tracking);
        let raw = repo.run(git, &args(["rev-parse", "--revs-only", &reference]), 256)?;
        let text = std::str::from_utf8(&raw)
            .map_err(|_| "Could not read the fetched branch.")?
            .trim();
        if text.is_empty() {
            return Ok(None);
        }
        Ok(Some(oid(text)?.into()))
    }

    pub fn fetch(&self, repo: &Repository, git: &Path) -> Result<(), String> {
        let fetch = format!("+{}:{}", self.reference, self.tracking);
        self.run(
            repo,
            git,
            &args([
                "fetch",
                "--no-tags",
                "--no-prune",
                "--no-recurse-submodules",
                "--no-write-fetch-head",
                "--no-auto-gc",
                "--refmap=",
                "--",
                &self.url,
                &fetch,
            ]),
        )
    }

    pub fn push(&self, repo: &Repository, git: &Path, head: &str) -> Result<(), String> {
        let push = format!("{head}:{}", self.reference);
        self.run(
            repo,
            git,
            &args([
                "push",
                "--porcelain",
                "--no-follow-tags",
                "--no-recurse-submodules",
                "--",
                &self.url,
                &push,
            ]),
        )
    }

    pub fn remote_tip(&self, repo: &Repository, git: &Path) -> Result<Option<String>, String> {
        let output = self.output(
            repo,
            git,
            &args(["ls-remote", "--refs", "--", &self.url, &self.reference]),
        )?;
        let text =
            std::str::from_utf8(&output).map_err(|_| "Could not read the remote reference.")?;
        if text.is_empty() {
            return Ok(None);
        }
        let (id, reference) = text
            .trim_end()
            .split_once('\t')
            .ok_or("Could not read the remote reference.")?;
        if reference != self.reference {
            return Err("Git returned an unexpected remote reference.".into());
        }
        Ok(Some(oid(id)?.to_owned()))
    }

    fn run(&self, repo: &Repository, git: &Path, arguments: &[OsString]) -> Result<(), String> {
        self.output(repo, git, arguments).map(|_| ())
    }

    fn output(
        &self,
        repo: &Repository,
        git: &Path,
        arguments: &[OsString],
    ) -> Result<Vec<u8>, String> {
        let mut options = args([
            "-c",
            "credential.helper=",
            "-c",
            "http.followRedirects=false",
            "-c",
            "http.sslVerify=true",
            "-c",
            "http.lowSpeedLimit=1",
            "-c",
            "http.lowSpeedTime=60",
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "submodule.recurse=false",
        ])
        .to_vec();
        options.extend_from_slice(arguments);
        repo.run_network(git, &options, STATUS_LIMIT, self.protocol)
            .map_err(|error| error.replace(&self.url, &self.host))
    }
}

#[cfg(test)]
mod tests {
    use super::endpoint;

    #[test]
    fn accepts_explicit_transports_and_rejects_credentials_and_custom_helpers() {
        for (url, protocol) in [
            ("https://example.test/team/project.git", "https"),
            ("git@example.test:team/project.git", "ssh"),
            ("ssh://git@example.test:2222/team/project.git", "ssh"),
            ("http://[::1]:1444/project.git", "http"),
        ] {
            assert_eq!(endpoint(url).unwrap().0, protocol);
        }
        for url in [
            "ext::custom-command",
            "file:///private/repo.git",
            "http://example.test/project.git",
            "https://user:password@example.test/project.git",
            "https://example.test/project?token=secret",
            "https://example.test:bad/project.git",
            "ssh://-options@example.test/project.git",
        ] {
            assert!(endpoint(url).is_err(), "{url}");
        }
    }
}
