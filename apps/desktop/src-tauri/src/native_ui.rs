use serde::Serialize;

pub const MAX_SAVE_BYTES: usize = 24 * 1024 * 1024;
const MAX_URL_LEN: usize = 4096;
const MAX_FILE_NAME_CHARS: usize = 180;
const FALLBACK_FILE_NAME: &str = "pios-file";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveFileResult {
    pub saved: bool,
    pub cancelled: bool,
    pub path: Option<String>,
}

pub fn validate_external_url(raw: &str) -> Result<String, &'static str> {
    if raw.is_empty()
        || raw.len() > MAX_URL_LEN
        || raw.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err("bad_request");
    }
    let parsed = reqwest::Url::parse(raw).map_err(|_| "bad_request")?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("bad_request");
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("bad_request");
    }
    if parsed.host_str().is_none_or(str::is_empty) {
        return Err("bad_request");
    }
    Ok(parsed.into())
}

pub fn sanitize_file_name(raw: &str) -> String {
    let filtered: String = raw
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '/' | '\\' | ':'))
        .collect();
    let trimmed = filtered.trim().trim_start_matches('.');
    let truncated: String = trimmed.chars().take(MAX_FILE_NAME_CHARS).collect();
    let clean = truncated.trim();
    if clean.is_empty() || clean == "." || clean == ".." {
        FALLBACK_FILE_NAME.to_owned()
    } else {
        clean.to_owned()
    }
}

fn b64_val(byte: u8) -> Option<u8> {
    match byte {
        b'A'..=b'Z' => Some(byte - b'A'),
        b'a'..=b'z' => Some(byte - b'a' + 26),
        b'0'..=b'9' => Some(byte - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}

pub fn decode_base64(input: &str, max_bytes: usize) -> Result<Vec<u8>, &'static str> {
    let cleaned: Vec<u8> = input
        .bytes()
        .filter(|b| !matches!(b, b' ' | b'\t' | b'\r' | b'\n'))
        .collect();
    if cleaned.is_empty() {
        return Ok(Vec::new());
    }
    if !cleaned.len().is_multiple_of(4) {
        return Err("bad_request");
    }
    let padding = cleaned.iter().rev().take(2).take_while(|&&b| b == b'=').count();
    let out_len = (cleaned.len() / 4)
        .checked_mul(3)
        .and_then(|n| n.checked_sub(padding))
        .ok_or("bad_request")?;
    if out_len > max_bytes {
        return Err("bad_request");
    }
    let mut out = Vec::with_capacity(out_len);
    let total_chunks = cleaned.len() / 4;
    for (idx, chunk) in cleaned.as_chunks::<4>().0.iter().enumerate() {
        let last = idx + 1 == total_chunks;
        let a = b64_val(chunk[0]).ok_or("bad_request")?;
        let b = b64_val(chunk[1]).ok_or("bad_request")?;
        match (chunk[2], chunk[3]) {
            (b'=', b'=') if last => {
                if (b & 0x0f) != 0 {
                    return Err("bad_request");
                }
                out.push((a << 2) | (b >> 4));
            }
            (c_byte, b'=') if last => {
                let c = b64_val(c_byte).ok_or("bad_request")?;
                if (c & 0x03) != 0 {
                    return Err("bad_request");
                }
                out.push((a << 2) | (b >> 4));
                out.push((b << 4) | (c >> 2));
            }
            (c_byte, d_byte) => {
                let c = b64_val(c_byte).ok_or("bad_request")?;
                let d = b64_val(d_byte).ok_or("bad_request")?;
                out.push((a << 2) | (b >> 4));
                out.push((b << 4) | (c >> 2));
                out.push((c << 6) | d);
            }
        }
    }
    Ok(out)
}

#[cfg(any(target_os = "macos", test))]
fn is_osascript_cancel(stderr: &str) -> bool {
    let lower = stderr.to_ascii_lowercase();
    lower.contains("-128") || lower.contains("user canceled") || lower.contains("user cancelled")
}

#[cfg(any(target_os = "macos", windows, test))]
pub(crate) fn normalize_picked_path(raw: &str) -> Result<String, &'static str> {
    let line = raw.trim_end_matches(['\r', '\n']);
    if line.is_empty() {
        return Err("unavailable");
    }
    if matches!(line.as_bytes(), [drive, b':', b'\\' | b'/', ..] if drive.is_ascii_alphabetic()) {
        let trimmed = line.trim_end_matches(['/', '\\']);
        return Ok(line[..trimmed.len().max(3)].to_owned());
    }
    let trimmed = line.trim_end_matches('/');
    if trimmed.is_empty() && line.starts_with('/') {
        Ok("/".to_owned())
    } else if trimmed.is_empty() {
        Err("unavailable")
    } else {
        Ok(trimmed.to_owned())
    }
}

#[cfg(target_os = "macos")]
pub fn open_external_url(url: &str) -> Result<(), &'static str> {
    let validated = validate_external_url(url)?;
    let status = std::process::Command::new("/usr/bin/open")
        .arg("--")
        .arg(validated)
        .status()
        .map_err(|_| "unavailable")?;
    if status.success() {
        Ok(())
    } else {
        Err("unavailable")
    }
}

#[cfg(windows)]
pub use crate::win32_ui::{open_external_url, pick_directory, save_base64_file};

#[cfg(not(any(target_os = "macos", windows)))]
pub fn open_external_url(url: &str) -> Result<(), &'static str> {
    let _ = validate_external_url(url)?;
    Err("unsupported_platform")
}

#[cfg(target_os = "macos")]
pub fn pick_directory() -> Result<Option<String>, &'static str> {
    let output = std::process::Command::new("/usr/bin/osascript")
        .arg("-e")
        .arg("POSIX path of (choose folder with prompt \"选择默认工作目录\")")
        .output()
        .map_err(|_| "unavailable")?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return if is_osascript_cancel(&stderr) {
            Ok(None)
        } else {
            Err("unavailable")
        };
    }
    let stdout = String::from_utf8(output.stdout).map_err(|_| "unavailable")?;
    normalize_picked_path(&stdout).map(Some)
}

#[cfg(not(any(target_os = "macos", windows)))]
pub fn pick_directory() -> Result<Option<String>, &'static str> {
    Err("unsupported_platform")
}

#[cfg(target_os = "macos")]
pub fn save_base64_file(default_name: &str, base64: &str) -> Result<SaveFileResult, &'static str> {
    let bytes = decode_base64(base64, MAX_SAVE_BYTES)?;
    let clean_name = sanitize_file_name(default_name);
    let output = std::process::Command::new("/usr/bin/osascript")
        .arg("-e")
        .arg("on run argv")
        .arg("-e")
        .arg("set n to item 1 of argv")
        .arg("-e")
        .arg("POSIX path of (choose file name with prompt \"保存文件\" default name n)")
        .arg("-e")
        .arg("end run")
        .arg("--")
        .arg(&clean_name)
        .output()
        .map_err(|_| "unavailable")?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return if is_osascript_cancel(&stderr) {
            Ok(SaveFileResult {
                saved: false,
                cancelled: true,
                path: None,
            })
        } else {
            Err("unavailable")
        };
    }
    let stdout = String::from_utf8(output.stdout).map_err(|_| "unavailable")?;
    let dest = normalize_picked_path(&stdout)?;
    std::fs::write(&dest, &bytes).map_err(|_| "unavailable")?;
    Ok(SaveFileResult {
        saved: true,
        cancelled: false,
        path: Some(dest),
    })
}

#[cfg(not(any(target_os = "macos", windows)))]
pub fn save_base64_file(default_name: &str, base64: &str) -> Result<SaveFileResult, &'static str> {
    let _ = decode_base64(base64, MAX_SAVE_BYTES)?;
    let _ = sanitize_file_name(default_name);
    Err("unsupported_platform")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn external_url_validation_allows_only_clean_http_https() {
        assert_eq!(
            validate_external_url("https://example.com/docs?a=1#top"),
            Ok("https://example.com/docs?a=1#top".to_owned())
        );
        assert_eq!(
            validate_external_url("http://127.0.0.1:8080/ok"),
            Ok("http://127.0.0.1:8080/ok".to_owned())
        );
        for bad in [
            "",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "data:text/html,hi",
            "mailto:user@example.com",
            "https://user:pass@example.com/",
            "https://user@example.com/",
            "https://example.com/with space",
            "https://example.com/\nnewline",
            "https://example.com/\0null",
            " -a Calculator https://example.com",
        ] {
            assert_eq!(validate_external_url(bad), Err("bad_request"), "url={bad:?}");
            assert_eq!(open_external_url(bad), Err("bad_request"), "open={bad:?}");
        }
    }

    #[test]
    fn sanitize_file_name_strips_paths_and_controls() {
        assert_eq!(sanitize_file_name("report.pdf"), "report.pdf");
        assert_eq!(sanitize_file_name("../../etc/passwd"), "etcpasswd");
        assert_eq!(sanitize_file_name("foo/bar\\baz:1.txt"), "foobarbaz1.txt");
        assert_eq!(sanitize_file_name("a\0b\nc.md"), "abc.md");
        assert_eq!(sanitize_file_name("..."), "pios-file");
        assert_eq!(sanitize_file_name("  /\\:  "), "pios-file");
        assert_eq!(sanitize_file_name(".hidden.txt"), "hidden.txt");
    }

    #[test]
    fn decode_base64_validates_padding_characters_and_limit() {
        assert_eq!(decode_base64("", 16).unwrap(), b"");
        assert_eq!(decode_base64("SGVsbG8=", 16).unwrap(), b"Hello");
        assert_eq!(decode_base64("SGVs\nbG8h", 16).unwrap(), b"Hello!");
        assert_eq!(decode_base64("Zg==", 16).unwrap(), b"f");
        assert_eq!(decode_base64("Zm8=", 16).unwrap(), b"fo");
        assert_eq!(decode_base64("Zm9v", 16).unwrap(), b"foo");
        assert_eq!(decode_base64("SGVsbG8=", 4), Err("bad_request"));
        assert_eq!(decode_base64("SGVsbG8", 16), Err("bad_request"));
        assert_eq!(decode_base64("SG=sbG8=", 16), Err("bad_request"));
        assert_eq!(decode_base64("SGVsbG8!", 16), Err("bad_request"));
        assert_eq!(decode_base64("Zh==", 16), Err("bad_request"));
    }

    #[test]
    fn osascript_cancel_and_path_normalization_work() {
        assert!(is_osascript_cancel("execution error: User canceled. (-128)"));
        assert!(is_osascript_cancel("(-128)"));
        assert!(!is_osascript_cancel("execution error: permission denied (-1743)"));
        assert_eq!(normalize_picked_path("/Users/demo/project/\n"), Ok("/Users/demo/project".to_owned()));
        assert_eq!(normalize_picked_path("/\n"), Ok("/".to_owned()));
        assert_eq!(normalize_picked_path("///\r\n"), Ok("/".to_owned()));
        assert_eq!(normalize_picked_path("\n"), Err("unavailable"));
    }

    #[test]
    fn windows_drive_roots_keep_their_separator() {
        assert_eq!(normalize_picked_path(r"C:\\"), Ok(r"C:\".to_owned()));
        assert_eq!(normalize_picked_path("d:/"), Ok("d:/".to_owned()));
        assert_eq!(normalize_picked_path(r"D:\项目\"), Ok(r"D:\项目".to_owned()));
    }

    #[test]
    fn save_file_result_serializes_camel_case() {
        let res = SaveFileResult {
            saved: true,
            cancelled: false,
            path: Some("/tmp/out.txt".to_owned()),
        };
        let json = serde_json::to_value(&res).expect("serialize SaveFileResult");
        assert_eq!(json["saved"], true);
        assert_eq!(json["cancelled"], false);
        assert_eq!(json["path"], "/tmp/out.txt");
    }
}
