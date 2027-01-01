use super::{digest::digest, ensure, hex64, now, private, process, read, swap::swap_bundles, uds, write, Transaction};
use serde_json::{json, Value};
use std::{io, path::Path};
fn pid(m: &Value) -> io::Result<i32> {
    m["pid"].as_i64().and_then(|p|p.try_into().ok()).filter(|p: &i32|*p>1).ok_or(io::Error::other("invalid_pid"))
}

fn started(m: &Value) -> io::Result<u64> {
    m["startedAt"].as_u64().filter(|t|*t <= now()).ok_or(io::Error::other("invalid_start"))
}

fn verify(path: &Path, expected: &str) -> io::Result<()> {
    ensure(digest(path)? == expected, "bundle_mismatch")
}

impl Transaction<'_> {
    fn exit_old(&self) -> io::Result<()> {
        let s = &self.s;
        if let Some(p) = s.old_app_pid {
            process::stop(p, &s.shell(), s.created_at, s.old_app_start_time_ms, 4)?;
        }
        if let Some(p) = s.old_sidecar_pid {
            process::stop(p, &s.node(), s.created_at, s.old_sidecar_start_time_ms, 4)?;
        }
        process::wait_writer(self.root)
    }
    pub(super) fn forward(&mut self) -> io::Result<()> {
        let s = &self.s;
        verify(&s.target_app, &s.old_bundle_digest)?;
        self.journal("Sealed", None)?;
        let result = self.try_commit();
        if let Err(err) = result {
            // A rename may succeed even if the subsequent directory fsync fails. Never
            // infer the outcome from the IO error: re-read the single durable decision.
            if !self.file("decision").try_exists()? {
                self.rollback("trial_failed", false)?;
            }
            return Err(err)
        }
        Ok(())
    }
    fn try_commit(&mut self) -> io::Result<()> {
        let s = &self.s;
        if let Some(stage) = &s.stage_app {
            verify(stage, s.new_digest())?;
        }
        self.exit_old()?;
        self.journal("Exited", None)?;
        if let Some(stage) = &s.stage_app {
            swap_bundles(&s.target_app, stage)?;
            verify(&s.target_app, s.new_digest())?;
            verify(stage, &s.old_bundle_digest)?;
            self.journal("Swapped", None)?;
        }
        let challenge = private::random()?;
        let created = now();
        let deadline = created+45_000;
        write(&self.dir.join("trial-lease.json"), &json!( {
            "version": 1, "txId": s.tx_id, "challenge": challenge, "swapBundle": s.swap_bundle,
            "expectedBuild": s.new_build, "oldBuild": s.old_build, "expectedFingerprint": s.new_fingerprint,
            "oldFingerprint": s.old_fingerprint, "previousBootId": s.previous_boot_id, "expectedInstanceId": s.expected_instance_id,
            "expectedCheckpointCount": s.expected_checkpoint_count, "sealedManifestHash": s.sealed_manifest_hash,
            "expectedSchemaVersion": s.schema_version, "deadline": deadline, "createdAt": created
        }))?;
        let exited = self.launcher.launch(&s.target_app, Some(&s.tx_id))?;
        self.journal("Probing", None)?;
        let meta = uds::wait(self.root, s, deadline, exited.as_ref())?;
        for verb in ["probe", "prepare"] {
            ensure(now()<deadline, "trial_timeout")?;
            uds::call(self.root, s, &meta, &challenge, verb)?;
        }
        self.journal("Prepared", None)?;
        ensure(now()<deadline && uds::meta(self.root)? == meta, "trial_changed")?;
        self.decide(true, &meta["bootId"], "prepared")?;
        self.journal("Committed", None)?;
        uds::call(self.root, s, &meta, &challenge, "commit")?;
        self.cleanup()?;
        self.journal("Resumed", None)?; self.reclaim_rollback_slot(true)
    }
    fn shell_record(&self) -> io::Result<Option<Value>> {
        let path = self.file("candidate-shell");
        if !path.try_exists()? {
            return Ok(None)
        }
        let m = read(&path)?;
        let s = &self.s;
        ensure(m["version"] == 1
            && m["txId"] == s.tx_id
            && m["bundlePath"] == json!(s.target_app)
            && m["buildId"] == s.new_build
            && m["buildFingerprint"] == s.new_fingerprint, "foreign_shell")?;
        Ok(Some(m))
    }
    fn trial_meta(&self) -> io::Result<Option<Value>> {
        if !self.root.join("ctl/ctl.json").try_exists()? {
            return Ok(None)
        }
        let m = uds::meta(self.root)?;
        if m["txId"] != self.s.tx_id {
            return Ok(None)
        }
        ensure(uds::matched(&m, &self.s) && m["execPath"] == json!(self.s.node()), "foreign_sidecar")?;
        Ok(Some(m))
    }
    fn rollback(&mut self, reason: &str, decided: bool) -> io::Result<()> {
        let s = &self.s;
        if !decided {
            self.decide(false, &Value::Null, reason)?;
        }
        self.journal("RollbackIntent", Some(reason))?;
        let meta = self.trial_meta()?;
        if let (Some(m), Ok(lease)) = (&meta, read(&self.dir.join("trial-lease.json"))) {
            if let Some(key) = lease["challenge"].as_str().filter(|_|lease["txId"] == s.tx_id) {
                let _ = uds::call(self.root, s, m, key, "abort");
            }
        }
        if let Some(shell) = self.shell_record()? {
            process::stop(pid(&shell)?, &s.shell(), started(&shell)?, shell["pidStartTimeMs"].as_u64(), 1)?;
        }
        let current = match meta {
            Some(m) => Some(m), None => self.trial_meta()?
        };
        if let Some(m) = current {
            process::stop(pid(&m)?, &s.node(), started(&m)?, None, 2)?;
        }
        self.exit_old()?;
        if digest(&s.target_app)? != s.old_bundle_digest {
            let slot = s.rollback_slot.as_ref().ok_or(io::Error::other("no_rollback"))?;
            verify(slot, &s.old_bundle_digest)?;
            swap_bundles(&s.target_app, slot)?;
        }
        verify(&s.target_app, &s.old_bundle_digest)?;
        self.cleanup()?;
        let handback = self.file("handback");
        if !handback.try_exists()? {
            write(&handback, &json!( {
                "version": 1, "txId": s.tx_id, "outcome": "rolled_back",
                "authorizedBuild": s.old_build, "authorizedFingerprint": s.old_fingerprint, "failedBuild": s.new_build,
                "failedFingerprint": s.new_fingerprint, "quarantinedFingerprint": s.swap_bundle.then_some(&s.new_fingerprint),
                "reason": reason, "createdAt": now()
            }))?;
        }
        self.journal("RolledBack", Some(reason))?;
        let reclaimed = self.reclaim_rollback_slot(false); self.launcher.launch(&s.target_app, None)?; reclaimed
    }
    pub(super) fn recover(&mut self, j: &Value) -> io::Result<()> {
        let path = self.file("decision");
        let s = &self.s;
        if !path.try_exists()? {
            ensure(!s.swap_bundle || s.slot_present(s.stage_app.as_deref().ok_or(io::Error::other("stage"))?)?, "missing_slot")?; ensure(!matches!(j["phase"].as_str(), Some("Committed"|"Resumed"|"RolledBack")), "missing_commit")?;
            return self.rollback("interrupted", false)
        }
        let d = read(&path)?;
        ensure(d["txId"] == s.tx_id && d["version"] == 1 && d["decidedBy"] == "watchdog", "invalid_decision")?;
        if d["outcome"] == "rollback" {
            ensure(d["buildId"] == s.new_build && d["buildFingerprint"] == s.new_fingerprint && !matches!(j["phase"].as_str(), Some("Committed"|"Resumed")), "invalid_rollback")?;
            if let Some(stage) = &s.stage_app { if !s.slot_present(stage)? { verify(&s.target_app, &s.old_bundle_digest)?; } }
            if j["phase"] == "RolledBack" {
                verify(&s.target_app, &s.old_bundle_digest)?;
                let reclaimed = self.reclaim_rollback_slot(false);
                if process::writer_free(self.root)? {
                    self.launcher.launch(&s.target_app, None)?;
                }
                return reclaimed
            }
            return self.rollback("interrupted", true)
        }
        ensure(d["outcome"] == "committed"
            && d["buildId"] == s.new_build
            && d["buildFingerprint"] == s.new_fingerprint
            && d["bootId"].as_str().is_some_and(hex64), "invalid_commit")?;
        verify(&s.target_app, s.new_digest())?;
        ensure(j["phase"] != "RolledBack", "phase_mismatch")?;
        if j["phase"] == "Resumed" { return self.reclaim_rollback_slot(true); }
        let shell = self.shell_record()?;
        let mut live = false;
        if let Some(m) = self.trial_meta()? {
            if m["bootId"] == d["bootId"] && process::live(pid(&m)?, &s.node(), started(&m)?)? {
                let lease = read(&self.dir.join("trial-lease.json"))?;
                ensure(lease["txId"] == s.tx_id, "foreign_lease")?;
                uds::call(self.root, s, &m, lease["challenge"].as_str().ok_or(io::Error::other("challenge"))?, "commit")?;
                live = true;
            }
        }
        if let Some(m) = shell {
            live |= process::live(pid(&m)?, &s.shell(), started(&m)?)?;
        }
        self.cleanup()?;
        let launch = !live && process::writer_free(self.root)?;
        // A normal shell reads the journal before opening a window. Publish the
        // terminal phase durably before spawning it, as on the rollback path.
        self.journal("Resumed", None)?;
        let reclaimed = self.reclaim_rollback_slot(true);
        if launch {
            self.launcher.launch(&s.target_app, None)?;
        }
        reclaimed
    }
}

impl Transaction<'_> {
    fn reclaim_rollback_slot(&self, committed: bool) -> io::Result<()> {
        let s = &self.s;
        if !s.swap_bundle { return Ok(()); }
        let slot = s.stage_app.as_deref().ok_or(io::Error::other("stage"))?;
        if !s.slot_present(slot)? { return Ok(()); }
        let d = read(&self.file("decision"))?;
        ensure(d["version"] == 1 && d["txId"] == s.tx_id && d["decidedBy"] == "watchdog"
            && d["buildId"] == s.new_build && d["buildFingerprint"] == s.new_fingerprint
            && d["outcome"] == if committed { "committed" } else { "rollback" }, "decision_mismatch")?;
        if !committed {
            let h = read(&self.file("handback"))?;
            ensure(h["version"] == 1 && h["txId"] == s.tx_id && h["outcome"] == "rolled_back"
                && h["authorizedBuild"] == s.old_build && h["authorizedFingerprint"] == s.old_fingerprint,
                "invalid_handback")?;
        }
        // A sibling alone isn't proof of ownership. Only remove the sealed opposite bundle.
        verify(&s.target_app, if committed { s.new_digest() } else { &s.old_bundle_digest })?;
        verify(slot, if committed { &s.old_bundle_digest } else { s.new_digest() })?;
        if s.slot_present(slot)? {
            std::fs::remove_dir_all(slot)?;
            let _ = std::fs::File::open(super::parent(slot)?).and_then(|f| f.sync_all());
        }
        Ok(())
    }
}
