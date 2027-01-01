#[cfg(target_os = "macos")]
#[path = "../watchdog/mod.rs"]
mod watchdog;
#[cfg(windows)]
#[path = "../win32_acl.rs"]
mod win32_acl;

fn main() {
    #[cfg(target_os = "macos")]
    let result = watchdog::cli();
    #[cfg(windows)]
    if std::env::args_os().skip(1).eq(["--win-acl"]) {
        std::process::exit(win32_acl::cli().unwrap_or_else(|code| code));
    }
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
