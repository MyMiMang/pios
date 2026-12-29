use crate::native_ui::{
    decode_base64, normalize_picked_path, sanitize_file_name, validate_external_url, SaveFileResult,
    MAX_SAVE_BYTES,
};
use crate::win32_ffi::ui::*;
use crate::win32_ffi::{from_wide, to_wide};
use std::ptr::{null, null_mut};

const CLSID_FILE_OPEN_DIALOG: Guid = Guid(
    0xdc1c5a9c, 0xe88a, 0x4dde, [0xa5, 0xa1, 0x60, 0xf8, 0x2a, 0x20, 0xae, 0xf7],
);
// FileOpenDialog implements IFileDialog; only its base methods are needed.
const IID_FILE_DIALOG: Guid = Guid(
    0x42f85136, 0xdb7e, 0x439c, [0x85, 0xf1, 0xe4, 0x07, 0x5d, 0x13, 0x5f, 0xc8],
);
const COINIT_APARTMENTTHREADED: u32 = 2;
const CLSCTX_INPROC_SERVER: u32 = 1;
const FOS_PICKFOLDERS: u32 = 0x20;
const FOS_FORCEFILESYSTEM: u32 = 0x40;
const SIGDN_FILESYSPATH: u32 = 0x8005_8000;
const CANCELLED: u32 = 0x8007_04c7;
const OFN_OVERWRITEPROMPT: u32 = 2;
const OFN_NOCHANGEDIR: u32 = 8;
const OFN_PATHMUSTEXIST: u32 = 0x800;

pub fn open_external_url(url: &str) -> Result<(), &'static str> {
    shell_open(&validate_external_url(url)?)
}

pub fn shell_open(url: &str) -> Result<(), &'static str> {
    let verb = to_wide("open");
    let target = to_wide(url);
    let result = unsafe { ShellExecuteW(0, verb.as_ptr(), target.as_ptr(), null(), null(), 1) };
    if result > 32 {
        Ok(())
    } else {
        Err("unavailable")
    }
}

fn check_hr(hr: i32) -> Result<(), &'static str> {
    if hr < 0 { Err("unavailable") } else { Ok(()) }
}

struct Apartment;
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}

struct ComRef<T> {
    object: *mut *const T,
    release: unsafe extern "system" fn(*mut *const T) -> u32,
}
impl<T> Drop for ComRef<T> {
    fn drop(&mut self) {
        unsafe { (self.release)(self.object) };
    }
}

pub fn pick_directory() -> Result<Option<String>, &'static str> {
    // A blocking worker may already belong to an MTA. Own the STA for the dialog's lifetime.
    std::thread::Builder::new()
        .spawn(pick_on_sta)
        .map_err(|_| "unavailable")?
        .join()
        .map_err(|_| "unavailable")?
}

fn pick_on_sta() -> Result<Option<String>, &'static str> {
    // Successful COM calls return owned interface references. Drop in reverse order before STA exit.
    unsafe {
        check_hr(CoInitializeEx(null_mut(), COINIT_APARTMENTTHREADED))?;
        let _sta = Apartment;
        let mut object = null_mut();
        check_hr(CoCreateInstance(
            &CLSID_FILE_OPEN_DIALOG, null_mut(), CLSCTX_INPROC_SERVER, &IID_FILE_DIALOG,
            &mut object,
        ))?;
        if object.is_null() { return Err("unavailable"); }
        let dialog = object.cast::<*const DialogVtable>();
        let methods = &**dialog;
        let _dialog = ComRef { object: dialog, release: methods.release };
        let mut options = 0;
        check_hr((methods.get_options)(dialog, &mut options))?;
        check_hr((methods.set_options)(dialog, options | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM))?;
        let shown = (methods.show)(dialog, 0);
        if shown as u32 == CANCELLED {
            return Ok(None);
        }
        check_hr(shown)?;
        let mut item = null_mut();
        check_hr((methods.get_result)(dialog, &mut item))?;
        if item.is_null() { return Err("unavailable"); }
        let shell = &**item;
        let _item = ComRef { object: item, release: shell.release };
        let mut path = null_mut();
        check_hr((shell.display_name)(item, SIGDN_FILESYSPATH, &mut path))?;
        // IShellItem returns a null-terminated, CoTaskMem-allocated UTF-16 string.
        if path.is_null() { return Err("unavailable"); }
        let mut len = 0;
        while *path.add(len) != 0 {
            len += 1;
        }
        let selected = from_wide(std::slice::from_raw_parts(path, len));
        CoTaskMemFree(path.cast());
        normalize_picked_path(&selected).map(Some)
    }
}

pub fn save_base64_file(default_name: &str, base64: &str) -> Result<SaveFileResult, &'static str> {
    let bytes = decode_base64(base64, MAX_SAVE_BYTES)?;
    let initial = to_wide(&sanitize_file_name(default_name));
    let mut buffer = vec![0u16; 32768];
    buffer[..initial.len()].copy_from_slice(&initial);
    // Unused OPENFILENAMEW fields are optional pointers or zero-valued integers.
    let mut data = OpenFileNameW {
        size: std::mem::size_of::<OpenFileNameW>() as u32,
        file: buffer.as_mut_ptr(),
        max_file: buffer.len() as u32,
        flags: OFN_OVERWRITEPROMPT | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR,
        ..unsafe { std::mem::zeroed() }
    };
    if unsafe { GetSaveFileNameW(&mut data) } == 0 {
        if unsafe { CommDlgExtendedError() } != 0 {
            return Err("unavailable");
        }
        return Ok(SaveFileResult { saved: false, cancelled: true, path: None });
    }
    let len = buffer.iter().position(|&c| c == 0).ok_or("unavailable")?;
    let path = from_wide(&buffer[..len]);
    if !path.encode_utf16().eq(buffer[..len].iter().copied()) {
        return Err("unavailable");
    }
    std::fs::write(&path, bytes).map_err(|_| "unavailable")?;
    Ok(SaveFileResult { saved: true, cancelled: false, path: Some(path) })
}
