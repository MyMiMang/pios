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
    tauri_build::build()
}
