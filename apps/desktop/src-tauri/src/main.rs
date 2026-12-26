#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod host_witness;
mod macos_perms;
#[cfg(any(target_os = "macos", test))]
mod macos_witness;
mod native_ui;
mod protocol;
mod session;
mod sidecar;
mod sidecar_log;
#[cfg(any(target_os = "windows", test))]
mod win32_witness;
mod witness_bridge;

use serde_json::Value;
use session::Session;
use tauri::Manager;

fn require_local(window: &tauri::WebviewWindow) -> Result<(), &'static str> {
    if window.label() != "main" { return Err("origin_denied"); }
    let source = window.url().map_err(|_| "origin_denied")?;
    let origin = format!("{}://{}", source.scheme(), source.host_str().ok_or("origin_denied")?);
    if !protocol::product().local_window(&origin) || source.port().is_some() {
        return Err("origin_denied");
    }
    Ok(())
}

fn reject_internal_webview_command(command: &Value) -> Result<(), &'static str> {
    if command.get("kind").and_then(Value::as_str).is_some_and(|kind| kind.starts_with("internal.")) {
        return Err("denied");
    }
    Ok(())
}

#[tauri::command]
async fn company_command(app: tauri::AppHandle, window: tauri::WebviewWindow, command: Value)
    -> Result<Value, &'static str>
{
    require_local(&window)?;
    reject_internal_webview_command(&command)?;
    // Never hold the lifecycle mutex while waiting for a model account to drain:
    // an independent pause or decision request must still be able to enter.
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Session>().command(command)
    })
    .await.map_err(|_| "unavailable")?
}

#[tauri::command]
async fn verify_sidecar(app: tauri::AppHandle, window: tauri::WebviewWindow)
    -> Result<protocol::Identity, &'static str>
{
    require_local(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(debug_assertions)]
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("runtime");
        #[cfg(not(debug_assertions))]
        let dir = app.path().resource_dir().map_err(|_| "unavailable")?.join("runtime");
        app.state::<Session>().verify(&dir)
    }).await.map_err(|_| "unavailable")?
}

#[tauri::command]
async fn host_witness_snapshot(
    window: tauri::WebviewWindow,
    human_yield_threshold_ms: Option<u64>,
) -> Result<host_witness::HostWitnessSnapshot, &'static str> {
    require_local(&window)?;
    let threshold = human_yield_threshold_ms.unwrap_or(500).max(1);
    tauri::async_runtime::spawn_blocking(move || host_witness::probe_host_witness(threshold))
        .await
        .map_err(|_| "unavailable")
}

#[tauri::command]
fn host_macos_permissions(window: tauri::WebviewWindow)
    -> Result<macos_perms::MacosPermissions, &'static str>
{
    require_local(&window)?;
    Ok(macos_perms::probe_permissions())
}

#[tauri::command]
async fn open_macos_privacy_pane(window: tauri::WebviewWindow, pane: String)
    -> Result<(), &'static str>
{
    require_local(&window)?;
    tauri::async_runtime::spawn_blocking(move || macos_perms::open_privacy_pane(&pane))
        .await.map_err(|_| "unavailable")?
}

#[tauri::command]
async fn open_external_url(window: tauri::WebviewWindow, url: String)
    -> Result<(), &'static str>
{
    require_local(&window)?;
    tauri::async_runtime::spawn_blocking(move || native_ui::open_external_url(&url))
        .await.map_err(|_| "unavailable")?
}

#[tauri::command]
async fn pick_directory(window: tauri::WebviewWindow)
    -> Result<Option<String>, &'static str>
{
    require_local(&window)?;
    tauri::async_runtime::spawn_blocking(native_ui::pick_directory)
        .await.map_err(|_| "unavailable")?
}

#[tauri::command]
async fn save_base64_file(window: tauri::WebviewWindow, default_name: String, base64: String)
    -> Result<native_ui::SaveFileResult, &'static str>
{
    require_local(&window)?;
    tauri::async_runtime::spawn_blocking(move || native_ui::save_base64_file(&default_name, &base64))
        .await.map_err(|_| "unavailable")?
}

fn main() {
    tauri::Builder::default()
        .manage(Session::default())
        .invoke_handler(tauri::generate_handler![
            verify_sidecar, company_command, host_macos_permissions, open_macos_privacy_pane,
            host_witness_snapshot,
            open_external_url, pick_directory, save_base64_file
        ])
        .build(tauri::generate_context!())
        .expect("desktop initialization failed")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                app.state::<Session>().shutdown();
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn webview_cannot_forward_internal_commands() {
        for kind in ["internal.host_witness.bind", "internal.", "internal.future.command"] {
            assert_eq!(reject_internal_webview_command(&json!({"kind": kind, "port": 41234})), Err("denied"));
        }
        for public in [json!({"kind": "runtime.view"}), json!({"kind": 1}), json!({})] {
            assert_eq!(reject_internal_webview_command(&public), Ok(()));
        }
    }
}
