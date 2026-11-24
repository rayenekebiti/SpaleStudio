use windows::core::{HSTRING, PWSTR};
use windows::Win32::Foundation::ERROR_SUCCESS;
use windows::Win32::System::Registry::{
    RegCloseKey, RegEnumKeyExW, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER,
    HKEY_LOCAL_MACHINE, KEY_READ, REG_VALUE_TYPE,
};

pub const ROOTS: [(HKEY, &str); 3] = [
    (HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Uninstall"),
    (HKEY_LOCAL_MACHINE, r"Software\Microsoft\Windows\CurrentVersion\Uninstall"),
    (HKEY_LOCAL_MACHINE, r"Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall"),
];

pub fn open(root: HKEY, path: &str) -> Option<HKEY> {
    let mut key = HKEY::default();
    let result = unsafe { RegOpenKeyExW(root, &HSTRING::from(path), None, KEY_READ, &mut key) };
    (result == ERROR_SUCCESS).then_some(key)
}

pub fn close(key: HKEY) {
    unsafe {
        let _ = RegCloseKey(key);
    }
}

pub fn subkeys(key: HKEY) -> Vec<String> {
    let mut out = Vec::new();
    let mut index = 0u32;
    loop {
        let mut buf = [0u16; 512];
        let mut len = buf.len() as u32;
        let result = unsafe {
            RegEnumKeyExW(key, index, Some(PWSTR(buf.as_mut_ptr())), &mut len, None, None, None, None)
        };
        if result != ERROR_SUCCESS {
            break;
        }
        out.push(String::from_utf16_lossy(&buf[..len as usize]));
        index += 1;
    }
    out
}

pub fn string_value(key: HKEY, name: &str) -> Option<String> {
    let mut kind = REG_VALUE_TYPE::default();
    let mut size = 0u32;
    let value = HSTRING::from(name);
    let result = unsafe { RegQueryValueExW(key, &value, None, Some(&mut kind), None, Some(&mut size)) };
    if result != ERROR_SUCCESS || size == 0 {
        return None;
    }
    let mut buf = vec![0u8; size as usize];
    let mut read = size;
    let result = unsafe {
        RegQueryValueExW(key, &value, None, Some(&mut kind), Some(buf.as_mut_ptr()), Some(&mut read))
    };
    if result != ERROR_SUCCESS {
        return None;
    }
    let wide: Vec<u16> = buf
        .chunks_exact(2)
        .map(|c| u16::from_le_bytes([c[0], c[1]]))
        .take_while(|&c| c != 0)
        .collect();
    Some(String::from_utf16_lossy(&wide))
}
