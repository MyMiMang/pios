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
    println!("cargo:rerun-if-changed=Info.plist");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        build_voice_local();
    }
    tauri_build::build()
}

fn build_voice_local() {
    use std::{env, path::PathBuf, process::Command};
    let out = PathBuf::from(env::var_os("OUT_DIR").expect("OUT_DIR"));
    let object = out.join("voice_local.o");
    let library = out.join("libvoice_local.a");
    let arch = match env::var("CARGO_CFG_TARGET_ARCH").as_deref() {
        Ok("aarch64") => "arm64",
        Ok("x86_64") => "x86_64",
        _ => panic!("unsupported macOS target architecture"),
    };
    let run = |cmd: &mut Command| {
        assert!(cmd.status().expect("run Apple toolchain").success(), "Apple toolchain: {cmd:?}");
    };
    let minimum = if arch == "arm64" { "11.0" } else { "10.13" };
    run(Command::new("xcrun").args(["--sdk", "macosx", "clang", "-arch", arch])
        .arg(format!("-mmacosx-version-min={minimum}"))
        .args(["-fobjc-arc", "-Wall", "-Wextra", "-Werror", "-c", "native/voice_local.m", "-o"]).arg(&object));
    run(Command::new("xcrun").args(["--sdk", "macosx", "ar", "crs"]).args([&library, &object]));
    println!("cargo:rustc-link-search=native={}", out.display());
    println!("cargo:rustc-link-lib=static=voice_local");
    // The desktop's Intel minimum predates Speech on macOS; the shim probes
    // availability before calling it so the rest of the desktop can still load.
    println!("cargo:rustc-link-arg=-Wl,-weak_framework,Speech");
    for framework in ["AVFoundation", "Foundation"] {
        println!("cargo:rustc-link-lib=framework={framework}");
    }
}
