use super::{private::{ensure, read, now}, Seal};
use std::{io::{self, Write, BufRead, BufReader}, os::unix::{net::UnixStream, fs::{FileTypeExt, MetadataExt}}, path::Path, time::{Duration, Instant}, thread};
use serde_json::{Value, json};
pub fn meta(root: &Path) -> io::Result<Value> {
    read(&root.join("ctl/ctl.json"))
}

pub fn matched(m: &Value, s: &Seal) -> bool {
    m["version"] == 1
        && m["execPath"] == json!(s.node())
        && m["trialMode"] == true
        && m["txId"] == s.tx_id
        && m["instanceId"] == s.expected_instance_id
        && m["bootId"] != s.previous_boot_id
        && m["bootId"].as_str().is_some_and(super::hex64)
        && m["token"].as_str().is_some_and(super::hex64)
}

pub fn wait(root: &Path, s: &Seal, deadline: u64, exited: Option<&super::ExitSignal>) -> io::Result<Value> {
    let limit = Instant::now() + Duration::from_secs(45);
    let ready = || meta(root).ok().filter(|m| matched(m, s));
    while Instant::now() < limit && now() < deadline {
        if let Some(m) = ready() {
            return Ok(m);
        }
        if exited.is_some_and(|flag| flag.load(std::sync::atomic::Ordering::Acquire)) {
            // A wrapper can exit just before the sidecar publishes its identity.
            thread::sleep(Duration::from_millis(120));
            return ready().ok_or_else(|| io::Error::other("candidate_exited"));
        }
        thread::sleep(Duration::from_millis(80));
    }
    Err(io::Error::other("trial_timeout"))
}

pub fn call(root: &Path, s: &Seal, m: &Value, challenge: &str, verb: &str) -> io::Result<Value> {
    let socket = root.join("ctl/ctl.sock");
    let st = socket.symlink_metadata()?;
    ensure(matched(m, s)
        && m["socket"] == socket.to_str().unwrap_or("")
        && st.file_type().is_socket()
        && st.mode()&0o077 == 0
        && st.uid() == root.metadata()?.uid(), "invalid_socket")?;
    let mut stream = UnixStream::connect(socket)?;
    let timeout = Duration::from_secs(if verb == "abort" { 2 } else { 15 });
    stream.set_write_timeout(Some(timeout))?;
    stream.set_read_timeout(Some(Duration::from_millis(250)))?;
    let msg = json!( {
        "token": m["token"], "command": {
            "kind": format!("internal.release.{verb}"), "txId": s.tx_id, "challenge": challenge
        }
    });
    writeln!(stream, "{msg}")?;
    let end = Instant::now()+timeout;
    let mut buf = Vec::new();
    let mut reader = BufReader::new(stream);
    loop {
        ensure(Instant::now()<end, "reply_timeout")?;
        let chunk = match reader.fill_buf() {
            Err(e) if matches!(e.kind(), io::ErrorKind::TimedOut|io::ErrorKind::WouldBlock) => continue,
            result => result?,
        };
        ensure(!chunk.is_empty() && buf.len()+chunk.len() <= 32*1024*1024, "bad_response")?;
        if let Some(pos) = chunk.iter().position(|b|*b == b'\n') {
            buf.extend_from_slice(&chunk[..pos]);
            break
        }
        buf.extend_from_slice(chunk);
        let len = chunk.len();
        reader.consume(len);
    }
    let mut reply: Value = serde_json::from_slice(&buf)?;
    let v = take_reply(&mut reply)?;
    ensure(reply["ok"] == true
        && v["ok"] == true
        && v["txId"] == s.tx_id
        && (verb == "abort"||v["bootId"] == m["bootId"]), "trial_rejected")?;
    if matches!(verb, "probe"|"prepare") {
        ensure(v["sideEffectsBlocked"] == true
            && v["expectedCheckpointCount"] == s.expected_checkpoint_count
            && v["sealedManifestHash"] == s.sealed_manifest_hash, "seal_mismatch")?;
    }
    match verb {
        "probe" => ensure(v["challengeEcho"] == challenge
            && v["trialMode"] == true
            && v["instanceId"] == s.expected_instance_id
            && v["buildId"] == s.new_build
            && v["buildFingerprint"] == s.new_fingerprint
            && v["schemaVersion"].as_u64() == Some(u64::from(s.schema_version.ok_or(io::Error::other("schema_version"))?))
            && v["ledgerCompatible"] == true
            && v["ipcHealthy"] == true
            && v["toolBridgeReady"] == true, "bad_probe")?,
        "prepare" => ensure(v["readyForCommit"] == true && v["writerAcquired"] == true, "bad_prepare")?,
        _ => {}
    }
    Ok(v)
}

fn take_reply(reply: &mut Value) -> io::Result<Value> {
    reply.get_mut("value").map(Value::take).ok_or(io::Error::other("bad_response"))
}

#[test]
fn malformed_envelope_is_an_error_not_a_panic() {
    for mut reply in [json!([]), json!(false), json!({})] {
        assert!(take_reply(&mut reply).is_err());
    }
}
