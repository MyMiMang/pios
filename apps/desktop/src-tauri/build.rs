fn main() {
    let source = "../../../packages/contracts/src/product.json";
    println!("cargo:rerun-if-changed={source}");
    println!("cargo:rerun-if-changed=../../../packages/contracts/src/hard-guard/ports.json");
    let manifest: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(source).unwrap()).unwrap();
    let config: serde_json::Value =
        serde_json::from_str(include_str!("tauri.conf.json")).unwrap();
    assert_eq!(manifest["desktopBin"], env!("CARGO_PKG_NAME"));
    assert_eq!(manifest["buildId"], env!("CARGO_PKG_VERSION"));
    assert_eq!(manifest["productName"], config["productName"]);
    assert_eq!(manifest["buildId"], config["version"]);
    assert_eq!(manifest["bundleId"], config["identifier"]);
    assert_eq!(config["bundle"]["createUpdaterArtifacts"], false);
    assert!(config["plugins"]["updater"].is_null());
    println!("cargo:rerun-if-changed=native/voice_local.m");
    for name in ["host_native", "host_native_input", "host_overlay"] {
        println!("cargo:rerun-if-changed=native/{name}.m");
    }
    println!("cargo:rerun-if-changed=native/host_native_private.h");
    println!("cargo:rerun-if-changed=Info.plist");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        build_macos_shims();
    }
    tauri_build::build()
}

fn build_macos_shims() {
    use std::{env, path::PathBuf, process::Command};
    let out = PathBuf::from(env::var_os("OUT_DIR").expect("OUT_DIR"));
    let library = out.join("libpios_native.a");
    let arch = match env::var("CARGO_CFG_TARGET_ARCH").as_deref() {
        Ok("aarch64") => "arm64",
        Ok("x86_64") => "x86_64",
        _ => panic!("unsupported macOS target architecture"),
    };
    let run = |cmd: &mut Command| {
        assert!(cmd.status().expect("run Apple toolchain").success(), "Apple toolchain: {cmd:?}");
    };
    let minimum = if arch == "arm64" { "11.0" } else { "10.13" };
    let names = ["voice_local", "host_native", "host_native_input", "host_overlay"];
    let objects = names.map(|name| out.join(format!("{name}.o")));
    for (name, object) in names.iter().zip(&objects) {
        run(Command::new("xcrun").args(["--sdk", "macosx", "clang", "-arch", arch])
            .arg(format!("-mmacosx-version-min={minimum}"))
            .args(["-fobjc-arc", "-Wall", "-Wextra", "-Werror", "-c"])
            .arg(format!("native/{name}.m")).arg("-o").arg(object));
    }
    run(Command::new("xcrun").args(["--sdk", "macosx", "ar", "crs"]).arg(&library).args(&objects));
    println!("cargo:rustc-link-search=native={}", out.display());
    println!("cargo:rustc-link-lib=static=pios_native");
    println!("cargo:rustc-link-arg=-Wl,-weak_framework,ScreenCaptureKit");
    println!("cargo:rustc-link-arg=-Wl,-weak_framework,UniformTypeIdentifiers");
    // The desktop's Intel minimum predates Speech on macOS; the shim probes
    // availability before calling it so the rest of the desktop can still load.
    println!("cargo:rustc-link-arg=-Wl,-weak_framework,Speech");
    for framework in ["AVFoundation", "Foundation", "AppKit", "ApplicationServices", "CoreGraphics",
        "CoreVideo", "Carbon", "ImageIO", "QuartzCore"] {
        println!("cargo:rustc-link-lib=framework={framework}");
    }
}
