//! sherpa-onnx v2.0.4, 64-bit c-api.h. Load only the installed absolute path.
use std::ffi::{c_char, c_void, CStr, CString};
use std::path::Path;

type R<T> = Result<T, &'static str>;
type Ptr = *const c_void;
type Free = unsafe extern "C" fn(Ptr);
type Create = unsafe extern "C" fn(Ptr) -> Ptr;
type Accept = unsafe extern "C" fn(Ptr, i32, *const f32, i32);
type Decode = unsafe extern "C" fn(Ptr, Ptr);
const RATE: i32 = 16000;
const _: () = assert!(std::mem::size_of::<Ptr>() == 8);

#[cfg(unix)]
mod loader {
    use super::*;
    use std::os::unix::ffi::OsStrExt;
    #[cfg_attr(target_os = "linux", link(name = "dl"))]
    extern "C" {
        fn dlopen(path: *const c_char, flags: i32) -> Ptr;
        pub(super) fn dlsym(handle: Ptr, name: *const c_char) -> Ptr;
        fn dlclose(handle: Ptr) -> i32;
    }
    pub(super) struct Library(pub Ptr);
    impl Library {
        pub fn open(path: &Path) -> R<Self> {
            let name = CString::new(path.as_os_str().as_bytes()).map_err(|_| "invalid path")?;
            let local = if cfg!(target_os = "macos") { 4 } else { 0 };
            let h = unsafe { dlopen(name.as_ptr(), 2 | local) }; // RTLD_NOW | RTLD_LOCAL
            if h.is_null() { return Err("cannot load sherpa"); }
            Ok(Self(h))
        }
    }
    impl Drop for Library {
        fn drop(&mut self) { unsafe { dlclose(self.0); } }
    }
}

#[cfg(windows)]
mod loader {
    use super::*;
    use std::os::windows::ffi::OsStrExt;
    use crate::win32_ffi::capture::{LoadLibraryExW, GetProcAddress, FreeLibrary};
    pub(super) unsafe fn dlsym(handle: Ptr, name: *const c_char) -> Ptr {
        unsafe { GetProcAddress(handle as isize, name.cast()) }
    }
    pub(super) struct Library(pub Ptr, Ptr);
    fn load(path: &Path) -> R<Ptr> {
        let mut name: Vec<_> = path.as_os_str().encode_wide().collect();
        if name.contains(&0) || !path.is_absolute() { return Err("invalid DLL path"); }
        name.push(0);
        // LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32
        let h = unsafe { LoadLibraryExW(name.as_ptr(), 0, 0x100 | 0x800) } as Ptr;
        if h.is_null() { return Err("cannot load speech DLL"); }
        Ok(h)
    }
    impl Library {
        pub fn open(path: &Path) -> R<Self> {
            let dir = path.parent().ok_or("invalid DLL path")?;
            let mut lib = Self(std::ptr::null(), std::ptr::null());
            let local = dir.join("onnxruntime.dll");
            if local.is_file() {
                lib.1 = load(&local)?;
            } else if let Some(root) = dir.parent() {
                let bin = root.join("bin/onnxruntime.dll");
                lib.1 = load(&bin)?;
            }
            lib.0 = load(path)?;
            Ok(lib)
        }
    }
    impl Drop for Library {
        fn drop(&mut self) {
            for h in [self.0, self.1] {
                if !h.is_null() { unsafe { FreeLibrary(h as isize); } }
            }
        }
    }
}
use loader::Library;

// Resolve every entry before creating native objects. The library drops last.
macro_rules! api {
    ($name:ident { $($field:ident: $ty:ty => $symbol:ident),+ }) => {
        struct $name { $($field: $ty,)+ _lib: Library }
        impl $name {
            fn open(path: &Path) -> R<Self> {
                if !path.is_absolute() { return Err("absolute library path required"); }
                let lib = Library::open(path)?;
                $(let key = concat!("SherpaOnnx", stringify!($symbol), "\0");
                let ptr = unsafe { loader::dlsym(lib.0, key.as_ptr().cast()) };
                if ptr.is_null() { return Err(stringify!($symbol)); }
                let $field = unsafe { std::mem::transmute::<Ptr, $ty>(ptr) };)+
                Ok(Self { $($field,)+ _lib: lib })
            }
        }
    };
}
api!(OfflineApi {
    create: Create => CreateOfflineRecognizer, destroy: Free => DestroyOfflineRecognizer,
    stream: Create => CreateOfflineStream, close: Free => DestroyOfflineStream,
    accept: Accept => AcceptWaveformOffline, decode: Decode => DecodeOfflineStream,
    result: Create => GetOfflineStreamResult, release: Free => DestroyOfflineRecognizerResult
});
api!(KeywordApi {
    create: Create => CreateKeywordSpotter, destroy: Free => DestroyKeywordSpotter,
    stream: Create => CreateKeywordStream, close: Free => DestroyOnlineStream,
    accept: Accept => OnlineStreamAcceptWaveform, decode: Decode => DecodeKeywordStream,
    ready: unsafe extern "C" fn(Ptr, Ptr) -> i32 => IsKeywordStreamReady,
    result: unsafe extern "C" fn(Ptr, Ptr) -> Ptr => GetKeywordResult,
    reset: Decode => ResetKeywordStream, release: Free => DestroyKeywordResult
});

struct Owned(Ptr, Free);
impl Owned {
    fn new(p: Ptr, free: Free) -> R<Self> {
        if p.is_null() { return Err("sherpa creation failed"); }
        Ok(Self(p, free))
    }
    // Both result snapshots start with a nullable const char* owned by the snapshot.
    unsafe fn text(&self) -> R<&str> {
        let p = unsafe { *self.0.cast::<*const c_char>() };
        if p.is_null() { return Ok(""); }
        unsafe { CStr::from_ptr(p) }.to_str().map_err(|_| "invalid sherpa UTF-8")
    }
}
impl Drop for Owned {
    fn drop(&mut self) { unsafe { (self.1)(self.0) } }
}

#[repr(C, align(8))]
struct Config<const N: usize>([u8; N]);
type OfflineConfig = Config<640>;
type KeywordConfig = Config<192>;
// Absolute byte offsets, including the 8-byte feature config prefix.
const OFFLINE_PTRS: [usize; 7] = [32, 104, 120, 128, 160, 168, 544];
const OFFLINE_INTS: [usize; 3] = [112, 176, 552];
const KEYWORD_PTRS: [usize; 6] = [8, 16, 24, 56, 72, 176];
const KEYWORD_INTS: [usize; 6] = [64, 152, 156, 160, 164, 184];
impl<const N: usize> Config<N> {
    fn new() -> Self {
        let mut c = Self([0; N]);
        c.int(0, RATE);
        c.int(4, 80);
        c
    }
    fn int(&mut self, offset: usize, value: i32) {
        self.0[offset..offset + 4].copy_from_slice(&value.to_ne_bytes());
    }
    fn string(&mut self, offset: usize, value: &CStr) {
        self.0[offset..offset + 8].copy_from_slice(&(value.as_ptr() as usize).to_ne_bytes());
    }
}
fn file(dir: &Path, name: &str) -> R<CString> {
    let path = dir.join(name);
    if !path.is_file() { return Err("missing sherpa model file"); }
    CString::new(path.to_str().ok_or("non-UTF8 model path")?).map_err(|_| "invalid model path")
}
fn length(n: usize) -> R<i32> { n.try_into().map_err(|_| "sherpa input too long") }

pub struct OfflineRecognizer {
    engine: Owned,
    api: OfflineApi,
}
// Exclusive ownership: no shared access, and native objects drop before their API.
unsafe impl Send for OfflineRecognizer {}
impl OfflineRecognizer {
    pub fn new(lib: &Path, dir: &Path, model: &str) -> R<Self> {
        let weights = file(dir, "model.int8.onnx")?;
        let tokens = file(dir, "tokens.txt")?;
        let mut c = OfflineConfig::new();
        let [para, vocab, provider, kind, sense, lang, method] = OFFLINE_PTRS;
        let [threads, itn, paths] = OFFLINE_INTS;
        match model {
            "paraformer-zh" | "paraformer" => {
                c.string(para, &weights);
                c.string(kind, c"paraformer");
            }
            "sensevoice-small" | "sensevoice" | "sense_voice" => {
                c.string(sense, &weights);
                c.string(lang, c"auto");
                c.int(itn, 1);
            }
            _ => return Err("unsupported speech model"),
        }
        c.string(vocab, &tokens);
        c.int(threads, 4);
        c.string(provider, c"cpu");
        c.string(method, c"greedy_search");
        c.int(paths, 4);
        let api = OfflineApi::open(lib)?;
        let engine = Owned::new(unsafe { (api.create)(c.0.as_ptr().cast()) }, api.destroy)?;
        Ok(Self { engine, api })
    }
    pub fn decode(&mut self, samples: &[f32]) -> R<String> {
        if samples.is_empty() { return Ok(String::new()); }
        let (a, e) = (&self.api, self.engine.0);
        unsafe {
            let stream = Owned::new((a.stream)(e), a.close)?;
            (a.accept)(stream.0, RATE, samples.as_ptr(), length(samples.len())?);
            (a.decode)(e, stream.0);
            let result = Owned::new((a.result)(stream.0), a.release)?;
            Ok(result.text()?.to_owned())
        }
    }
}

pub struct KeywordSpotter {
    stream: Option<Owned>,
    engine: Owned,
    api: KeywordApi,
}
// Stream and spotter move together, with all operations requiring &mut self.
unsafe impl Send for KeywordSpotter {}
impl KeywordSpotter {
    pub fn new(lib: &Path, dir: &Path, keywords: &str) -> R<Self> {
        let encoder = file(dir, "encoder-epoch-13-avg-2-chunk-16-left-64.int8.onnx")?;
        let decoder = file(dir, "decoder-epoch-13-avg-2-chunk-16-left-64.onnx")?;
        let joiner = file(dir, "joiner-epoch-13-avg-2-chunk-16-left-64.int8.onnx")?;
        let tokens = file(dir, "tokens.txt")?;
        if keywords.trim().is_empty() { return Err("empty keywords"); }
        let words = CString::new(keywords).map_err(|_| "invalid keywords")?;
        let mut c = KeywordConfig::new();
        let [enc, dec, join, vocab, provider, buf] = KEYWORD_PTRS;
        let [threads, paths, blanks, score, threshold, size] = KEYWORD_INTS;
        c.string(enc, &encoder);
        c.string(dec, &decoder);
        c.string(join, &joiner);
        c.string(vocab, &tokens);
        c.int(threads, 2);
        c.string(provider, c"cpu");
        c.int(paths, 4);
        c.int(blanks, 1);
        c.int(score, 1.5f32.to_bits() as i32);
        c.int(threshold, 0.25f32.to_bits() as i32);
        c.string(buf, &words);
        c.int(size, length(keywords.len())?);
        let api = KeywordApi::open(lib)?;
        let engine = Owned::new(unsafe { (api.create)(c.0.as_ptr().cast()) }, api.destroy)?;
        Ok(Self { stream: None, engine, api })
    }
    pub fn start(&mut self) -> R<()> {
        self.stop();
        let p = unsafe { (self.api.stream)(self.engine.0) };
        self.stream = Some(Owned::new(p, self.api.close)?);
        Ok(())
    }
    pub fn stop(&mut self) { self.stream = None; }
    pub fn push(&mut self, samples: &[f32]) -> R<bool> {
        let s = self.stream.as_ref().ok_or("keyword stream stopped")?.0;
        if samples.is_empty() { return Ok(false); }
        let (a, e) = (&self.api, self.engine.0);
        let mut hit = false;
        unsafe {
            (a.accept)(s, RATE, samples.as_ptr(), length(samples.len())?);
            while (a.ready)(e, s) > 0 {
                (a.decode)(e, s);
                let result = Owned::new((a.result)(e, s), a.release)?;
                if !result.text()?.is_empty() {
                    (a.reset)(e, s);
                    hit = true;
                }
            }
        }
        Ok(hit)
    }
}

#[test]
fn config_abi_v2_0_4() {
    use std::mem::{align_of, size_of};
    assert_eq!((size_of::<OfflineConfig>(), align_of::<OfflineConfig>()), (640, 8));
    assert_eq!((size_of::<KeywordConfig>(), align_of::<KeywordConfig>()), (192, 8));
    let mut offline = OfflineConfig::new();
    let mut kws = KeywordConfig::new();
    assert_eq!(offline.0[..4], 16000i32.to_ne_bytes());
    assert_eq!(kws.0[4..8], 80i32.to_ne_bytes());
    assert_eq!(OFFLINE_PTRS, [32, 104, 120, 128, 160, 168, 544]);
    assert_eq!(OFFLINE_INTS, [112, 176, 552]);
    assert_eq!(KEYWORD_PTRS, [8, 16, 24, 56, 72, 176]);
    assert_eq!(KEYWORD_INTS, [64, 152, 156, 160, 164, 184]);
    let value = c"test";
    for offset in [32, 104, 120, 128, 160, 168, 544] {
        offline.string(offset, value);
        assert_eq!(offline.0[offset..offset+8], (value.as_ptr() as usize).to_ne_bytes());
    }
    for offset in [8, 16, 24, 56, 72, 176] {
        kws.string(offset, value);
        assert_eq!(kws.0[offset..offset+8], (value.as_ptr() as usize).to_ne_bytes());
    }
    kws.int(184, 7);
    assert_eq!(kws.0[184..188], 7i32.to_ne_bytes());
    assert_eq!(kws.0[168..176], [0; 8]);
}
