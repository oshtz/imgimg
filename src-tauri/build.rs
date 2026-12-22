fn main() {
    embed_windows_test_manifest();
    tauri_build::build()
}

/// Tauri only gives the app itself a Windows manifest. Without one, unit tests
/// stop at launch with STATUS_ENTRYPOINT_NOT_FOUND, because the dialogs need
/// version 6 of the common controls. The app must not get a second manifest, so
/// this is for `cargo test --lib` with IMGIMG_TEST_MANIFEST set, as in CI.
fn embed_windows_test_manifest() {
    println!("cargo:rerun-if-env-changed=IMGIMG_TEST_MANIFEST");
    let msvc = std::env::var("CARGO_CFG_TARGET_ENV").is_ok_and(|env| env == "msvc");
    if !msvc || std::env::var_os("IMGIMG_TEST_MANIFEST").is_none() {
        return;
    }
    let manifest = std::path::Path::new(&std::env::var("CARGO_MANIFEST_DIR").unwrap())
        .join("windows-test-manifest.xml");
    println!("cargo:rerun-if-changed={}", manifest.display());
    println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
    println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}", manifest.display());
}
