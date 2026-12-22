//! Contracts between the Rust app crate, its Tauri configuration and the generated UI bindings.

use std::fs;
use std::path::{Path, PathBuf};

use arden_settings::settings::Theme;

fn crate_dir() -> &'static Path {
    Path::new(env!("CARGO_MANIFEST_DIR"))
}

fn read_tauri_conf() -> serde_json::Value {
    let text = fs::read_to_string(crate_dir().join("tauri.conf.json"))
        .expect("tauri.conf.json is readable");
    serde_json::from_str(&text).expect("tauri.conf.json is valid JSON")
}

#[test]
fn tauri_config_matches_the_product_identity() {
    let conf = read_tauri_conf();
    assert_eq!(conf["productName"], arden_core::APP_NAME);
    assert_eq!(conf["identifier"], arden_core::APP_IDENTIFIER);
    assert_eq!(conf["mainBinaryName"], "arden-code");
    assert_eq!(conf["app"]["windows"][0]["title"], arden_core::APP_NAME);
}

#[test]
fn tauri_config_uses_the_isolation_pattern() {
    let conf = read_tauri_conf();
    assert_eq!(conf["app"]["security"]["pattern"]["use"], "isolation");
}

#[test]
fn tauri_config_sets_a_strict_content_security_policy() {
    let conf = read_tauri_conf();
    let csp = conf["app"]["security"]["csp"]
        .as_str()
        .expect("csp is a string");
    assert!(csp.contains("default-src 'self'"), "csp: {csp}");
    assert!(!csp.contains("unsafe-eval"), "csp: {csp}");
    assert!(
        !csp.contains("https:"),
        "csp must not allow remote origins: {csp}"
    );
    // Tauri reaches Rust through this local origin on Windows; nothing else may be remote.
    assert!(
        !csp.replace("http://ipc.localhost", "").contains("http:"),
        "csp must not allow remote origins: {csp}"
    );
}

/// The name and return type of every `#[tauri::command]` function in the app crate's sources.
fn commands_and_their_return_types() -> Vec<(String, String)> {
    let mut commands = Vec::new();
    for entry in fs::read_dir(crate_dir().join("src")).expect("src is readable") {
        let path = entry.expect("a source file").path();
        if path.extension().is_none_or(|extension| extension != "rs") {
            continue;
        }
        let source = fs::read_to_string(&path).expect("the source is readable");
        for (_, rest) in source
            .match_indices("#[tauri::command")
            .map(|(at, _)| source.split_at(at))
        {
            let function = &rest[rest.find("pub ").expect("a command is public")..];
            let signature = &function[..function.find('{').expect("a body")];
            let name = signature
                .split("fn ")
                .nth(1)
                .and_then(|after| after.split(['(', '<']).next())
                .unwrap_or_default()
                .to_owned();
            let returns = signature
                .rsplit_once("->")
                .map_or("()", |(_, returns)| returns)
                .trim()
                .to_owned();
            commands.push((name, returns));
        }
    }
    commands
}

/// ADR 0008: every command returns `Result<T, AppError>`, so the UI handles every one the same way.
#[test]
fn every_command_returns_a_result_with_an_app_error() {
    let commands = commands_and_their_return_types();
    assert!(
        commands.len() > 20,
        "the scan found only {} commands",
        commands.len()
    );

    let without: Vec<String> = commands
        .iter()
        .filter(|(_, returns)| !(returns.starts_with("Result<") && returns.ends_with("AppError>")))
        .map(|(name, returns)| format!("{name} -> {returns}"))
        .collect();
    assert!(
        without.is_empty(),
        "commands without Result<_, AppError>: {without:#?}"
    );
}

#[test]
fn committed_bindings_match_the_rust_commands() {
    // A folder of this test's own: two runs at once, or a file left by another, cannot mix (F-434).
    let folder = tempfile::tempdir().expect("a temporary folder");
    let generated: PathBuf = folder.path().join("bindings.ts");
    arden_desktop_lib::export_bindings(&generated).expect("bindings export");

    let committed = crate_dir().join("../src/ipc/bindings.ts");
    let expected = fs::read_to_string(&generated).expect("generated bindings are readable");
    let actual = fs::read_to_string(&committed)
        .expect("apps/desktop/src/ipc/bindings.ts exists; run `pnpm bindings`");

    assert_eq!(
        actual.replace("\r\n", "\n"),
        expected.replace("\r\n", "\n"),
        "bindings.ts has drifted from the Rust commands; run `pnpm bindings` and commit the result"
    );
}

/// The names of the commands the UI calls in generated bindings.
fn bound_commands(bindings: &str) -> std::collections::BTreeSet<String> {
    bindings
        .split("__TAURI_INVOKE<")
        .skip(1)
        .filter_map(|call| {
            let name = &call[call.find(">(\"")? + 3..];
            Some(name[..name.find('"')?].to_owned())
        })
        .collect()
}

/// A release build registers the one list of commands; a debug build, where the bindings are made,
/// adds only the ones that make test data and failures on purpose.
#[test]
fn a_release_build_has_every_command_in_the_bindings_but_the_debug_ones() {
    let generated: PathBuf = std::env::temp_dir().join("arden-code-bindings-release-check.ts");
    arden_desktop_lib::export_bindings(&generated).expect("bindings export");
    let bound = bound_commands(&fs::read_to_string(&generated).expect("readable"));
    let release: std::collections::BTreeSet<String> = arden_desktop_lib::release_command_names()
        .into_iter()
        .map(str::to_owned)
        .collect();
    assert!(release.len() > 50, "only {} commands found", release.len());

    let missing: Vec<_> = release.difference(&bound).collect();
    assert!(missing.is_empty(), "registered but not bound: {missing:?}");
    let debug_only: Vec<_> = bound.difference(&release).collect();
    assert_eq!(
        debug_only,
        [
            "debug_fail",
            "debug_fill_session",
            "debug_panic",
            "debug_spawn_sleeper"
        ],
        "only the commands that make test data and failures are left out of a release build"
    );
}

#[test]
fn committed_defaults_match_the_settings_defaults() {
    let committed = crate_dir().join("../src/ipc/defaults.gen.ts");
    let actual = fs::read_to_string(&committed)
        .expect("apps/desktop/src/ipc/defaults.gen.ts exists; run `pnpm bindings`");

    assert_eq!(
        actual.replace("\r\n", "\n"),
        arden_desktop_lib::defaults_module(),
        "defaults.gen.ts has drifted from the settings defaults; run `pnpm bindings` and commit the result"
    );
}

/// The value of a token in the first rule that starts with `selector`, such as `:root`, `.dark` or `.black`.
fn token(css: &str, selector: &str, name: &str) -> String {
    let rule = &css[css.find(&format!("{selector} {{")).expect("rule exists")..];
    let rule = &rule[..rule.find("\n}").expect("rule ends")];
    let start = rule.find(&format!("{name}:")).expect("token exists") + name.len() + 1;
    let value = &rule[start
        ..rule[start..]
            .find(';')
            .map(|end| start + end)
            .expect("token ends")];
    value.trim().to_owned()
}

/// A neutral `oklch(L 0 0)` color as 0 to 255 gray, using the standard `OKLab` and `sRGB` formulas.
// The value is clamped to 0..=255 before the cast, so it can neither truncate nor lose a sign.
#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn neutral_oklch_to_gray(value: &str) -> u8 {
    let inner = value
        .strip_prefix("oklch(")
        .and_then(|v| v.strip_suffix(')'))
        .expect("oklch()");
    let parts: Vec<&str> = inner.split_whitespace().collect();
    assert_eq!(
        &parts[1..],
        ["0", "0"],
        "only neutral colors are supported: {value}"
    );
    let lightness: f64 = parts[0].parse().expect("lightness is a number");
    let linear = lightness.powi(3);
    let encoded = if linear <= 0.003_130_8 {
        12.92 * linear
    } else {
        1.055 * linear.powf(1.0 / 2.4) - 0.055
    };
    (encoded * 255.0).round().clamp(0.0, 255.0) as u8
}

#[test]
fn startup_background_matches_the_theme_background_token() {
    // If these drift apart, the window flashes the wrong color before the UI has drawn.
    let css = fs::read_to_string(crate_dir().join("../src/styles/tokens.css"))
        .expect("tokens.css exists");
    for (theme, system_is_dark, selector) in [
        (Theme::Light, true, ":root"),
        (Theme::Dark, false, ".dark"),
        (Theme::Black, false, ".black"),
        (Theme::System, false, ":root"),
        (Theme::System, true, ".dark"),
    ] {
        let gray = neutral_oklch_to_gray(&token(&css, selector, "--background"));
        assert_eq!(
            arden_desktop_lib::startup_background(theme, system_is_dark),
            (gray, gray, gray, 255),
            "{theme:?} on a system that is dark: {system_is_dark}"
        );
    }
}

#[test]
fn startup_background_is_white_in_light_near_black_in_dark_and_black_in_black() {
    for (theme, gray) in [(Theme::Light, 255), (Theme::Dark, 10), (Theme::Black, 0)] {
        assert_eq!(
            arden_desktop_lib::startup_background(theme, false),
            (gray, gray, gray, 255),
            "{theme:?}"
        );
    }
}

#[test]
fn the_page_reads_the_first_frame_where_rust_puts_it() {
    // If these drift apart, the page asks Rust for the settings again and starts more slowly.
    let source = fs::read_to_string(crate_dir().join("../src/lib/firstFrame.ts"))
        .expect("firstFrame.ts exists");
    let declaration = format!(
        "FIRST_FRAME_GLOBAL = \"{}\"",
        arden_desktop_lib::FIRST_FRAME_GLOBAL
    );
    assert!(source.contains(&declaration), "{declaration}");
}

#[test]
fn the_page_reads_the_platform_where_rust_puts_it() {
    // If these drift apart, the page draws Windows' caption on Linux.
    let source =
        fs::read_to_string(crate_dir().join("../src/lib/platform.ts")).expect("platform.ts exists");
    let declaration = format!(
        "PLATFORM_GLOBAL = \"{}\"",
        arden_desktop_lib::PLATFORM_GLOBAL
    );
    assert!(source.contains(&declaration), "{declaration}");
}

#[test]
fn the_main_window_starts_hidden_until_the_ui_has_drawn() {
    let conf = read_tauri_conf();
    assert_eq!(conf["app"]["windows"][0]["visible"], false);
}

#[test]
fn the_main_window_draws_its_own_title_bar() {
    let conf = read_tauri_conf();
    assert_eq!(conf["app"]["windows"][0]["decorations"], false);
}

#[test]
fn every_error_code_has_its_words_in_the_ui() {
    use strum::IntoEnumIterator;

    let text = fs::read_to_string(crate_dir().join("../src/i18n/locales/en-US.json"))
        .expect("en-US.json exists");
    let strings: serde_json::Value = serde_json::from_str(&text).expect("en-US.json is JSON");

    for code in arden_core::error::ErrorCode::iter() {
        for part in ["what", "why", "action"] {
            let words = &strings["errors"][code.as_str()][part];
            assert!(
                words.as_str().is_some_and(|words| !words.is_empty()),
                "errors.{}.{part} is missing from en-US.json",
                code.as_str()
            );
        }
    }
}
