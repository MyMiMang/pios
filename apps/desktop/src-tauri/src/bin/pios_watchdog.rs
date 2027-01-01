#[cfg(target_os = "macos")]
#[path = "../watchdog/mod.rs"]
mod watchdog;

fn main() {
    #[cfg(target_os = "macos")]
    let result = watchdog::cli();
    #[cfg(not(target_os = "macos"))]
    let result: std::io::Result<i32> = Err(std::io::Error::other("unsupported_platform"));
    match result {
        Ok(code) => std::process::exit(code),
        Err(error) => {
            eprintln!("watchdog: {error}");
            std::process::exit(1);
        }
    }
}
