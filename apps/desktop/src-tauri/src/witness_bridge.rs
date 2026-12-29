use crate::{
    host_witness::{probe_host_witness, HostWitnessSnapshot},
    protocol::{bytes, forbidden_ports, WitnessAuth},
};
use ring::digest;
use serde::Deserialize;
use std::{
    collections::HashMap,
    io::{self, Read, Write},
    net::{Ipv4Addr, TcpListener, TcpStream},
    sync::{atomic::{AtomicBool, Ordering}, Arc, Mutex},
    thread::{self, JoinHandle},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const PATH: &str = "/v1/host-witness";
const NATIVE_PATH: &str = "/v1/host-native";
const NATIVE_BODY: usize = 262_144;
const NATIVE_RESPONSE: usize = 2_097_152;
const NATIVE_BUDGET: Duration = Duration::from_millis(5000);
const HEAD_LIMIT: usize = 8192;
const BODY_LIMIT: usize = 1024;
const RESPONSE_LIMIT: usize = 32768;
const IO_BUDGET: Duration = Duration::from_millis(500);
const POLL: Duration = Duration::from_millis(2);
const WINDOW_MS: u64 = 30_000;
const NONCE_LIMIT: usize = 256;
const MIN_THRESHOLD: u64 = 350;
const BAD: &str = "400 Bad Request";
const DENIED: &str = "403 Forbidden";
const MISSING: &str = "404 Not Found";
type WireResult<T> = Result<T, &'static str>;

pub(crate) struct WitnessBridge {
    port: u16,
    stop: Arc<AtomicBool>,
    worker: Option<JoinHandle<()>>,
}

impl WitnessBridge {
    pub(crate) fn start(auth: WitnessAuth, deadline: Instant) -> WireResult<Self> {
        Self::with_probe(auth, deadline, probe_host_witness)
    }

    fn with_probe(auth: WitnessAuth, deadline: Instant,
        probe: impl Fn(u64) -> HostWitnessSnapshot + Send + Sync + 'static,
    ) -> WireResult<Self> {
        let forbidden = forbidden_ports()?;
        for _ in 0..8 {
            if Instant::now() >= deadline { break; }
            let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(|_| "unavailable")?;
            let port = listener.local_addr().map_err(|_| "unavailable")?.port();
            if port == auth.node_port() || forbidden.contains(&port) { continue; }
            listener.set_nonblocking(true).map_err(|_| "unavailable")?;
            let host = format!("127.0.0.1:{port}");
            let stop = Arc::new(AtomicBool::new(false));
            let quitting = Arc::clone(&stop);
            let worker = thread::Builder::new().name("pios-host-witness".into()).spawn(move || {
                let replay = Arc::new(Mutex::new(Replay::default()));
                let auth = Arc::new(auth);
                let probe = Arc::new(probe);
                let mut jobs: Vec<JoinHandle<()>> = Vec::new();
                while !quitting.load(Ordering::Acquire) {
                    jobs.retain(|job| !job.is_finished());
                    #[cfg(any(target_os = "macos", target_os = "windows"))]
                    crate::host_native::expire();
                    match listener.accept() {
                        Ok((stream, _)) if jobs.len() < 8 && stream.set_nonblocking(true).is_ok() => {
                            let (stop, replay, auth, probe, host) = (quitting.clone(), replay.clone(), auth.clone(), probe.clone(), host.clone());
                            let accepted = Instant::now();
                            if let Ok(job) = thread::Builder::new().name("pios-host-request".into()).spawn(move || {
                                let io = RequestIo { deadline: accepted + IO_BUDGET, stop: &stop };
                                serve(stream, io, &auth, &host, port, &replay, &*probe);
                            }) { jobs.push(job); }
                        }
                        Ok(_) => (),
                        Err(err) if err.kind() == io::ErrorKind::WouldBlock => thread::park_timeout(POLL),
                        Err(err) if err.kind() == io::ErrorKind::Interrupted => (),
                        Err(_) => break,
                    }
                }
                #[cfg(any(target_os = "macos", target_os = "windows"))]
                crate::host_native::reset_bridge();
                for job in jobs { let _ = job.join(); }
            }).map_err(|_| "unavailable")?;
            return Ok(Self { port, stop, worker: Some(worker) });
        }
        Err("unavailable")
    }

    pub(crate) fn port(&self) -> u16 { self.port }

    fn stop(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(worker) = self.worker.take() {
            worker.thread().unpark();
            // Socket waits interrupt; a synchronous native probe must unwind before join.
            let _ = worker.join();
        }
    }
}

impl Drop for WitnessBridge {
    fn drop(&mut self) { self.stop(); }
}

struct RequestIo<'a> { deadline: Instant, stop: &'a AtomicBool }
impl RequestIo<'_> {
    fn check(&self) -> WireResult<()> {
        if self.stop.load(Ordering::Acquire) || Instant::now() >= self.deadline { return Err(BAD); }
        Ok(())
    }

    fn poll<T>(&self, mut op: impl FnMut() -> io::Result<T>) -> WireResult<T> {
        loop {
            self.check()?;
            match op() {
                Ok(value) => return Ok(value),
                Err(err) if err.kind() == io::ErrorKind::WouldBlock => {
                    thread::park_timeout(POLL.min(self.deadline.saturating_duration_since(Instant::now())));
                }
                Err(err) if err.kind() == io::ErrorKind::Interrupted => (),
                Err(_) => return Err(BAD),
            }
        }
    }
}

#[derive(Default)]
struct Replay { seen: HashMap<[u8; 32], u64>, last: u64, failed: bool }
impl Replay {
    fn observe(&mut self, now: u64) -> WireResult<()> {
        self.failed |= now < self.last;
        if self.failed { return Err(DENIED); }
        self.last = now;
        Ok(())
    }

    fn admit(&mut self, nonce: [u8; 32], stamp: u64, now: u64) -> WireResult<()> {
        self.observe(now)?;
        if now.abs_diff(stamp) > WINDOW_MS { return Err(DENIED); }
        self.seen.retain(|_, until| *until >= now);
        if self.seen.len() == NONCE_LIMIT || self.seen.contains_key(&nonce) { return Err(DENIED); }
        self.seen.insert(nonce, stamp + WINDOW_MS);
        Ok(())
    }
}

fn now_ms() -> WireResult<u64> {
    SystemTime::now().duration_since(UNIX_EPOCH).ok()
        .and_then(|time| time.as_millis().try_into().ok()).ok_or(DENIED)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RequestBody { #[serde(default = "default_threshold")] human_yield_threshold_ms: u64 }
fn default_threshold() -> u64 { MIN_THRESHOLD }

fn threshold(body: &[u8]) -> WireResult<u64> {
    if body.iter().find(|c| !c.is_ascii_whitespace()) != Some(&b'{') { return Err(BAD); }
    let request: RequestBody = serde_json::from_slice(body).map_err(|_| BAD)?;
    let value = request.human_yield_threshold_ms;
    if !(MIN_THRESHOLD..=WINDOW_MS).contains(&value) { return Err(BAD); }
    Ok(value)
}

fn parse_headers(head: &[u8]) -> WireResult<(&'static str, HashMap<String, &str>)> {
    let mut lines = std::str::from_utf8(head).map_err(|_| BAD)?.split("\r\n");
    let path = match lines.next() {
        Some("POST /v1/host-witness HTTP/1.1") => PATH,
        Some("POST /v1/host-native HTTP/1.1") => NATIVE_PATH,
        _ => return Err(MISSING),
    };
    let mut fields = HashMap::new();
    for line in lines {
        let (name, value) = line.split_once(':').ok_or(BAD)?;
        if name.is_empty() || !name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
            || !value.bytes().all(|c| c == b'\t' || (b' '..=b'~').contains(&c)) { return Err(BAD); }
        let key = name.to_ascii_lowercase();
        if matches!(key.as_str(), "origin" | "transfer-encoding" | "content-encoding" | "expect")
            || fields.insert(key, value.trim_matches([' ', '\t'])).is_some() { return Err(BAD); }
    }
    Ok((path, fields))
}

fn decimal(value: Option<&&str>) -> WireResult<u64> {
    let text = value.ok_or(BAD)?;
    if text.is_empty() || !text.bytes().all(|c| c.is_ascii_digit())
        || (text.len() > 1 && text.starts_with('0')) { return Err(BAD); }
    text.parse().map_err(|_| BAD)
}

fn frame(auth: &WitnessAuth, port: u16, path: &str, nonce: &str, stamp: &str, response: bool, body: &[u8]) -> String {
    let (side, status) = if response { ("response", "200\n") } else { ("request", "") };
    let prefix = auth.frame_prefix(side, port);
    let hash = hex::encode(digest::digest(&digest::SHA256, body).as_ref());
    format!("{prefix}\n{path}\n{nonce}\n{stamp}\n{status}{hash}")
}

fn serve(mut stream: TcpStream, mut io: RequestIo<'_>, auth: &WitnessAuth, host: &str, port: u16,
    replay: &Mutex<Replay>, probe: &impl Fn(u64) -> HostWitnessSnapshot,
) {
    let answer = (|| {
        let mut message = [0; HEAD_LIMIT];
        let mut length = 0_usize;
        let end = loop {
            let start = length.saturating_sub(3);
            let n = io.poll(|| stream.read(&mut message[length..HEAD_LIMIT]))?;
            if n == 0 { return Err(BAD); }
            length += n;
            if let Some(i) = message[start..length].windows(4).position(|part| part == b"\r\n\r\n") {
                break start + i + 4;
            }
        };
        let (path, headers) = parse_headers(&message[..end - 4])?;
        let native = path == NATIVE_PATH;
        if native { io.deadline += NATIVE_BUDGET - IO_BUDGET; }
        if headers.get("host") != Some(&host) || headers.get("content-type") != Some(&"application/json") {
            return Err(BAD);
        }
        let size = decimal(headers.get("content-length"))?;
        let limit = if native { NATIVE_BODY } else { BODY_LIMIT };
        if size == 0 || size > limit as u64 { return Err(BAD); }
        let size = size as usize;
        let mut read = length - end;
        if read > size { return Err(BAD); }
        let mut body = message[end..length].to_vec();
        body.resize(size, 0);
        while read < size {
            let n = io.poll(|| stream.read(&mut body[read..size]))?;
            if n == 0 { return Err(BAD); }
            read += n;
        }
        let nonce = headers.get("x-pios-challenge").ok_or(DENIED)?;
        let nonce_bytes = bytes(nonce).map_err(|_| DENIED)?;
        let stamp = decimal(headers.get("x-pios-time"))?;
        if stamp > 9_007_199_254_740_991 { return Err(BAD); }
        let stamp_text = headers["x-pios-time"];
        let mac = headers.get("authorization").and_then(|v| v.strip_prefix("Pios-HMAC ")).ok_or(DENIED)?;
        let request = frame(auth, port, path, nonce, stamp_text, false, &body);
        if !auth.accept(&request, &bytes(mac).map_err(|_| DENIED)?) { return Err(DENIED); }
        let witness_threshold = if native { None } else { Some(threshold(&body)?) };
        replay.lock().map_err(|_| DENIED)?.admit(nonce_bytes, stamp, now_ms()?)?;
        io.check()?;
        // Skip abandoned sockets, and reject extra bytes already pending on the single-request connection.
        match stream.peek(&mut [0; 1]) {
            Err(err) if err.kind() == io::ErrorKind::WouldBlock => (),
            _ => return Err(BAD),
        }
        let output = match witness_threshold {
            Some(threshold) => serde_json::to_vec(&probe(threshold)),
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            None => serde_json::to_vec(&crate::host_native::dispatch(&body, io.deadline)),
            #[cfg(not(any(target_os = "macos", target_os = "windows")))]
            None => serde_json::to_vec(&serde_json::json!({"ok":false,"code":"unsupported_platform"})),
        }.map_err(|_| DENIED)?;
        io.check()?;
        let mut replay = replay.lock().map_err(|_| DENIED)?;
        let now = now_ms()?;
        replay.observe(now)?;
        if now.abs_diff(stamp) > WINDOW_MS { return Err(DENIED); }
        if output.len() > if native { NATIVE_RESPONSE } else { RESPONSE_LIMIT } { return Err(DENIED); }
        let proof = auth.sign(&frame(auth, port, path, nonce, stamp_text, true, &output));
        Ok((proof, output))
    })();
    match answer {
        Ok((proof, output)) => {
            let head = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\nX-Pios-Proof: {proof}\r\n\r\n", output.len());
            let mut sent = 0;
            let output = [head.as_bytes(), &output].concat();
            while sent < output.len() {
                match io.poll(|| stream.write(&output[sent..])) {
                    Ok(n) if n > 0 => sent += n,
                    _ => break,
                }
            }
        }
        Err(status) if !io.stop.load(Ordering::Acquire) => {
            // Best effort even at the deadline; no retry, no body or proof.
            let _ = stream.write(format!("HTTP/1.1 {status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").as_bytes());
        }
        Err(_) => (),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::hmac;
    use serde_json::Value;
    use std::sync::atomic::AtomicU64;

    const STAMP: u64 = 1_800_000_000_000;
    const BODY: &str = r#"{"humanYieldThresholdMs":350}"#;
    const OUT: &str = r#"{"platform":"darwin","supported":true,"locked":false,"secureInput":false,"sensitive":false,"frontmostPid":42,"frontmostWindowId":10,"frontmostApp":"Fixture","frontmostTitle":"Fixture Window","focusGeneration":"fixture-focus","humanInputActive":false,"humanIdleMs":600,"blockedReasons":[],"sampledAtMs":1800000000000}"#;

    fn sample(_: u64) -> HostWitnessSnapshot {
        let mut s = HostWitnessSnapshot::fail_closed("darwin", true);
        s.set_foreground(42, 10, "Fixture".into(), "Fixture Window".into());
        s.focus_generation = "fixture-focus".into();
        s.human_idle_ms = Some(600);
        s.locked = false;
        s.secure_input = false;
        s.sensitive = false;
        s.human_input_active = false;
        s.sampled_at_ms = STAMP;
        s
    }

    fn bridge(probe: impl Fn(u64) -> HostWitnessSnapshot + Send + Sync + 'static) -> WitnessBridge {
        WitnessBridge::with_probe(WitnessAuth::fixture(), Instant::now() + IO_BUDGET, probe).unwrap()
    }

    fn signed(text: &str, key: u8) -> String {
        let key = hmac::Key::new(hmac::HMAC_SHA256, &[key; 32]);
        hex::encode(hmac::sign(&key, text.as_bytes()).as_ref())
    }

    fn request(port: u16, body: &str, nonce: u8, stamp: u64, key: u8) -> String {
        request_for(PATH, port, body, nonce, stamp, key)
    }

    fn request_for(path: &str, port: u16, body: &str, nonce: u8, stamp: u64, key: u8) -> String {
        let nonce = hex::encode([nonce; 32]);
        let text = frame(&WitnessAuth::fixture(), port, path, &nonce, &stamp.to_string(), false, body.as_bytes());
        format!("POST {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nAuthorization: Pios-HMAC {}\r\nX-Pios-Challenge: {nonce}\r\nX-Pios-Time: {stamp}\r\n\r\n{body}", body.len(), signed(&text, key))
    }

    fn connect(port: u16) -> TcpStream {
        let stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        stream.set_write_timeout(Some(Duration::from_secs(2))).unwrap();
        stream
    }

    fn exchange(port: u16, wire: &str) -> String {
        let mut stream = connect(port);
        // An oversized request may be rejected with unconsumed bytes in the socket.
        let _ = stream.write_all(wire.as_bytes());
        let mut reply = String::new();
        if let Err(error) = stream.read_to_string(&mut reply) {
            assert_eq!(error.kind(), io::ErrorKind::ConnectionReset);
        }
        reply
    }

    fn rejected(port: u16, wire: &str, status: &str) {
        let reply = exchange(port, wire);
        assert!(reply.starts_with(&format!("HTTP/1.1 {status}\r\n")), "{reply:?}");
        assert!(!reply.contains("X-Pios-Proof:"));
        assert!(reply.ends_with("\r\n\r\n"));
    }

    #[test]
    fn fixed_node_vectors() {
        let auth = WitnessAuth::fixture();
        let nonce = "a5".repeat(32);
        let stamp = STAMP.to_string();
        let req = frame(&auth, 41234, PATH, &nonce, &stamp, false, BODY.as_bytes());
        let res = frame(&auth, 41234, PATH, &nonce, &stamp, true, OUT.as_bytes());
        let mac = bytes("af0ef42f19b99092177f70d56c8c54337e3302abf125181a244d04ce4c92873f").unwrap();
        assert!(auth.accept(&req, &mac));
        assert_eq!(auth.sign(&res), "4f1b09332d4e3a963a707534f7c8457e9a09d7652f332edfcb281916992bedbb");
    }

    #[test]
    fn round_trip_then_replay_and_auth_failures_never_probe() {
        let threshold = Arc::new(AtomicU64::new(0));
        let actual = Arc::clone(&threshold);
        let bridge = bridge(move |ms| { actual.fetch_add(ms, Ordering::Relaxed); sample(ms) });
        let port = bridge.port();
        let stamp = now_ms().unwrap();
        let wire = request(port, "{}", 1, stamp, 0x11);
        let reply = exchange(port, &wire);
        let (head, body) = reply.split_once("\r\n\r\n").unwrap();
        assert!(head.starts_with("HTTP/1.1 200 OK\r\n"));
        assert_eq!(body, OUT);
        assert_eq!(serde_json::from_str::<Value>(body).unwrap()["frontmostPid"], 42);
        let text = frame(&WitnessAuth::fixture(), port, PATH, &"01".repeat(32), &stamp.to_string(), true, body.as_bytes());
        assert!(head.lines().any(|line| line == format!("X-Pios-Proof: {}", signed(&text, 0x22))));
        rejected(port, &wire, DENIED);
        rejected(port, &request(port, BODY, 1, stamp + 1, 0x11), DENIED);
        rejected(port, &request(port, BODY, 2, stamp, 0x22), DENIED);
        rejected(port, &request(port, BODY, 3, stamp, 0x11).replace("350}", "351}"), DENIED);
        rejected(port, &request(port, BODY, 4, stamp - WINDOW_MS - 1, 0x11), DENIED);
        rejected(port, &request(port, BODY, 5, stamp + WINDOW_MS + 10_000, 0x11), DENIED);
        assert_eq!(threshold.load(Ordering::Relaxed), MIN_THRESHOLD);
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    #[test]
    fn native_displays_use_signed_path_and_shared_nonce_store() {
        let bridge = bridge(sample);
        let port = bridge.port();
        let stamp = now_ms().unwrap();
        let wire = request_for(NATIVE_PATH, port, r#"{"op":"displays"}"#, 6, stamp, 0x11);
        rejected(port, &wire.replace(NATIVE_PATH, PATH), DENIED);
        let reply = exchange(port, &wire);
        let (head, body) = reply.split_once("\r\n\r\n").unwrap();
        assert!(head.starts_with("HTTP/1.1 200 OK\r\n"));
        let data: Value = serde_json::from_str(body).unwrap();
        assert_eq!(data["ok"], true);
        assert!(!data["displays"].as_array().unwrap().is_empty());
        let text = frame(&WitnessAuth::fixture(), port, NATIVE_PATH, &"06".repeat(32), &stamp.to_string(), true, body.as_bytes());
        assert!(head.lines().any(|line| line == format!("X-Pios-Proof: {}", signed(&text, 0x22))));
        rejected(port, &wire, DENIED);
        rejected(port, &request(port, BODY, 6, stamp, 0x11), DENIED);
        let too_large = wire.replace("Content-Length: 17", "Content-Length: 262145");
        rejected(port, &too_large, BAD);
    }

    #[test]
    fn malformed_and_oversized_requests_never_probe() {
        let bridge = bridge(|_| panic!("invalid request reached native probe"));
        let port = bridge.port();
        let wire = |body| request(port, body, 7, now_ms().unwrap(), 0x11);
        for bad in ["[]", r#"{"humanYieldThresholdMs":349}"#, r#"{"humanYieldThresholdMs":30001}"#,
            r#"{"humanYieldThresholdMs":350.0}"#, r#"{"humanYieldThresholdMs":null}"#,
            r#"{"humanYieldThresholdMs":"350"}"#, r#"{"x":350}"#,
            r#"{"humanYieldThresholdMs":350,"humanYieldThresholdMs":351}"#] {
            rejected(port, &wire(bad), BAD);
        }
        let too_long = wire(BODY).replace(&format!("Content-Length: {}", BODY.len()), "Content-Length: 1025");
        rejected(port, &format!("{}\r\n\r\n", too_long.split_once("\r\n\r\n").unwrap().0), BAD);
        rejected(port, &wire(BODY).replace(PATH, "/other"), MISSING);
        rejected(port, &wire(BODY).replace("POST", "GET"), MISSING);
        rejected(port, &wire(BODY).replace("Content-Type:", "Content-Length: 1\r\nContent-Type:"), BAD);
        rejected(port, &wire(BODY).replace("Content-Type:", "Origin: null\r\nContent-Type:"), BAD);
        rejected(port, &format!("POST {PATH} HTTP/1.1\r\nX-Fill: {}", "a".repeat(HEAD_LIMIT - 40)), BAD);
    }

    #[test]
    fn replay_limit_never_evicts_a_live_nonce_and_clock_rollback_latches() {
        let mut cache = Replay::default();
        let now = STAMP;
        for i in 0..=255 { assert!(cache.admit([i; 32], now, now).is_ok()); }
        assert!(cache.admit([0; 32], now, now + WINDOW_MS).is_err());
        assert!(cache.admit([1, 0].repeat(16).try_into().unwrap(), now, now + WINDOW_MS).is_err());
        assert!(cache.admit([0; 32], now + WINDOW_MS + 1, now + WINDOW_MS + 1).is_ok());
        assert!(cache.observe(now).is_err());
        assert!(cache.observe(now + 2 * WINDOW_MS).is_err());
    }

    #[test]
    fn dropping_bridge_closes_active_stream_and_releases_port() {
        let bridge = bridge(|_| panic!("partial request reached native probe"));
        let port = bridge.port();
        let partial = "POST /v1/";
        rejected(port, partial, BAD); // A silent writer hits the absolute I/O deadline.
        let mut stream = connect(port);
        stream.write_all(partial.as_bytes()).unwrap();
        let before = Instant::now();
        drop(bridge);
        assert!(before.elapsed() < IO_BUDGET);
        assert!(TcpStream::connect((Ipv4Addr::LOCALHOST, port)).is_err());
    }
}
