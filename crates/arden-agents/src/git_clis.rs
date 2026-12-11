//! Finding out whether Git and the host CLIs are installed, without changing anything (plan section
//! 5.8, #227).
//!
//! It looks the way agent detection does: it finds the program on `PATH`, asks it for its version
//! and, for a host CLI, whether it is signed in. Arden Code never installs, updates or signs in to
//! any of them. Changes does not read what is found here: it looks for `git` at each read.

use std::ffi::OsStr;

use arden_process::command::Arg;
use arden_process::resolve::{Lookup, Resolved};
use arden_process::supervisor::Supervisor;
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::detect::{VERSION_TIMEOUT, version_of};

/// Where a person gets Git. Changes' Get Git opens the same page.
pub const GIT_INSTALL_URL: &str = "https://git-scm.com/downloads";

/// Git, and the host CLIs Arden Code looks for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum GitCli {
    /// Git itself, `git`.
    Git,
    /// GitHub's CLI, `gh`.
    Gh,
    /// GitLab's CLI, `glab`.
    Glab,
}

impl GitCli {
    /// Every one, in the order they are shown: Git, then the host CLIs.
    pub const ALL: [Self; 3] = [Self::Git, Self::Gh, Self::Glab];

    /// The name of the program on `PATH`.
    #[must_use]
    pub const fn program(self) -> &'static str {
        match self {
            Self::Git => "git",
            Self::Gh => "gh",
            Self::Glab => "glab",
        }
    }

    /// Where a person installs it.
    #[must_use]
    pub const fn install_url(self) -> &'static str {
        match self {
            Self::Git => GIT_INSTALL_URL,
            Self::Gh => "https://cli.github.com",
            Self::Glab => "https://gitlab.com/gitlab-org/cli",
        }
    }
}

/// What was found about Git or a host CLI.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitCliDetection {
    pub cli: GitCli,
    pub installed: bool,
    /// The file that would be started.
    pub path: Option<String>,
    /// Its version, when it could be read.
    pub version: Option<String>,
    /// For a host CLI, whether it is signed in to at least one account, when it said so. Nothing
    /// else about the accounts is kept.
    pub signed_in: Option<bool>,
    /// Where to install it.
    pub install_url: String,
}

/// Looks for Git or one host CLI in the folders of `search_path`.
#[must_use]
pub fn detect(
    supervisor: &Supervisor,
    cli: GitCli,
    search_path: &OsStr,
    lookup: &Lookup,
) -> GitCliDetection {
    let found = lookup.find(cli.program(), search_path);
    GitCliDetection {
        cli,
        installed: found.is_some(),
        path: found
            .as_ref()
            .map(|program| program.path.display().to_string()),
        version: found
            .as_ref()
            .and_then(|program| version_of(supervisor, cli.program(), program)),
        signed_in: found
            .as_ref()
            .and_then(|program| signed_in_of(supervisor, cli, program)),
        install_url: cli.install_url().to_owned(),
    }
}

/// Looks for Git and every host CLI with the `PATH` of this process, the way the platform finds
/// programs.
#[must_use]
pub fn detect_all(supervisor: &Supervisor) -> Vec<GitCliDetection> {
    let search_path = std::env::var_os("PATH").unwrap_or_default();
    let lookup = Lookup::of_this_platform();
    GitCli::ALL
        .into_iter()
        .map(|cli| detect(supervisor, cli, &search_path, &lookup))
        .collect()
}

/// Whether a host CLI is signed in to at least one account. What it answers is kept out of the
/// logs: it names the accounts.
fn signed_in_of(supervisor: &Supervisor, cli: GitCli, program: &Resolved) -> Option<bool> {
    let status: &[Arg] = match cli {
        GitCli::Git => return None,
        GitCli::Gh => &[
            Arg::Literal("auth"),
            Arg::Literal("status"),
            Arg::Literal("--json"),
            Arg::Literal("hosts"),
            // Looking changes nothing, not even a token gh would refresh.
            Arg::Literal("--no-refresh"),
        ],
        GitCli::Glab => &[
            Arg::Literal("auth"),
            Arg::Literal("status"),
            Arg::Literal("--all"),
            Arg::Literal("--output"),
            Arg::Literal("json"),
        ],
    };
    let done = supervisor
        .run_private(
            &format!("{}-auth-status", cli.program()),
            program,
            status,
            VERSION_TIMEOUT,
        )
        .ok()?;
    // Only its standard output is its answer, from a program that ended by itself.
    if done.timed_out || done.exit_code.is_none() || !done.capture.is_whole() {
        return None;
    }
    parse_signed_in(&done.output)
}

/// Whether a host CLI is signed in to at least one account, from what its own status command
/// printed as JSON. Only each account's `state` is read: the rest, such as its user name, is never
/// kept. `gh` lists the accounts under each host, `glab` lists one entry per host.
#[must_use]
pub fn parse_signed_in(output: &str) -> Option<bool> {
    let answer: serde_json::Value = serde_json::from_str(output.trim()).ok()?;
    let accounts: Vec<&serde_json::Value> = match answer.get("hosts")? {
        serde_json::Value::Object(hosts) => hosts
            .values()
            .filter_map(serde_json::Value::as_array)
            .flatten()
            .collect(),
        serde_json::Value::Array(hosts) => hosts.iter().collect(),
        _ => return None,
    };
    Some(
        accounts.iter().any(|account| {
            account.get("state").and_then(serde_json::Value::as_str) == Some("success")
        }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_whether_gh_is_signed_in_to_any_account() {
        assert_eq!(
            parse_signed_in(
                r#"{"hosts":{"github.com":[{"state":"success","active":true,"host":"github.com","login":"ada","tokenSource":"keyring"}]}}"#
            ),
            Some(true)
        );
        assert_eq!(
            parse_signed_in(
                r#"{"hosts":{"github.com":[{"state":"error","active":true,"login":"ada"}],"ghe.example.com":[{"state":"success","active":true,"login":"ada"}]}}"#
            ),
            Some(true)
        );
        assert_eq!(
            parse_signed_in(r#"{"hosts":{"github.com":[{"state":"error","login":"ada"}]}}"#),
            Some(false)
        );
        assert_eq!(parse_signed_in(r#"{"hosts":{}}"#), Some(false));
    }

    #[test]
    fn reads_whether_glab_is_signed_in_to_any_instance() {
        assert_eq!(
            parse_signed_in(
                r#"{"hosts":[{"host":"gitlab.com","state":"success","user":"ada","api_endpoint":"https://gitlab.com/api/v4/","graphql_endpoint":"https://gitlab.com/api/graphql/"}]}"#
            ),
            Some(true)
        );
        assert_eq!(
            parse_signed_in(
                r#"{"hosts":[{"host":"gitlab.com","state":"error","error":"401 Unauthorized"}]}"#
            ),
            Some(false)
        );
    }

    #[test]
    fn says_nothing_when_the_answer_is_not_the_json_it_expects() {
        for output in [
            "",
            "no GitLab instances have been authenticated with glab; run `glab auth login` to authenticate",
            "unknown flag: --json",
            r#"{"loggedIn":true}"#,
            r#"{"hosts":"github.com"}"#,
        ] {
            assert_eq!(parse_signed_in(output), None, "{output:?}");
        }
    }

    #[cfg(windows)]
    mod on_windows {
        use std::fmt::Write as _;
        use std::fs;

        use super::*;

        fn supervisor() -> (Supervisor, tempfile::TempDir) {
            let logs = tempfile::tempdir().expect("a temporary folder");
            (
                Supervisor::new(logs.path().join("agents")).expect("a supervisor"),
                logs,
            )
        }

        /// A folder with one `.cmd` in it.
        fn bin(name: &str, script: &str) -> tempfile::TempDir {
            let bin = tempfile::tempdir().expect("a temporary folder");
            fs::write(bin.path().join(name), script).expect("a script");
            bin
        }

        fn look(supervisor: &Supervisor, cli: GitCli, bin: &tempfile::TempDir) -> GitCliDetection {
            detect(
                supervisor,
                cli,
                bin.path().as_os_str(),
                &Lookup::Extensions(".EXE;.CMD".into()),
            )
        }

        #[test]
        fn reports_git_with_its_path_and_version_and_nothing_about_signing_in() {
            let (supervisor, _logs) = supervisor();
            let bin = bin(
                "git.cmd",
                "@echo off\r\necho git version 2.56.1.windows.1\r\n",
            );

            let found = look(&supervisor, GitCli::Git, &bin);

            assert!(found.installed);
            assert_eq!(found.version.as_deref(), Some("2.56.1"));
            assert_eq!(
                found.path.as_deref(),
                Some(bin.path().join("git.cmd").display().to_string().as_str())
            );
            assert_eq!(found.signed_in, None);
            assert_eq!(found.install_url, "https://git-scm.com/downloads");
        }

        #[test]
        fn reports_a_program_that_is_not_installed() {
            let (supervisor, _logs) = supervisor();
            let empty = tempfile::tempdir().expect("a temporary folder");

            let found = look(&supervisor, GitCli::Glab, &empty);

            assert!(!found.installed);
            assert_eq!(found.path, None);
            assert_eq!(found.version, None);
            assert_eq!(found.signed_in, None);
            assert_eq!(found.install_url, "https://gitlab.com/gitlab-org/cli");
        }

        /// A host CLI that says its version, and answers its status command with `json` only when
        /// every argument in `asked` is where it says, such as `(3, "--json")`.
        fn host_script(version: &str, asked: &[(u8, &str)], json: &str) -> String {
            let checks = asked.iter().fold(String::new(), |mut checks, (at, flag)| {
                let _ = write!(checks, "if not \"%{at}\"==\"{flag}\" goto text\r\n");
                checks
            });
            format!(
                "@echo off\r\nif \"%1\"==\"auth\" goto auth\r\necho {version}\r\nexit /b 0\r\n:auth\r\n{checks}echo {json}\r\nexit /b 0\r\n:text\r\necho Logged in as ada-lovelace\r\nexit /b 1\r\n"
            )
        }

        #[test]
        fn says_whether_gh_is_signed_in_and_keeps_its_account_out_of_the_logs() {
            let (supervisor, logs) = supervisor();
            for (state, signed_in) in [("success", true), ("error", false)] {
                let bin = bin(
                    "gh.cmd",
                    &host_script(
                        "gh version 2.106.0 (2026-11-25)",
                        // Asked not to refresh a token, since looking changes nothing.
                        &[(3, "--json"), (5, "--no-refresh")],
                        &format!(
                            r#"{{"hosts":{{"github.com":[{{"state":"{state}","login":"ada-lovelace"}}]}}}}"#
                        ),
                    ),
                );

                let found = look(&supervisor, GitCli::Gh, &bin);

                assert_eq!(found.version.as_deref(), Some("2.106.0"));
                assert_eq!(found.signed_in, Some(signed_in), "{state}");
            }
            for entry in fs::read_dir(logs.path().join("agents")).expect("the logs") {
                let log = fs::read_to_string(entry.expect("a log").path()).expect("a log");
                assert!(!log.contains("ada-lovelace"), "{log}");
            }
        }

        #[test]
        fn says_whether_glab_is_signed_in_to_any_instance() {
            let (supervisor, _logs) = supervisor();
            let bin = bin(
                "glab.cmd",
                &host_script(
                    "glab 1.48.0 (a1b2c3d4)",
                    &[(4, "--output")],
                    r#"{"hosts":[{"host":"gitlab.com","state":"success","user":"ada-lovelace"}]}"#,
                ),
            );

            let found = look(&supervisor, GitCli::Glab, &bin);

            assert_eq!(found.version.as_deref(), Some("1.48.0"));
            assert_eq!(found.signed_in, Some(true));
        }
    }
}
