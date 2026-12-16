use crate::protocol::{self, Bootstrap, Identity};
use std::{
    env,
    io::{BufRead, BufReader, Read, Write},
    path::Path,
    process::{Child, Command, Stdio},
    sync::{mpsc, Arc},
    thread,
    time::Duration,
};

const FAILED: &str = "unavailable";
pub struct Sidecar {
    child: Child,
    boot: Option<Arc<Bootstrap>>,
}

impl Sidecar {
    pub fn launch(dir: &Path) -> Result<Self, &'static str> {
        let node = dir.join(if cfg!(windows) { "node.exe" } else { "node" });
        let mut cmd = Command::new(node);
        cmd.arg(dir.join("apps/desktop/sidecar.ts"))
            .current_dir(dir).env_clear()
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        for key in ["HOME", "USERPROFILE", "LOCALAPPDATA", "XDG_DATA_HOME", "SystemRoot"] {
            if let Some(v) = env::var_os(key) { cmd.env(key, v); }
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }
        let mut owned = Self { child: cmd.spawn().map_err(|_| FAILED)?, boot: None };
        let stdout = owned.child.stdout.take().ok_or(FAILED)?;
        let (tx, rx) = mpsc::sync_channel(1);
        thread::spawn(move || {
            let mut buffer = Vec::new();
            let mut reader = BufReader::new(stdout.take(4097));
            if reader.read_until(b'\n', &mut buffer).is_ok() && buffer.len() <= 4096
                && buffer.last() == Some(&b'\n')
            {
                if let Ok(frame) = serde_json::from_slice::<protocol::ParentFrame>(&buffer) {
                    let _ = tx.send(frame);
                }
            }
        });
        let p = protocol::product();
        let (hello, nonce) = p.hello()?;
        owned.child.stdin.as_mut().ok_or(FAILED)?.write_all(hello.as_bytes()).map_err(|_| FAILED)?;
        let boot = rx.recv_timeout(Duration::from_secs(7)).map_err(|_| FAILED)?;
        owned.boot = Some(Arc::new(boot.verify(&p, &nonce)?));
        Ok(owned)
    }

    pub fn connection(&mut self) -> Result<Arc<Bootstrap>, &'static str> {
        if self.child.try_wait().map_err(|_| FAILED)?.is_some() { return Err(FAILED); }
        self.boot.as_ref().map(Arc::clone).ok_or(FAILED)
    }

    pub fn verify(&mut self) -> Result<Identity, &'static str> {
        self.connection()?.verify()
    }
}

impl Drop for Sidecar {
    fn drop(&mut self) {
        // EOF releases the ledger normally. Never find or signal a process by name/PID file.
        drop(self.child.stdin.take());
        for _ in 0..40 {
            if let Ok(Some(_)) = self.child.try_wait() { return; }
            thread::sleep(Duration::from_millis(25));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
