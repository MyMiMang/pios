#[cfg(target_os = "macos")]
mod platform {
    use std::{ffi::{c_char, c_void, CStr}, ptr::NonNull};

    const TEXT_LIMIT: usize = 8192;

    extern "C" {
        fn pios_voice_probe(locale: *const c_char) -> i32;
        fn pios_voice_begin(locale: *const c_char, out: *mut *mut c_void) -> i32;
        fn pios_voice_push(
            handle: *mut c_void, pcm: *const u8, length: usize, finalize: u8,
            text: *mut u8, text_length: *mut usize, text_kind: *mut i32,
        ) -> i32;
        fn pios_voice_cancel(handle: *mut c_void);
    }

    fn status(code: i32) -> Result<(), &'static str> {
        match code {
            0 => Ok(()),
            1 => Err("local_unavailable"),
            2 => Err("speech_permission_denied"),
            3 => Err("speech_permission_pending"),
            _ => Err("stt_failed"),
        }
    }

    pub fn probe(locale: &CStr) -> Result<(), &'static str> {
        // Synchronous, read-only; no authorization request or audio task.
        status(unsafe { pios_voice_probe(locale.as_ptr()) })
    }

    pub struct NativeTask(NonNull<c_void>);

    // The Rust owner serializes all operations (including Drop). Speech's own
    // result callback uses an Objective-C lock and a weak reference to the owner.
    unsafe impl Send for NativeTask {}

    impl NativeTask {
        pub fn begin(locale: &CStr) -> Result<Self, &'static str> {
            let mut handle = std::ptr::null_mut();
            status(unsafe { pios_voice_begin(locale.as_ptr(), &mut handle) })?;
            NonNull::new(handle).map(Self).ok_or("stt_failed")
        }

        pub fn push(&mut self, pcm: &[u8], finalize: bool) -> Result<super::SpeechText, &'static str> {
            let mut text = [0; TEXT_LIMIT];
            let (mut length, mut kind) = (0, 0);
            status(unsafe {
                pios_voice_push(self.0.as_ptr(), pcm.as_ptr(), pcm.len(), u8::from(finalize),
                    text.as_mut_ptr(), &mut length, &mut kind)
            })?;
            let read = || {
                let bytes = text.get(..length).ok_or("stt_failed")?;
                String::from_utf8(bytes.to_vec()).map_err(|_| "stt_failed")
            };
            match kind {
                0 if length == 0 => Ok(super::SpeechText::None),
                1 => Ok(super::SpeechText::Partial(read()?)),
                2 => Ok(super::SpeechText::Final(read()?)),
                _ => Err("stt_failed"),
            }
        }
    }

    impl Drop for NativeTask {
        fn drop(&mut self) {
            // Each successful begin transfers exactly one retained reference.
            unsafe { pios_voice_cancel(self.0.as_ptr()) }
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod platform {
    use std::ffi::CStr;

    pub fn probe(_: &CStr) -> Result<(), &'static str> { Err("unsupported_platform") }

    pub struct NativeTask;

    impl NativeTask {
        pub fn begin(_: &CStr) -> Result<Self, &'static str> { Err("unsupported_platform") }
        pub fn push(&mut self, _: &[u8], _: bool) -> Result<super::SpeechText, &'static str> {
            Err("unsupported_platform")
        }
    }
}

#[cfg(any(target_os = "macos", test))]
pub enum SpeechText {
    None,
    Partial(String),
    Final(String),
}

#[cfg(not(any(target_os = "macos", test)))]
pub enum SpeechText {}

pub use platform::{probe, NativeTask};

pub fn parts(text: SpeechText) -> Result<(Option<String>, Option<String>), &'static str> {
    match text {
        #[cfg(any(target_os = "macos", test))]
        SpeechText::None => Ok((None, None)),
        #[cfg(any(target_os = "macos", test))]
        SpeechText::Partial(text) if text.len() <= 8192 => Ok((Some(text), None)),
        #[cfg(any(target_os = "macos", test))]
        SpeechText::Final(text) if text.len() <= 8192 => Ok((None, Some(text))),
        #[cfg(any(target_os = "macos", test))]
        _ => Err("stt_failed"),
    }
}
