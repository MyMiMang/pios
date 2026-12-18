#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod macos_perms;
mod native_ui;
mod protocol;
mod sidecar;

use sidecar::Sidecar;
use std::sync::Mutex;
use tauri::Manager;

type Session = Mutex<Option<Sidecar>>;

fn require_local(window: &tauri::WebviewWindow) -> Result<(), &'static str> {
    if window.label() != "main" { return Err("origin_denied"); }
    let source = window.url().map_err(|_| "origin_denied")?;
    let origin = format!("{}://{}", source.scheme(), source.host_str().ok_or("origin_denied")?);
    if !protocol::product().local_window(&origin) || source.port().is_some() {
        return Err("origin_denied");
    }
    Ok(())
}

#[tauri::command]
async fn company_command(app: tauri::AppHandle, window: tauri::WebviewWindow, command: serde_json::Value)
    -> Result<serde_json::Value, &'static str>
{
    require_local(&window)?;
    // Never hold the lifecycle mutex while waiting for a model account to drain:
    // an independent pause or decision request must still be able to enter.
    tauri::async_runtime::spawn_blocking(move || {
        let boot = {
            let state = app.state::<Session>();
            let mut session = state.lock().map_err(|_| "unavailable")?;
            session.as_mut().ok_or("unavailable")?.connection()?
        };
        boot.command(command)
    })
    .await.map_err(|_| "unavailable")?
}

#[tauri::command]
async fn verify_sidecar(app: tauri::AppHandle, window: tauri::WebviewWindow)
    -> Result<protocol::Identity, &'static str>
{
    require_local(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Session>();
        let mut session = state.try_lock().map_err(|_| "unavailable")?;
        if session.is_none() {
            #[cfg(debug_assertions)]
            let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("runtime");
            #[cfg(not(debug_assertions))]
            let dir = app.path().resource_dir().map_err(|_| "unavailable")?.join("runtime");
            *session = Some(Sidecar::launch(&dir)?);
        }
        let result = session.as_mut().ok_or("unavailable")?.verify();
        if result.is_err() { *session = None; }
        result
    }).await.map_err(|_| "unavailable")?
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
            open_external_url, pick_directory, save_base64_file
        ])
        .build(tauri::generate_context!())
        .expect("desktop initialization failed")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                let state = app.state::<Session>();
                if let Ok(mut session) = state.lock() { *session = None; };
            }
        });
}
