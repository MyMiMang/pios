#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod protocol;
mod sidecar;

use sidecar::Sidecar;
use std::sync::Mutex;
use tauri::Manager;

type Session = Mutex<Option<Sidecar>>;

#[tauri::command]
async fn verify_sidecar(app: tauri::AppHandle, window: tauri::WebviewWindow)
    -> Result<protocol::Identity, &'static str>
{
    if window.label() != "main" { return Err("origin_denied"); }
    let source = window.url().map_err(|_| "origin_denied")?;
    let origin = format!("{}://{}", source.scheme(), source.host_str().ok_or("origin_denied")?);
    if !protocol::product().local_window(&origin) || source.port().is_some() {
        return Err("origin_denied");
    }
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

fn main() {
    tauri::Builder::default()
        .manage(Session::default())
        .invoke_handler(tauri::generate_handler![verify_sidecar])
        .build(tauri::generate_context!())
        .expect("desktop initialization failed")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                let state = app.state::<Session>();
                if let Ok(mut session) = state.lock() { *session = None; };
            }
        });
}
