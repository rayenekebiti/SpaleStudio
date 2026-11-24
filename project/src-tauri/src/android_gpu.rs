use ash::{vk, Entry};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

pub const HELPER_FLAG: &str = "--android-gpu-inventory";
const PROTOCOL: u64 = 1;

fn system_loader() -> Result<PathBuf, String> {
    use std::os::windows::ffi::OsStringExt;
    use windows::Win32::System::SystemInformation::GetSystemDirectoryW;
    let mut buffer = vec![0u16; 32768];
    let length = unsafe { GetSystemDirectoryW(Some(&mut buffer)) } as usize;
    if length == 0 || length >= buffer.len() {
        return Err("The Windows system directory could not be located.".into());
    }
    Ok(PathBuf::from(std::ffi::OsString::from_wide(&buffer[..length])).join("vulkan-1.dll"))
}

struct Instance(ash::Instance);
impl Drop for Instance {
    fn drop(&mut self) {
        unsafe { self.0.destroy_instance(None) };
    }
}

fn probe(loader: &Path) -> Result<Vec<Value>, String> {
    if !loader.is_file() {
        return Err("A Vulkan driver is not installed. Automatic selection remains available.".into());
    }
    let entry = unsafe { Entry::load_from(loader) }
        .map_err(|_| "The installed Vulkan driver could not be loaded.".to_string())?;
    let app = vk::ApplicationInfo::default().api_version(vk::API_VERSION_1_0);
    let config = vk::InstanceCreateInfo::default().application_info(&app);
    let instance = Instance(unsafe { entry.create_instance(&config, None) }
        .map_err(|error| format!("Vulkan discovery could not start (code {}).", error.as_raw()))?);
    let devices = unsafe { instance.0.enumerate_physical_devices() }
        .map_err(|error| format!("Vulkan devices could not be read (code {}).", error.as_raw()))?;
    if devices.len() > 64 {
        return Err("The Vulkan driver returned an unsupported device inventory.".into());
    }
    let mut adapters = Vec::new();
    for device in devices {
        let properties = unsafe { instance.0.get_physical_device_properties(device) };
        let kind = match properties.device_type {
            vk::PhysicalDeviceType::INTEGRATED_GPU => "integrated",
            vk::PhysicalDeviceType::DISCRETE_GPU => "discrete",
            vk::PhysicalDeviceType::OTHER => "other",
            _ => continue,
        };
        let graphics = unsafe { instance.0.get_physical_device_queue_family_properties(device) }
            .iter().any(|queue| queue.queue_count > 0 && queue.queue_flags.contains(vk::QueueFlags::GRAPHICS));
        if !graphics { continue; }
        let Some(end) = properties.device_name.iter().position(|byte| *byte == 0) else { continue; };
        let bytes: Vec<u8> = properties.device_name[..end].iter().map(|byte| *byte as u8).collect();
        let Ok(name) = String::from_utf8(bytes) else { continue; };
        adapters.push(json!({"id":name,"name":name,"vendorId":properties.vendor_id,"deviceType":kind}));
    }
    let adapters = selectable_adapters(adapters);
    if adapters.is_empty() {
        Err("No uniquely identifiable Vulkan graphics adapters were found. Automatic selection remains available.".into())
    } else {
        Ok(adapters)
    }
}

pub(crate) fn selectable_adapters(adapters: Vec<Value>) -> Vec<Value> {
    adapters.iter().filter(|adapter| {
        let Some(name) = adapter["name"].as_str() else { return false; };
        let name_lower = name.to_lowercase();
        crate::androidsdk::valid_adapter_name(name)
            && !name.as_bytes()[0].is_ascii_digit()
            && name_lower != "auto"
            && adapter["id"] == name
            && adapter["vendorId"].as_u64().is_some_and(|vendor| vendor <= u32::MAX as u64)
            && matches!(adapter["deviceType"].as_str(), Some("integrated" | "discrete" | "other"))
            && adapters.iter().filter(|other| other["name"].as_str()
                .is_some_and(|other| other.to_lowercase().contains(&name_lower))).count() == 1
    }).cloned().collect()
}

pub fn decode_reply(stdout: &str) -> Result<Vec<Value>, String> {
    if stdout.len() > 128 * 1024 {
        return Err("Vulkan discovery returned an oversized response.".into());
    }
    let reply: Value = serde_json::from_str(stdout)
        .map_err(|_| "Vulkan discovery returned an invalid response.".to_string())?;
    if reply["protocol"].as_u64() != Some(PROTOCOL) {
        return Err("Vulkan discovery returned an unsupported response.".into());
    }
    if let Some(error) = reply["error"].as_str() {
        return Err(error.chars().take(300).collect());
    }
    let adapters = reply["adapters"].as_array()
        .filter(|adapters| adapters.len() <= 64)
        .ok_or_else(|| "Vulkan discovery did not return a valid inventory.".to_string())?;
    let checked = selectable_adapters(adapters.clone());
    if checked.is_empty() || checked.len() != adapters.len() {
        return Err("Vulkan discovery did not return uniquely selectable graphics adapters.".into());
    }
    Ok(checked)
}

pub fn maybe_serve() -> bool {
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() != Some(std::ffi::OsStr::new(HELPER_FLAG)) { return false; }
    let result = if args.next().is_some() {
        Err("Vulkan discovery does not accept additional arguments.".into())
    } else {
        system_loader().and_then(|loader| probe(&loader))
    };
    let reply = match result {
        Ok(adapters) => json!({"protocol":PROTOCOL,"adapters":adapters}),
        Err(error) => json!({"protocol":PROTOCOL,"error":error}),
    };
    use std::io::Write;
    let _ = writeln!(std::io::stdout().lock(), "{reply}");
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    fn adapter(name: &str, vendor: u32, kind: &str) -> Value {
        json!({"id":name,"name":name,"vendorId":vendor,"deviceType":kind})
    }
    #[test]
    fn hardware_inventory_is_vendor_neutral_and_round_trips() {
        let adapters = vec![
            adapter("AMD Radeon RX 7900 XTX", 0x1002, "discrete"),
            adapter("AMD Radeon(TM) Graphics", 0x1002, "integrated"),
            adapter("NVIDIA GeForce RTX 3070 Ti Laptop GPU", 0x10de, "discrete"),
            adapter("Intel Arc A770", 0x8086, "discrete"),
        ];
        let reply = json!({"protocol":PROTOCOL,"adapters":adapters}).to_string();
        assert_eq!(decode_reply(&reply).unwrap(), adapters);
    }
    #[test]
    fn ambiguous_names_cannot_select_another_device() {
        let adapters = ["Example GPU", "Example GPU Plus", "Duplicate", "duplicate", "123 GPU", "auto", "bad\0name"]
            .into_iter().map(|name| adapter(name, 0x1002, "discrete")).collect();
        let available = selectable_adapters(adapters);
        assert_eq!(available.len(), 1);
        assert_eq!(available[0]["name"], "Example GPU Plus");
    }
    #[test]
    fn helper_failures_and_malformed_results_never_look_successful() {
        for reply in ["", "[]", "{\"protocol\":2,\"adapters\":[]}", "{\"protocol\":1,\"adapters\":[]}"] {
            assert!(decode_reply(reply).is_err());
        }
        let error = json!({"protocol":PROTOCOL,"error":"Driver missing"});
        assert_eq!(decode_reply(&error.to_string()).unwrap_err(), "Driver missing");
        let mut invalid = adapter("AMD GPU", 0x1002, "discrete");
        invalid["id"] = json!("different GPU");
        assert!(decode_reply(&json!({"protocol":PROTOCOL,"adapters":[invalid]}).to_string()).is_err());
        assert!(decode_reply(&"x".repeat(128 * 1024 + 1)).is_err());
    }
    #[test]
    fn missing_loader_is_a_recoverable_error() {
        let missing = std::env::temp_dir().join(format!("spale-missing-vulkan-{}.dll", crate::core::new_uuid()));
        assert!(!missing.exists());
        assert!(probe(&missing).unwrap_err().contains("not installed"));
    }
    #[test]
    fn loader_is_the_os_system_path() {
        let path = system_loader().unwrap();
        assert!(path.is_absolute());
        assert_eq!(path.file_name().unwrap(), "vulkan-1.dll");
        assert!(path.parent().unwrap().is_dir());
    }
}
