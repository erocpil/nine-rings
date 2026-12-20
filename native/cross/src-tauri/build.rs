use std::{env, process::Command};

fn git(args: &[&str]) -> Option<String> {
    let output = Command::new("git")
        .current_dir(env::var_os("CARGO_MANIFEST_DIR")?)
        .args(args)
        .output()
        .ok()?;
    output
        .status
        .success()
        .then(|| String::from_utf8_lossy(&output.stdout).trim().to_owned())
}

fn main() {
    let commit = git(&["rev-parse", "--short=8", "HEAD"]).unwrap_or_else(|| "unknown".into());
    println!("cargo:rustc-env=WORKBENCH_GIT_COMMIT={commit}");
    for name in [
        Some("HEAD".to_owned()),
        Some("packed-refs".to_owned()),
        git(&["symbolic-ref", "-q", "HEAD"]),
    ]
    .into_iter()
    .flatten()
    {
        if let Some(path) = git(&["rev-parse", "--path-format=absolute", "--git-path", &name]) {
            println!("cargo:rerun-if-changed={path}");
        }
    }
    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=src/capture/picker.m");
        println!("cargo:rerun-if-changed=src/capture/frozen-window.h");
        println!("cargo:rerun-if-changed=src/capture/frozen-window.m");
        println!("cargo:rerun-if-changed=src/capture/chrome.m");
        cc::Build::new()
            .file("src/capture/picker.m")
            .file("src/capture/frozen-window.m")
            .file("src/capture/chrome.m")
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .compile("cross_picker");
        for framework in [
            "CoreMedia",
            "CoreVideo",
            "VideoToolbox",
            "ImageIO",
            "QuartzCore",
            "WebKit",
        ] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
        println!("cargo:rustc-link-arg=-Wl,-weak_framework,ScreenCaptureKit");
    }
    tauri_build::build()
}
