use reqwest::blocking::Client;
use ring::{hmac, rand::{SecureRandom, SystemRandom}};
use serde::{Deserialize, Serialize};
use std::{io::Read, time::Duration};

type Result<T> = std::result::Result<T, &'static str>;
const MISMATCH: &str = "identity_mismatch";
const UNAVAILABLE: &str = "unavailable";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Product {
    pub(crate) product_id: String,
    pub(crate) product_name: String,
    env_prefix: String,
    protocol_version: u32,
    build_id: String,
    host: String,
    desktop_origin: String,
    windows_origin: String,
    handshake_path: String,
    command_path: String,
}

pub fn product() -> Product {
    serde_json::from_str(include_str!("../../../../packages/contracts/src/product.json"))
        .expect("invalid bundled manifest")
}

impl Product {
    pub fn offline_key(&self) -> String {
        format!("{}OFFLINE", self.env_prefix)
    }

    pub fn hello(&self) -> Result<(String, String)> {
        let mut nonce = [0u8; 32];
        SystemRandom::new().fill(&mut nonce).map_err(|_| UNAVAILABLE)?;
        let challenge = hex::encode(nonce);
        Ok((format!("{}:{}:{}\n", self.product_id, self.protocol_version, challenge), challenge))
    }

    pub fn local_window(&self, origin: &str) -> bool {
        origin == self.desktop_origin || origin == self.windows_origin
    }
}

#[derive(Deserialize, Serialize, PartialEq, Eq, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Identity {
    product_id: String,
    instance_id: String,
    boot_id: String,
    build_id: String,
    protocol_version: u32,
}

impl Identity {
    pub(crate) fn instance_id(&self) -> &str { &self.instance_id }
    pub(crate) fn boot_id(&self) -> &str { &self.boot_id }

    pub(crate) fn replaces(&self, previous: &Self) -> bool {
        self.instance_id == previous.instance_id && self.boot_id != previous.boot_id
    }
}

// Intentionally not serializable, printable or accessible to WebView code.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Bootstrap {
    identity: Identity,
    port: u16,
    session_token: String,
    challenge_secret: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ParentFrame {
    bootstrap: Bootstrap,
    parent_proof: String,
}

impl ParentFrame {
    pub fn verify(self, p: &Product, challenge: &str) -> Result<Bootstrap> {
        self.bootstrap.validate(p)?;
        let key = hmac::Key::new(hmac::HMAC_SHA256, &bytes(&self.bootstrap.challenge_secret)?);
        let msg = self.bootstrap.frame("parent", "pipe", challenge);
        hmac::verify(&key, msg.as_bytes(), &bytes(&self.parent_proof)?).map_err(|_| MISMATCH)?;
        Ok(self.bootstrap)
    }
}

pub(crate) fn bytes(s: &str) -> Result<[u8; 32]> {
    if s.len() != 64 || s.bytes().any(|b| b.is_ascii_uppercase()) {
        return Err(MISMATCH);
    }
    let mut out = [0u8; 32];
    hex::decode_to_slice(s, &mut out).map_err(|_| MISMATCH)?;
    Ok(out)
}

pub(crate) fn forbidden_ports() -> Result<Vec<u16>> {
    serde_json::from_str(include_str!("../../../../packages/contracts/src/hard-guard/ports.json"))
        .map_err(|_| MISMATCH)
}

// Opaque, non-serializable per-boot key handles. Raw bootstrap fields stay private.
pub(crate) struct WitnessAuth {
    identity: Identity,
    node_port: u16,
    request_key: hmac::Key,
    response_key: hmac::Key,
}

impl WitnessAuth {
    pub(crate) fn node_port(&self) -> u16 { self.node_port }

    pub(crate) fn frame_prefix(&self, side: &str, port: u16) -> String {
        let i = &self.identity;
        format!("witness-{side}\n{}\n{}\n{}\n{}\n{}\n{port}",
                i.product_id, i.instance_id, i.boot_id, i.build_id, i.protocol_version)
    }

    pub(crate) fn accept(&self, frame: &str, mac: &[u8; 32]) -> bool {
        hmac::verify(&self.request_key, frame.as_bytes(), mac).is_ok()
    }

    pub(crate) fn sign(&self, frame: &str) -> String {
        hex::encode(hmac::sign(&self.response_key, frame.as_bytes()).as_ref())
    }

    #[cfg(test)]
    pub(crate) fn fixture() -> Self {
        Self {
            identity: Identity {
                product_id: "fixture-product".into(), instance_id: "fixture-instance".into(),
                boot_id: "fixture-boot".into(), build_id: "fixture-build".into(), protocol_version: 1,
            },
            node_port: 49152,
            request_key: hmac::Key::new(hmac::HMAC_SHA256, &[0x11; 32]),
            response_key: hmac::Key::new(hmac::HMAC_SHA256, &[0x22; 32]),
        }
    }
}

impl Bootstrap {
    pub(crate) fn witness_auth(&self) -> Result<WitnessAuth> {
        Ok(WitnessAuth {
            identity: self.identity.clone(), node_port: self.port,
            request_key: hmac::Key::new(hmac::HMAC_SHA256, &bytes(&self.session_token)?),
            response_key: hmac::Key::new(hmac::HMAC_SHA256, &bytes(&self.challenge_secret)?),
        })
    }

    pub fn validate(&self, p: &Product) -> Result<()> {
        let forbidden = forbidden_ports()?;
        if self.port == 0 || forbidden.contains(&self.port) {
            return Err("forbidden_port");
        }
        let i = &self.identity;
        if i.product_id != p.product_id || i.build_id != p.build_id
            || i.protocol_version != p.protocol_version || p.host != "127.0.0.1"
            || self.session_token == self.challenge_secret
        {
            return Err(MISMATCH);
        }
        bytes(&i.instance_id)?;
        bytes(&i.boot_id)?;
        bytes(&self.session_token)?;
        bytes(&self.challenge_secret)?;
        Ok(())
    }

    fn frame(&self, side: &str, origin: &str, challenge: &str) -> String {
        let i = &self.identity;
        format!("{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}", side, i.product_id, i.instance_id,
                i.boot_id, i.build_id, i.protocol_version, self.port, origin, challenge)
    }

    fn authorization(&self, origin: &str, challenge: &str) -> Result<String> {
        let key = hmac::Key::new(hmac::HMAC_SHA256, &bytes(&self.session_token)?);
        let msg = self.frame("request", origin, challenge);
        Ok(hex::encode(hmac::sign(&key, msg.as_bytes()).as_ref()))
    }

    fn accept(&self, origin: &str, challenge: &str, data: &[u8]) -> Result<Identity> {
        let mut reply: serde_json::Value = serde_json::from_slice(data).map_err(|_| MISMATCH)?;
        let fields = reply.as_object_mut().ok_or(MISMATCH)?;
        let nonce = fields.remove("challenge").ok_or(MISMATCH)?;
        let proof = fields.remove("proof").ok_or(MISMATCH)?;
        let identity: Identity = serde_json::from_value(reply).map_err(|_| MISMATCH)?;
        if identity != self.identity || nonce.as_str() != Some(challenge) { return Err(MISMATCH); }
        let key = hmac::Key::new(hmac::HMAC_SHA256, &bytes(&self.challenge_secret)?);
        let msg = self.frame("response", origin, challenge);
        hmac::verify(&key, msg.as_bytes(), &bytes(proof.as_str().ok_or(MISMATCH)?)?).map_err(|_| MISMATCH)?;
        Ok(identity)
    }

    pub(crate) fn verify_with_timeout(&self, client: &Client, timeout: Duration) -> Result<Identity> {
        let p = product();
        self.validate(&p)?;
        let origin = if cfg!(windows) { &p.windows_origin } else { &p.desktop_origin };
        let mut nonce = [0u8; 32];
        SystemRandom::new().fill(&mut nonce).map_err(|_| UNAVAILABLE)?;
        let challenge = hex::encode(nonce);
        let mac = self.authorization(origin, &challenge)?;
        let url = format!("http://{}:{}{}", p.host, self.port, p.handshake_path);
        let res = client.post(url).header("Origin", origin.as_str())
            .header("Authorization", format!("Pios-HMAC {mac}"))
            .header("X-Pios-Challenge", challenge.as_str()).body("").timeout(timeout).send().map_err(crate::ipc_transport::classify)?;
        let res = crate::ipc_transport::check_busy(res)?;
        if res.status().as_u16() != 200 ||
            res.headers().get("content-type").and_then(|h| h.to_str().ok()) != Some("application/json") {
            return Err(MISMATCH);
        }
        let mut data = Vec::new();
        res.take(4097).read_to_end(&mut data).map_err(crate::ipc_transport::read_error)?;
        if data.len() > 4096 { return Err(MISMATCH); }
        self.accept(origin, &challenge, &data)
    }
}

#[path = "business.rs"]
mod business;
pub(crate) use crate::ipc_policy::{is_voice_mode, WITNESS_BIND};
pub(crate) use business::CommandFailure;

#[cfg(test)]
impl Bootstrap {
    pub(crate) fn for_listener(port: u16, id: &str) -> Self {
        let mut boot = tests::sample();
        boot.identity.boot_id = id.repeat(32);
        boot.port = port;
        boot
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    pub(super) fn sample() -> Bootstrap {
        let p = product();
        Bootstrap {
            identity: Identity {
                product_id: p.product_id, instance_id: "11".repeat(32), boot_id: "22".repeat(32),
                build_id: p.build_id, protocol_version: p.protocol_version,
            },
            port: 49152, session_token: "33".repeat(32), challenge_secret: "44".repeat(32),
        }
    }

    #[test]
    fn reject_before_connecting() {
        let mut b = sample();
        let p = product();
        assert!(b.validate(&p).is_ok());
        b.identity.product_id = "foreign".to_owned();
        assert_eq!(b.validate(&p), Err(MISMATCH));
        b = sample();
        let blocked: Vec<u16> = serde_json::from_str(include_str!(
            "../../../../packages/contracts/src/hard-guard/ports.json"
        )).unwrap();
        for port in blocked {
            b.port = port;
            assert_eq!(b.validate(&p), Err("forbidden_port"));
        }
    }

    #[test]
    fn private_pipe_is_bound_to_parent_challenge() {
        let frame = || ParentFrame {
            bootstrap: sample(),
            parent_proof: "f82361b774480de88df915dd02e54ae64fb4d7423c1821af5d230b778f11500e".into(),
        };
        assert!(frame().verify(&product(), &"55".repeat(32)).is_ok());
        assert!(frame().verify(&product(), &"56".repeat(32)).is_err());
    }

    #[test]
    fn node_vector_and_tampering() {
        let b = sample();
        let origin = product().desktop_origin;
        let nonce = "55".repeat(32);
        assert_eq!(b.authorization(&origin, &nonce).unwrap(),
            "2375aeb0b7fd7f7f3a5f62431480d67ff266b6242843b10a87204c4c43be1af6");
        let mut reply = serde_json::to_value(&b.identity).unwrap();
        reply["challenge"] = nonce.clone().into();
        reply["proof"] = "acfa82613cd9e613abe75601101c23c79af0daa2ec096156b4bc0ea1577ed571".into();
        let check = |r: &serde_json::Value| b.accept(&origin, &nonce, &serde_json::to_vec(r).unwrap());
        assert!(check(&reply).is_ok());
        reply["productId"] = "other".into();
        assert!(check(&reply).is_err());
        reply["productId"] = product().product_id.into();
        reply["proof"] = "00".repeat(32).into();
        assert!(check(&reply).is_err());
    }
}
