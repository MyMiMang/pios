use crate::{ipc_policy::{Admission, Lane, IPC_BUSY, IPC_TIMEOUT}, protocol::{Bootstrap, Identity}};
use reqwest::{blocking::{Client, Response}, redirect::Policy};
use std::{io::Read, sync::{Arc, Mutex, Condvar}, time::Duration};

const OFFLINE: &str = "unavailable";
type Result<T> = std::result::Result<T, &'static str>;

#[derive(Default)]
struct Flight {
    result: Mutex<Option<Result<Identity>>>,
    ready: Condvar,
}

// The bootstrap and client are created and retired together, never rebound.
pub struct IpcTransport {
    pub(crate) boot: Bootstrap,
    pub(crate) client: Client,
    pub(crate) admission: Admission,
    current: Mutex<Option<Arc<Flight>>>,
}

impl IpcTransport {
    pub fn new(boot: Bootstrap) -> Result<Self> {
        let client = Client::builder()
            .no_proxy().redirect(Policy::none()).retry(reqwest::retry::never())
            .connect_timeout(Duration::from_secs(3))
            .pool_idle_timeout(Some(Duration::from_secs(12)))
            .pool_max_idle_per_host(16)
            .build().map_err(|_| OFFLINE)?;
        Ok(Self { boot, client, admission: Admission::default(), current: Mutex::default() })
    }

    pub fn verify(&self, timeout: Duration) -> Result<Identity> {
        let mut current = self.current.lock().map_err(|_| OFFLINE)?;
        if let Some(flight) = current.as_ref() {
            // Also bound direct verify callers not holding a business permit.
            if Arc::strong_count(flight) >= 34 { return Err(IPC_BUSY); }
            let flight = Arc::clone(flight);
            drop(current);
            let result = flight.result.lock().map_err(|_| OFFLINE)?;
            let (result, _) = flight.ready.wait_timeout_while(result, timeout, |r| r.is_none())
                .map_err(|_| OFFLINE)?;
            return result.clone().unwrap_or(Err(IPC_TIMEOUT));
        }
        let flight = Arc::new(Flight::default());
        *current = Some(flight.clone());
        drop(current);
        let result = self.admission.enter(Lane::Verify)
            .and_then(|_permit| self.boot.verify_with_timeout(&self.client, timeout));
        // Detach before publishing: later calls must issue a fresh challenge.
        self.current.lock().map_err(|_| OFFLINE)?.take();
        *flight.result.lock().map_err(|_| OFFLINE)? = Some(result.clone());
        flight.ready.notify_all();
        result
    }
}

pub fn classify(err: reqwest::Error) -> &'static str {
    if err.is_timeout() { IPC_TIMEOUT } else { OFFLINE }
}

pub fn read_error(err: std::io::Error) -> &'static str {
    if err.kind() == std::io::ErrorKind::TimedOut || err.get_ref()
        .and_then(|e| e.downcast_ref::<reqwest::Error>()).is_some_and(reqwest::Error::is_timeout) {
        IPC_TIMEOUT
    } else { OFFLINE }
}

const MISMATCH: &str = "identity_mismatch";

// The handshake never accepts unsigned business errors.
pub fn check_busy(res: Response) -> Result<Response> {
    match res.status().as_u16() {
        200 => Ok(res),
        503 => Err(status_error(503, res)),
        _ => Err(MISMATCH),
    }
}

pub fn check_business_status(res: Response) -> Result<Response> {
    match res.status().as_u16() {
        200 => Ok(res), // Caller still verifies headers and the signed payload.
        status @ (400 | 408 | 413 | 503) => Err(status_error(status, res)),
        // Includes 401/403/409: auth, origin and replay failures must invalidate
        // the voice connection rather than trust an unsigned business error.
        _ => Err(MISMATCH),
    }
}

fn status_error(status: u16, reader: impl Read) -> &'static str {
    #[derive(serde::Deserialize)]
    struct ErrorBody { code: String }

    let mut body = Vec::new();
    if reader.take(4097).read_to_end(&mut body).is_err() || body.len() > 4096 {
        return MISMATCH;
    }
    // Struct deserialization alone also accepts positional JSON arrays.
    if body.iter().find(|b| !b.is_ascii_whitespace()) != Some(&b'{') { return MISMATCH; }
    let Ok(error) = serde_json::from_slice::<ErrorBody>(&body) else { return MISMATCH; };
    match (status, error.code.as_str()) {
        (400 | 413, "bad_request") | (413, "too_large") => "bad_request",
        (408, IPC_TIMEOUT) => IPC_TIMEOUT,
        (503, IPC_BUSY) => IPC_BUSY,
        _ => MISMATCH,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io::{BufRead, BufReader, Write}, net::{TcpListener, TcpStream}, thread, time::Instant};

    fn request(stream: &mut BufReader<TcpStream>) -> String {
        let mut line = String::new();
        let mut size = 0;
        let mut head = String::new();
        loop {
            line.clear();
            assert_ne!(stream.read_line(&mut line).unwrap(), 0);
            if head.is_empty() { head.clone_from(&line); }
            if line == "\r\n" { break; }
            if let Some((key, value)) = line.split_once(':') {
                if key.eq_ignore_ascii_case("content-length") { size = value.trim().parse().unwrap(); }
            }
        }
        stream.read_exact(&mut vec![0;size]).unwrap();
        head
    }

    fn reply(stream: &mut BufReader<TcpStream>, status: u16, body: &str) {
        write!(stream.get_mut(), "HTTP/1.1 {status} Test\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",body.len()).unwrap();
    }

    fn accept(listener: &TcpListener) -> BufReader<TcpStream> {
        listener.set_nonblocking(true).unwrap();
        let start = Instant::now();
        let socket = loop {
            if let Ok((socket, _)) = listener.accept() { break socket; }
            assert!(start.elapsed() < Duration::from_secs(3));
            thread::sleep(Duration::from_millis(2));
        };
        socket.set_nonblocking(false).unwrap();
        socket.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
        BufReader::new(socket)
    }

    fn make(listener: &TcpListener, id: &str) -> IpcTransport {
        let boot = Bootstrap::for_listener(listener.local_addr().unwrap().port(), id);
        IpcTransport::new(boot).unwrap()
    }

    #[test]
    fn unsigned_errors_are_bounded_and_status_specific() {
        for (status, code, expected) in [
            (400, "bad_request", "bad_request"), (413, "bad_request", "bad_request"),
            (413, "too_large", "bad_request"), (408, IPC_TIMEOUT, IPC_TIMEOUT), (503, IPC_BUSY, IPC_BUSY),
        ] {
            let json = format!(r#"{{"ok":false,"code":"{code}"}}"#);
            let boundary = format!("{json:<4096}");
            assert_eq!(status_error(status, boundary.as_bytes()), expected);
            for invalid in [format!("{boundary} "), format!("{json}x"), "{}".into(), format!(r#"["{code}"]"#),
                format!(r#"{{"code":"unknown","code":"{code}"}}"#),
                format!(r#"{{"code":"{}"}}"#, if status == 503 { IPC_TIMEOUT } else { IPC_BUSY }),
            ] {
                assert_eq!(status_error(status, invalid.as_bytes()), MISMATCH);
            }
        }
    }

    #[test]
    fn dispatch_and_handshake_keep_separate_status_policies() {
        for (status, code, expected) in [
            (400, "bad_request", "bad_request"), (408, IPC_TIMEOUT, IPC_TIMEOUT),
            (413, "too_large", "bad_request"), (503, IPC_BUSY, IPC_BUSY),
            (401, "unauthorized", MISMATCH), (403, "origin_denied", MISMATCH),
            (409, "replay", MISMATCH), (500, IPC_BUSY, MISMATCH), (200, IPC_BUSY, MISMATCH),
        ] {
            for handshake in [false, true] {
                let listener = TcpListener::bind("127.0.0.1:0").unwrap();
                let pool = make(&listener, "27");
                thread::scope(|scope| {
                    scope.spawn(|| {
                        let mut stream = accept(&listener);
                        request(&mut stream);
                        reply(&mut stream, status, &format!(r#"{{"code":"{code}"}}"#));
                    });
                    if handshake {
                        let result = pool.verify(Duration::from_secs(3));
                        assert_eq!(result.err(), Some(if status == 503 { IPC_BUSY } else { MISMATCH }));
                    } else {
                        let cmd = serde_json::json!({"kind":"runtime.view"});
                        let err = pool.dispatch_until(&cmd, || true, None).err().unwrap();
                        assert_eq!((err.code, err.unsent), (expected, false));
                    }
                });
            }
        }
    }

    #[test]
    fn one_accept_per_boot_and_busy_never_replays() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let (first, second) = (make(&listener,"23"), make(&listener,"24"));
        thread::scope(|scope| {
            let server = scope.spawn(|| {
                let mut accepts = 0;
                for _ in 0..2 {
                    let mut stream = accept(&listener);
                    accepts += 1;
                    for _ in 0..3 {
                        request(&mut stream);
                        reply(&mut stream,503,r#"{"code":"ipc_busy"}"#);
                    }
                }
                accepts
            });
            let busy = |pool: &IpcTransport| {
                let cmd = serde_json::json!({"kind":"runtime.view"});
                let err = pool.dispatch_until(&cmd, || true, None).err().unwrap();
                assert_eq!((err.code,err.unsent),(IPC_BUSY,false));
            };
            for _ in 0..3 { busy(&first); }
            busy(&second);
            drop(first);
            for _ in 0..2 { busy(&second); }
            assert_eq!(server.join().unwrap(),2);
        });
    }

    #[test]
    fn sensitive_batch_shares_one_handshake_and_rechecks_next_call() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let pool = make(&listener,"25");
        thread::scope(|scope| {
            let sensitive = || pool.command(serde_json::json!({"kind":"decision.respond"}));
            let clients: Vec<_> = (0..4).map(|_| scope.spawn(sensitive)).collect();
            let mut stream = accept(&listener);
            assert!(request(&mut stream).contains("/handshake"));
            let start = Instant::now();
            while pool.current.lock().unwrap().as_ref().map(Arc::strong_count) != Some(5) {
                assert!(start.elapsed() < Duration::from_secs(2));
                thread::yield_now();
            }
            reply(&mut stream,503,r#"{"code":"ipc_busy"}"#);
            for client in clients { assert_eq!(client.join().unwrap(),Err(IPC_BUSY)); }
            let next = scope.spawn(sensitive);
            assert!(request(&mut stream).contains("/handshake"));
            reply(&mut stream,200,"{}");
            assert_eq!(next.join().unwrap(),Err("identity_mismatch"));
        });
    }

    #[test]
    fn timeout_and_refused_connection_have_distinct_delivery_states() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let pool = make(&listener,"26");
        let cmd = serde_json::json!({"kind":"runtime.view"});
        let deadline = Instant::now() + Duration::from_millis(120);
        let err = pool.dispatch_until(&cmd, || true, Some(deadline)).err().unwrap();
        assert_eq!((err.code,err.unsent),(IPC_TIMEOUT,false));
        drop(listener);
        for alive in [true,false] {
            let initial = std::cell::Cell::new(true);
            let err = pool.dispatch_until(&cmd, || initial.replace(alive), None).err().unwrap();
            assert_eq!((err.code,err.unsent),(OFFLINE,!alive));
        }
    }
}
