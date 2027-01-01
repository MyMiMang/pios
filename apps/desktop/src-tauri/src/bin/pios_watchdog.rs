#[cfg(target_os = "macos")]
mod watchdog;

fn main() {
    #[cfg(target_os = "macos")]
    let result = watchdog::cli();
    #[cfg(not(target_os = "macos"))]
    let result: std::io::Result<()> = Err(std::io::Error::other("unsupported_platform"));
    if let Err(error) = result {
        eprintln!("watchdog: {error}");
        std::process::exit(1);
    }
}
