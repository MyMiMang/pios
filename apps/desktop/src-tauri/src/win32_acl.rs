//! Private helper for the sidecar. No path, SID, or system diagnostic goes to stdout.
use std::{env, ffi::c_void, ptr::{null_mut, read_unaligned}};

type Ptr = *mut c_void;
type Check<T> = Result<T, i32>;
const FULL: u32 = 0x1f01ff;
const DIRECTORY: u32 = 0x10;
const REPARSE: u32 = 0x400;
const OWNER: u32 = 1;
const DACL: u32 = 4;
const PROTECTED_DACL: u32 = 0x80000000;
const FILE_OBJECT: i32 = 1;
const ADMIN: &str = "S-1-5-32-544";
const SYSTEM: &str = "S-1-5-18";

#[link(name = "kernel32")]
unsafe extern "system" {
    fn GetCurrentProcess() -> isize;
    fn CloseHandle(h: isize) -> i32;
    fn LocalFree(p: Ptr) -> Ptr;
    fn GetFileAttributesW(path: *const u16) -> u32;
}
#[link(name = "advapi32")]
unsafe extern "system" {
    fn OpenProcessToken(process: isize, rights: u32, token: *mut isize) -> i32;
    fn GetTokenInformation(token: isize, class: i32, buffer: Ptr, bytes: u32, used: *mut u32) -> i32;
    fn GetNamedSecurityInfoW(path: *const u16, kind: i32, flags: u32, owner: *mut Ptr,
        group: *mut Ptr, dacl: *mut Ptr, sacl: *mut Ptr, descriptor: *mut Ptr) -> u32;
    fn SetNamedSecurityInfoW(path: *const u16, kind: i32, flags: u32, owner: Ptr,
        group: Ptr, dacl: Ptr, sacl: Ptr) -> u32;
    fn GetSecurityDescriptorControl(sd: Ptr, control: *mut u16, rev: *mut u32) -> i32;
    fn InitializeAcl(acl: Ptr, size: u32, rev: u32) -> i32;
    fn AddAccessAllowedAceEx(acl: Ptr, rev: u32, flags: u32, mask: u32, sid: Ptr) -> i32;
    fn GetAclInformation(acl: Ptr, info: Ptr, size: u32, class: i32) -> i32;
    fn GetAce(acl: Ptr, index: u32, ace: *mut Ptr) -> i32;
    fn ConvertStringSidToSidW(text: *const u16, sid: *mut Ptr) -> i32;
    fn EqualSid(a: Ptr, b: Ptr) -> i32;
    fn IsValidSid(sid: Ptr) -> i32;
    fn CheckTokenMembership(token: isize, sid: Ptr, member: *mut i32) -> i32;
}
struct Local(Ptr);
impl Drop for Local {
    fn drop(&mut self) { unsafe { LocalFree(self.0); } }
}
struct Token(isize);
impl Drop for Token {
    fn drop(&mut self) { unsafe { CloseHandle(self.0); } }
}
fn wide(s: &str) -> Vec<u16> { s.encode_utf16().chain([0]).collect() }
fn builtin(name: &str) -> Check<Local> {
    let mut sid = null_mut();
    if unsafe { ConvertStringSidToSidW(wide(name).as_ptr(), &mut sid) } == 0 { return Err(2); }
    Ok(Local(sid))
}
fn same(a: Ptr, b: Ptr) -> bool { unsafe { EqualSid(a, b) != 0 } }

// TOKEN_USER embeds a pointer into this aligned allocation; keep its address stable.
struct Identity {
    user: Box<[usize; 64]>, system: Local, admins: Local, admin: bool,
}
impl Identity {
    fn current() -> Check<Self> {
        let mut token = 0;
        let mut user = Box::new([0usize; 64]);
        let mut size = 0;
        let mut elevated = 0u32;
        let mut member = 0;
        let admins = builtin(ADMIN)?;
        unsafe {
            if OpenProcessToken(GetCurrentProcess(), 8, &mut token) == 0 { return Err(2); }
            let token = Token(token);
            if GetTokenInformation(token.0, 1, user.as_mut_ptr().cast(), size_of_val(&*user) as u32, &mut size) == 0
                || GetTokenInformation(token.0, 20, (&raw mut elevated).cast(), 4, &mut size) == 0
                || CheckTokenMembership(0, admins.0, &mut member) == 0 { return Err(2); }
        }
        Ok(Self { user, system: builtin(SYSTEM)?, admins, admin: elevated != 0 && member != 0 })
    }
    fn trusted(&self) -> [Ptr; 3] { [self.user[0] as Ptr, self.system.0, self.admins.0] }
}
struct Security {
    _descriptor: Local, owner: Ptr, acl: Ptr, protected: bool,
}
impl Security {
    fn read(path: &[u16]) -> Check<Self> {
        let (mut owner, mut acl, mut sd) = (null_mut(), null_mut(), null_mut());
        let (mut control, mut rev) = (0, 0);
        unsafe {
            if GetNamedSecurityInfoW(path.as_ptr(), FILE_OBJECT, OWNER | DACL, &mut owner,
                null_mut(), &mut acl, null_mut(), &mut sd) != 0 { return Err(2); }
            let descriptor = Local(sd);
            if owner.is_null() || IsValidSid(owner) == 0 { return Err(2); }
            if acl.is_null() || GetSecurityDescriptorControl(sd, &mut control, &mut rev) == 0 { return Err(3); }
            Ok(Self { _descriptor: descriptor, owner, acl, protected: control & 0x1000 != 0 })
        }
    }
    fn verify(&self, id: &Identity, mode: &str, is_dir: bool, readback: bool) -> Check<()> {
        let trusted = id.trusted();
        let private = mode != "0";
        let own = same(self.owner, trusted[0]);
        let legacy = private && !own && !id.admin;
        if !own && !same(self.owner, id.admins.0) && (private || !same(self.owner, id.system.0)) { return Err(2); }
        if legacy && is_dir && !self.protected { return Err(2); }
        if readback && (!own || !self.protected) { return Err(3); }
        if mode == "harden" && !readback && !legacy { return Ok(()); }
        let mut info = [0u32; 3]; // ACL_SIZE_INFORMATION
        if unsafe { GetAclInformation(self.acl, info.as_mut_ptr().cast(), 12, 2) } == 0 { return Err(3); }
        let mut grants = [false; 3];
        let forbidden_flags = if is_dir { 0x18 } else { 0x08 };
        let forbidden_mask = if private { 0xD00D0157u32 } else { 0x500D0156u32 };
        for i in 0..info[0] {
            let mut raw = null_mut();
            // GetAce returns an ACE inside the descriptor, valid until Security drops.
            unsafe {
                if GetAce(self.acl, i, &mut raw) == 0 || raw.is_null() { return Err(3); }
                let ace = raw.cast::<u8>();
                let offset = (ace as usize).checked_sub(self.acl as usize).ok_or(3)?;
                let available = (info[1] as usize).checked_sub(offset).ok_or(3)?;
                if offset < 8 || available < 4 { return Err(3); }
                let size = read_unaligned(ace.add(2).cast::<u16>()) as usize;
                if !valid_extent(size, available) { return Err(3); }
                let flags = *ace.add(1);
                if *ace == 1 && !readback { continue; } // ACCESS_DENIED_ACE
                if *ace != 0 { return Err(3); } // reject unknown and conditional grants
                if size < 16 + 4 * (*ace.add(9) as usize) { return Err(3); }
                let mask = read_unaligned(ace.add(4).cast::<u32>());
                let sid = ace.add(8).cast();
                if IsValidSid(sid) == 0 { return Err(3); }
                let mut matched = false;
                for (n, &other) in trusted.iter().enumerate() {
                    if same(other, sid) {
                        matched = true;
                        if readback && (flags != 3 || mask != FULL) { return Err(3); }
                        if flags & forbidden_flags == 0 && mask == FULL { grants[n] = true; }
                    }
                }
                if !matched && (legacy || readback || (flags & 8 == 0 && mask & forbidden_mask != 0)) {
                    return Err(3);
                }
            }
        }
        if legacy && !grants[0] { return Err(2); }
        if readback && !grants.into_iter().all(|v| v) { return Err(3); }
        Ok(())
    }
}
fn apply(path: &[u16], owner: Option<Ptr>, grants: &[Ptr]) -> Check<()> {
    let mut buf = [0u32; 256];
    let acl = buf.as_mut_ptr().cast();
    let flags = DACL | PROTECTED_DACL | if owner.is_some() { OWNER } else { 0 };
    unsafe {
        if InitializeAcl(acl, 1024, 2) == 0 { return Err(3); }
        for (i, &sid) in grants.iter().enumerate() {
            if grants[..i].iter().any(|&prev| same(prev, sid)) { continue; }
            if AddAccessAllowedAceEx(acl, 2, 3, FULL, sid) == 0 { return Err(3); }
        }
        if SetNamedSecurityInfoW(path.as_ptr(), FILE_OBJECT, flags, owner.unwrap_or(null_mut()),
            null_mut(), acl, null_mut()) != 0 { return Err(3); }
    }
    Ok(())
}
fn check(path: &str, mode: &str) -> Check<()> {
    if !matches!(mode, "chain" | "0" | "1" | "harden") || path.contains(['\0', '/'])
        || !matches!(path.as_bytes(), [b'A'..=b'Z' | b'a'..=b'z', b':', b'\\', ..]) { return Err(4); }
    let mut current = path[..3].to_string();
    let mut parts = path[3..].split('\\').peekable();
    let mut last_attrs = 0u32;
    while let Some(part) = parts.next() {
        if matches!(part, "" | "." | "..") || part.contains(':') { return Err(4); }
        current.push_str(part);
        let attrs = unsafe { GetFileAttributesW(wide(&current).as_ptr()) };
        if attrs == u32::MAX || attrs & REPARSE != 0 || (attrs & DIRECTORY == 0 && (parts.peek().is_some() || matches!(mode, "chain" | "harden"))) { return Err(4); }
        last_attrs = attrs;
        current.push('\\');
    }
    if mode == "chain" { return Ok(()); }
    let is_dir = last_attrs & DIRECTORY != 0;
    let path = wide(path);
    let id = Identity::current()?;
    let acl = Security::read(&path)?;
    acl.verify(&id, mode, is_dir, false)?;
    if mode == "harden" {
        let grants = id.trusted();
        apply(&path, (!same(acl.owner, grants[0])).then_some(grants[0]), &grants)?;
        Security::read(&path)?.verify(&id, mode, true, true)?;
    }
    Ok(())
}
fn valid_extent(size: usize, available: usize) -> bool {
    size >= 16 && size <= available && size.is_multiple_of(4)
}
fn decode(encoded: &str) -> Check<String> {
    if !encoded.len().is_multiple_of(4) || encoded.ends_with("===") { return Err(4); }
    let mut bytes = Vec::new();
    let (mut bits, mut value) = (0, 0u32);
    for c in encoded.trim_end_matches('=').bytes() {
        let digit = match c {
            b'A'..=b'Z' => c - b'A', b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52, b'+' => 62, b'/' => 63, _ => return Err(4),
        };
        value = (value << 6) | u32::from(digit);
        bits += 6;
        if bits >= 8 { bits -= 8; bytes.push((value >> bits) as u8); }
    }
    if bits > 4 || (value & ((1 << bits) - 1)) != 0 { return Err(4); }
    String::from_utf8(bytes).map_err(|_| 4)
}
pub fn cli() -> Check<i32> {
    let path = decode(&env::var("PIOS_ACL_PATH_B64").map_err(|_| 4)?)?;
    check(&path, &env::var("PIOS_ACL_MODE").map_err(|_| 4)?)?;
    print!("valid");
    Ok(0)
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    #[test]
    fn bounds_and_encoding() {
        assert!(valid_extent(20, 20));
        for size in [12, 17, 24] { assert!(!valid_extent(size, 20)); }
        assert_eq!(decode("YQ==").unwrap(), "a");
        for input in ["YQ", "YQ======", "YR==", "/w=="] { assert_eq!(decode(input), Err(4)); }
    }
    #[test]
    fn private_directory_child_file_and_untrusted_grant() {
        let dir = env::temp_dir().join(format!("pios-acl-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir(&dir).unwrap();
        let path = dir.to_str().unwrap();
        for mode in ["harden", "1", "0", "chain"] { check(path, mode).unwrap(); }
        let file = dir.join("instance.json");
        std::fs::write(&file, "{}").unwrap();
        let file_path = file.to_str().unwrap();
        check(file_path, "1").unwrap();
        let mut non_admin = Identity::current().unwrap();
        non_admin.admin = false;
        Security::read(&wide(file_path)).unwrap().verify(&non_admin, "1", false, false).unwrap();
        let id = Identity::current().unwrap();
        let everyone = builtin("S-1-1-0").unwrap();
        let mut grants = id.trusted().to_vec();
        grants.push(everyone.0);
        apply(&wide(path), None, &grants).unwrap();
        assert_eq!(check(path, "1"), Err(3));
        check(path, "harden").unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
