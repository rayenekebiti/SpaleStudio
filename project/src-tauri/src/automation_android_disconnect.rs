use serde_json::{json, Value};
use std::sync::{Arc, LazyLock, Mutex};

#[derive(Default)]
struct AdmissionState { workers: usize, disconnecting: bool }
#[derive(Default, Clone)]
struct Admission(Arc<Mutex<AdmissionState>>);
static ADMISSION: LazyLock<Admission> = LazyLock::new(Admission::default);
pub(crate) struct AndroidWorkGuard { admission: Admission }
pub(crate) struct DisconnectGuard { admission: Admission }
impl Admission {
    fn work(&self) -> Result<AndroidWorkGuard, String> {
        let mut state = self.0.lock().map_err(|_| "Android operation admission is unavailable")?;
        if state.disconnecting { return Err("A reviewed Android disconnect is in progress; retry this device action afterward".into()); }
        state.workers = state.workers.checked_add(1).ok_or("Too many active Android operations")?;
        Ok(AndroidWorkGuard { admission: self.clone() })
    }
    fn disconnect(&self) -> Result<DisconnectGuard, String> {
        let mut state = self.0.lock().map_err(|_| "Android operation admission is unavailable")?;
        if state.disconnecting || state.workers != 0 { return Err("Android device work is active; finish it explicitly before disconnecting".into()); }
        state.disconnecting = true;
        Ok(DisconnectGuard { admission: self.clone() })
    }
}
impl Drop for AndroidWorkGuard {
    fn drop(&mut self) { if let Ok(mut state) = self.admission.0.lock() { state.workers = state.workers.saturating_sub(1); } }
}
impl Drop for DisconnectGuard {
    fn drop(&mut self) { if let Ok(mut state) = self.admission.0.lock() { state.disconnecting = false; } }
}
pub(crate) fn admit_work() -> Result<AndroidWorkGuard, String> { ADMISSION.work() }
pub(crate) fn admit_transport_change() -> Result<DisconnectGuard,String> { ADMISSION.disconnect() }

fn endpoint(value: &str) -> Result<&str, String> {
    let socket = value.parse::<std::net::SocketAddrV4>().map_err(|_| "Select an existing canonical IPv4:port Wi-Fi device from android_devices")?;
    if socket.port() == 0 || socket.ip().is_unspecified() || socket.ip().is_multicast() || socket.ip().is_broadcast() || socket.to_string() != value {
        return Err("Unsupported Wi-Fi ADB endpoint; no discovery or connection was attempted".into());
    }
    Ok(value)
}
fn input_device<'a>(name: &str, input: &'a Value) -> Result<&'a str, String> {
    let object = input.as_object().ok_or("Android disconnect input must be an object")?;
    let keys: &[&str] = match name {
        "android_wifi_disconnect_plan" => &["device"],
        "android_wifi_disconnect" => &["device", "expectedRevision"],
        _ => return Err("Unsupported Android disconnect operation".into()),
    };
    if object.len() != keys.len() || object.keys().any(|key| !keys.contains(&key.as_str())) { return Err("Use the exact device identity and reviewed revision only".into()); }
    if name == "android_wifi_disconnect" && !input["expectedRevision"].as_str().is_some_and(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))) { return Err("Missing exact Wi-Fi device revision".into()); }
    endpoint(input["device"].as_str().ok_or("Missing exact Wi-Fi device identity")?)
}
fn rows_from_devices(bytes: &[u8]) -> Result<Value, String> {
    if bytes.len() > 1024 * 1024 { return Err("ADB device evidence exceeded its bound".into()); }
    let text = std::str::from_utf8(bytes).map_err(|_| "ADB returned invalid device evidence")?;
    let mut rows = Vec::new();
    for line in text.lines() {
        let fields: Vec<_> = line.split_whitespace().collect();
        if fields.len() < 2 || fields[0] == "List" || fields[0].starts_with('*') { continue; }
        if rows.len() >= 256 { return Err("ADB device list exceeds the supported bound".into()); }
        let field = |key: &str| fields.iter().find_map(|part| part.strip_prefix(key)).map(str::to_owned);
        let model = field("model:");
        rows.push(json!({"id":fields[0],"status":if fields[1]=="device"{"online"}else{fields[1]},
            "name":model.clone().or_else(||field("device:")).map(|s|s.replace('_'," ")).unwrap_or_else(||fields[0].into()),
            "model":model,"type":if fields[0].starts_with("emulator-"){"emulator"}else{"physical"},
            "connectionType":if fields[0].contains(':'){"wifi"}else{"usb"},"transportId":field("transport_id:")}));
    }
    Ok(json!(rows))
}
fn review_from_rows(rows: &Value, device: &str) -> Result<Value, String> {
    endpoint(device)?;
    let matching = rows.as_array().ok_or("ADB device evidence is unavailable")?.iter().filter(|row|row["id"]==device).collect::<Vec<_>>();
    if matching.len() != 1 { return Err("The exact Wi-Fi device is missing or ambiguous; refresh its state".into()); }
    let row = matching[0];
    if row["type"] != "physical" || row["connectionType"] != "wifi" { return Err("Only an existing authorized physical Wi-Fi ADB device can be disconnected".into()); }
    let snapshot = crate::automation_android::device_snapshot_from(rows, device)?;
    Ok(json!({"device":snapshot["device"],"endpoint":device,"revision":snapshot["revision"],
        "effect":"Disconnect this existing authorized Wi-Fi ADB endpoint only. App device operations, persistent device shells, starting/active previews and project processes must be idle. No pair, connect, authorization change, mirror start or task termination. External ADB clients are outside Studio admission."}))
}
fn verify_review(input: &Value, current: &Value, reviewed: Option<&Value>) -> Result<(), String> {
    if input.get("expectedRevision").is_some_and(|revision| revision != &current["revision"]) { return Err("The Wi-Fi device or transport changed; obtain a fresh disconnect plan".into()); }
    if reviewed.is_some_and(|review| review != current) { return Err("The exact Wi-Fi disconnect target changed after approval".into()); }
    Ok(())
}
fn execute_with(
    input: &Value, reviewed: &Value,
    mut read: impl FnMut() -> Result<Value, String>,
    disconnect: impl FnOnce(&str) -> Result<(), String>,
) -> Result<Value, String> {
    let device = input_device("android_wifi_disconnect", input)?;
    let current = review_from_rows(&read()?, device)?;
    verify_review(input, &current, Some(reviewed))?;
    if disconnect(device).is_err() {
        return Ok(json!({"endpoint":device,"transportId":current["device"]["transportId"],"outcome":"unconfirmed","retrySafe":false,"detail":"ADB did not confirm this single disconnect attempt. Inspect current device state before any fresh review."}));
    }
    let after = read();
    let absent = after.as_ref().ok().and_then(Value::as_array).is_some_and(|rows| !rows.iter().any(|row|row["id"]==device));
    Ok(json!({"endpoint":device,"transportId":current["device"]["transportId"],"outcome":if absent{"disconnected"}else{"unconfirmed"},"retrySafe":false,
        "detail":if absent{"The reviewed endpoint is absent from the current ADB device list."}else{"The endpoint remains present or its state could not be read. No second disconnect was attempted."},
        "paired":false,"connected":false,"tasksStopped":false}))
}
fn devices(guard: &DisconnectGuard) -> Result<Value, String> {
    crate::android::disconnect_devices(guard)
}
pub fn handles(name: &str) -> bool { matches!(name, "android_wifi_disconnect_plan" | "android_wifi_disconnect") }
pub fn preflight(name: &str, input: &Value, root: &str) -> Result<Value, String> {
    let device = input_device(name, input)?;
    crate::automation::check_path(root, root)?;
    let admission = ADMISSION.disconnect()?;
    crate::lifetime::with_idle_project(|| {
        let _preview = crate::stream::idle_disconnect_guard()?;
        let review = review_from_rows(&devices(&admission)?, device)?;
        verify_review(input, &review, None)?;
        Ok(review)
    })
}
pub fn execute(name: &str, input: &Value, root: &str, reviewed: &Value) -> Result<Value, String> {
    input_device(name, input)?;
    crate::automation::check_path(root, root)?;
    if name == "android_wifi_disconnect_plan" { return preflight(name, input, root); }
    let admission = ADMISSION.disconnect()?;
    crate::lifetime::with_idle_project(|| {
        let _preview = crate::stream::idle_disconnect_guard()?;
        execute_with(input, reviewed, ||devices(&admission), |device| {
            let result = crate::android::disconnect_endpoint(&admission, device, &reviewed["device"]["adbServer"])?;
            let expected = format!("disconnected {device}");
            if std::str::from_utf8(&result.stdout).ok().map(str::trim) != Some(expected.as_str()) { return Err("ADB disconnect confirmation was unavailable".into()); }
            Ok(())
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn rows() -> Value { json!([{"id":"192.168.1.7:37123","status":"online","name":"Fixture","model":"Fixture","type":"physical","connectionType":"wifi","transportId":"42"}]) }
    fn input(review: &Value) -> Value { json!({"device":"192.168.1.7:37123","expectedRevision":review["revision"]}) }
    #[test] fn automation_wifi_disconnect_admission_preserves_work_and_rejects_races() {
        let gate = Admission::default();
        let first = gate.work().unwrap(); let second = gate.work().unwrap();
        assert!(gate.disconnect().is_err()); drop(first); assert!(gate.disconnect().is_err()); drop(second);
        let disconnect = gate.disconnect().unwrap(); assert!(gate.work().is_err()); assert!(gate.disconnect().is_err());
        drop(disconnect); assert!(gate.work().is_ok());
    }
    #[test] fn automation_wifi_disconnect_rejects_nonfinite_targets_and_extra_authority() {
        for device in ["", "192.168.1.7", "192.168.1.7:0", "192.168.1.7:037123", "0.0.0.0:5555", "255.255.255.255:5555", "224.0.0.1:5555", "example.com:5555", "emulator-5554", "[::1]:5555", "--all", "192.168.1.7:5555;other"] { assert!(endpoint(device).is_err(),"{device}"); }
        let mut value = json!({"device":"192.168.1.7:37123","command":"anything"});
        assert!(input_device("android_wifi_disconnect_plan",&value).is_err()); value.as_object_mut().unwrap().remove("command");
        assert!(input_device("android_wifi_disconnect_plan",&value).is_ok()); assert!(input_device("android_wifi_disconnect",&value).is_err());
    }
    #[test] fn automation_wifi_disconnect_requires_unique_authorized_wifi_transport() {
        for (key,value) in [("status","unauthorized"),("status","offline"),("connectionType","usb"),("type","emulator"),("transportId","0"),("transportId","not-a-transport")] {
            let mut rows = rows(); rows[0][key]=json!(value); assert!(review_from_rows(&rows,"192.168.1.7:37123").is_err());
        }
        let row=rows()[0].clone(); assert!(review_from_rows(&json!([row.clone(),row]),"192.168.1.7:37123").is_err());
    }
    #[test] fn automation_wifi_disconnect_binds_endpoint_model_and_transport_revision() {
        let original=rows(); let review=review_from_rows(&original,"192.168.1.7:37123").unwrap();
        for (key,value) in [("transportId","43"),("model","Other"),("name","Other")] {
            let mut changed=original.clone(); changed[0][key]=json!(value);
            assert!(execute_with(&input(&review),&review,||Ok(changed.clone()),|_|panic!("changed device must not disconnect")).is_err());
        }
        let mut changed=input(&review); changed["device"]=json!("192.168.1.8:37123");
        assert!(execute_with(&changed,&review,||Ok(original.clone()),|_|panic!("another endpoint must not disconnect")).is_err());
    }
    #[test] fn automation_wifi_disconnect_attempts_only_once_and_reports_uncertainty() {
        let original=rows(); let review=review_from_rows(&original,"192.168.1.7:37123").unwrap();
        let mut reads=0; let mut attempts=0;
        let result=execute_with(&input(&review),&review,||{reads+=1;Ok(if reads==1{original.clone()}else{json!([])})},|target|{attempts+=1;assert_eq!(target,"192.168.1.7:37123");Ok(())}).unwrap();
        assert_eq!(result["outcome"],"disconnected");assert_eq!(attempts,1);assert_eq!(reads,2);
        let uncertain=execute_with(&input(&review),&review,||Ok(original.clone()),|_|Err("timeout".into())).unwrap();
        assert_eq!(uncertain["outcome"],"unconfirmed");assert_eq!(uncertain["retrySafe"],false);
        let replaced=execute_with(&input(&review),&review,||Ok(original.clone()),|_|Ok(())).unwrap();assert_eq!(replaced["outcome"],"unconfirmed");
    }
    #[test] fn automation_wifi_disconnect_parser_is_bounded_and_keeps_transport_evidence() {
        let rows=rows_from_devices(b"List of devices attached\n192.168.1.7:37123 device product:fixture model:Fixture device:fixture transport_id:42\n").unwrap();
        assert_eq!(review_from_rows(&rows,"192.168.1.7:37123").unwrap()["device"]["transportId"],"42");
        assert!(rows_from_devices(&vec![b'x';1024*1024+1]).is_err()); assert!(rows_from_devices(&[255]).is_err());
    }
}
