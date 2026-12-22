//! Keeping the computer awake: what Windows itself lists while it is held, and after.
#![cfg(windows)]

use std::process::Command;

use arden_windows::awake;

/// What `powercfg /requests` lists under `heading`, such as `SYSTEM:`. None when Windows does not
/// say: it tells administrators only, as the CI runners are.
fn requests(heading: &str) -> Option<String> {
    let listed = Command::new("powercfg")
        .arg("/requests")
        .output()
        .expect("powercfg runs");
    if !listed.status.success() {
        eprintln!("powercfg /requests needs an administrator, so only the calls are checked");
        return None;
    }
    let listed = String::from_utf8_lossy(&listed.stdout).into_owned();
    let is_heading = |line: &str| {
        line.ends_with(':')
            && line
                .chars()
                .all(|letter| letter == ':' || letter.is_ascii_uppercase())
    };
    assert!(
        listed.lines().any(|line| line.trim() == heading),
        "no {heading} in {listed}"
    );
    Some(
        listed
            .lines()
            .map(str::trim)
            .skip_while(|line| *line != heading)
            .skip(1)
            .take_while(|line| !is_heading(line))
            .collect::<Vec<_>>()
            .join("\n"),
    )
}

/// Whether Windows lists `reason` under `heading`, or `else_` when it does not say. The tests run at
/// the same time and Windows lists the requests of both, so no test's reason is part of another's.
fn lists(heading: &str, reason: &str, else_: bool) -> bool {
    requests(heading).map_or(else_, |listed| listed.contains(reason))
}

#[test]
fn the_computer_is_held_awake_and_not_its_screen_until_the_hold_is_dropped() {
    let reason = "Arden Code test: only the computer";

    let hold = awake::hold(false, reason).expect("held");
    assert!(lists("SYSTEM:", reason, true));
    assert!(!lists("DISPLAY:", reason, false));
    drop(hold);

    assert!(!lists("SYSTEM:", reason, false));
}

#[test]
fn the_screen_is_held_on_with_the_computer_when_asked() {
    let reason = "Arden Code test: the screen too";

    let hold = awake::hold(true, reason).expect("held");
    assert!(lists("SYSTEM:", reason, true));
    assert!(lists("DISPLAY:", reason, true));
    drop(hold);

    assert!(!lists("SYSTEM:", reason, false));
    assert!(!lists("DISPLAY:", reason, false));
}
