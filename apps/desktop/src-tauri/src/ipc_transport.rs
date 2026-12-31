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

pub fn check_busy(res: Response) -> Result<Response> {
    if res.status().as_u16() != 503 { return Ok(res); }
    let mut body = Vec::new();
    res.take(4097).read_to_end(&mut body).map_err(read_error)?;
    if body.len() <= 4096 && serde_json::from_slice::<serde_json::Value>(&body).is_ok_and(|v| v["code"] == IPC_BUSY) {
        Err(IPC_BUSY)
    } else { Err("identity_mismatch") }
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
