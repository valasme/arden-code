//! Records which commit this build was made from, and when that commit was made, so that About
//! and the bug report template can say exactly what is running.

use std::process::Command;

fn git(arguments: &[&str]) -> Option<String> {
    let output = Command::new("git").args(arguments).output().ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8(output.stdout).ok()?;
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_owned())
}

/// Where Git keeps `name` (such as `HEAD` or `refs/heads/main`) for this checkout, as an absolute
/// path, whether or not it exists yet.
fn git_path(name: &str) -> Option<String> {
    git(&["rev-parse", "--path-format=absolute", "--git-path", name])
}

fn main() {
    // The date is the commit's, not today's, so that building twice gives the same answer.
    let commit = git(&["rev-parse", "--short=12", "HEAD"]).unwrap_or_else(|| "unknown".to_owned());
    let date = git(&["show", "-s", "--format=%cs", "HEAD"]).unwrap_or_else(|| "unknown".to_owned());
    println!("cargo:rustc-env=ARDEN_BUILD_COMMIT={commit}");
    println!("cargo:rustc-env=ARDEN_BUILD_DATE={date}");

    // A new commit or a checkout changes HEAD, the branch it points to, or packed-refs. Git says
    // where those are: in a linked worktree HEAD is in the worktree's own folder under .git, and the
    // branches and packed-refs are in the main one.
    let mut watched = vec![git_path("HEAD"), git_path("packed-refs")];
    if let Some(branch) = git(&["symbolic-ref", "-q", "HEAD"]) {
        watched.push(git_path(&branch));
    }
    for path in watched.into_iter().flatten() {
        println!("cargo:rerun-if-changed={path}");
    }
    println!("cargo:rerun-if-changed=build.rs");
}
