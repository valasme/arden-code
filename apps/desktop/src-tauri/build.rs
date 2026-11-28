fn main() {
    // Test and example executables link Tauri too. Windows only starts them when they carry the
    // Common Controls v6 manifest that tauri-build adds to the real binary. Linux needs nothing.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        for target in ["tests", "examples"] {
            println!("cargo:rustc-link-arg-{target}=/MANIFEST:EMBED");
            println!(
                "cargo:rustc-link-arg-{target}=/MANIFESTDEPENDENCY:type='win32' \
                 name='Microsoft.Windows.Common-Controls' version='6.0.0.0' \
                 processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'"
            );
        }
    }
    // tauri-build embeds icons/icon.ico in the executable but only reruns when tauri.conf.json or
    // capabilities/ change, so a local build kept the old icon after `pnpm brand:build` (#224).
    println!("cargo:rerun-if-changed=icons");
    tauri_build::build();
}
