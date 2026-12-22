//! The Mac's key, and the one-time code a new phone scans.

use std::fmt::{self, Write as _};
use std::time::{Duration, Instant};

use snow::Builder;

use crate::RemoteError;

/// A paired phone connects again: both sides know who they are.
pub(crate) const RESUME: &str = "Noise_IK_25519_ChaChaPoly_SHA256";
/// A new phone pairs: as above, and it must know the code's secret.
pub(crate) const PAIR: &str = "Noise_IKpsk2_25519_ChaChaPoly_SHA256";

/// How long a pairing code works.
pub const PAIRING_TIME: Duration = Duration::from_secs(120);

pub(crate) fn hex(bytes: &[u8]) -> String {
    bytes.iter().fold(String::with_capacity(bytes.len() * 2), |mut out, b| {
        let _ = write!(out, "{b:02x}");
        out
    })
}

fn from_hex(text: &str) -> Option<[u8; 32]> {
    if text.len() != 64 || !text.is_ascii() {
        return None;
    }
    let mut out = [0; 32];
    for (i, byte) in out.iter_mut().enumerate() {
        *byte = u8::from_str_radix(text.get(i * 2..i * 2 + 2)?, 16).ok()?;
    }
    Some(out)
}

/// 32 bytes from the system's secure random numbers (a new X25519 private key is exactly that).
fn keypair() -> Result<([u8; 32], [u8; 32]), RemoteError> {
    let pair = Builder::new(RESUME.parse()?).generate_keypair()?;
    let private = pair.private.try_into().map_err(|_| RemoteError::Key)?;
    let public = pair.public.try_into().map_err(|_| RemoteError::Key)?;
    Ok((private, public))
}

/// What this Mac proves itself to phones with. `Debug` hides it.
#[derive(Clone)]
pub struct MacKey {
    pub(crate) private: [u8; 32],
    public: [u8; 32],
}

impl fmt::Debug for MacKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("MacKey(hidden)")
    }
}

impl MacKey {
    pub fn generate() -> Result<Self, RemoteError> {
        let (private, public) = keypair()?;
        Ok(Self { private, public })
    }

    /// For the Keychain.
    pub fn to_secret(&self) -> String {
        format!("{}{}", hex(&self.private), hex(&self.public))
    }

    /// `None` if the text isn't a key [`Self::to_secret`] made.
    pub fn from_secret(text: &str) -> Option<Self> {
        Some(Self { private: from_hex(text.get(..64)?)?, public: from_hex(text.get(64..)?)? })
    }

    pub fn public_hex(&self) -> String {
        hex(&self.public)
    }
}

/// A code that lets one phone pair, once, for [`PAIRING_TIME`].
pub struct PairingCode {
    pub(crate) secret: [u8; 32],
    pub(crate) until: Instant,
    /// Wrong tries so far.
    pub(crate) failed: u8,
}

impl PairingCode {
    pub(crate) fn new() -> Result<Self, RemoteError> {
        Ok(Self { secret: keypair()?.0, until: Instant::now() + PAIRING_TIME, failed: 0 })
    }

    /// What the QR code says: where the Mac is, who it is, and the secret.
    pub(crate) fn link(&self, key: &MacKey, hosts: &[String], port: u16) -> String {
        format!(
            "goni://pair?v={}&h={}&p={port}&k={}&s={}",
            crate::protocol::VERSION,
            hosts.join(","),
            key.public_hex(),
            hex(&self.secret)
        )
    }
}

/// A QR code as an SVG picture, black on white so that any camera reads it.
pub fn qr_svg(text: &str) -> Result<String, RemoteError> {
    let code = qrcode::QrCode::new(text).map_err(|_| RemoteError::Qr)?;
    Ok(code.render::<qrcode::render::svg::Color<'_>>().min_dimensions(240, 240).build())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_key_survives_the_keychain_and_is_never_shown() {
        let key = MacKey::generate().unwrap();
        let again = MacKey::from_secret(&key.to_secret()).unwrap();
        assert_eq!((again.private, again.public), (key.private, key.public));
        assert_eq!(format!("{key:?}"), "MacKey(hidden)");
        for bad in ["", "zz", &key.to_secret()[1..], &"é".repeat(64)] {
            assert!(MacKey::from_secret(bad).is_none());
        }
    }

    #[test]
    fn every_code_is_new_and_fits_a_qr_code() {
        let key = MacKey::generate().unwrap();
        let (a, b) = (PairingCode::new().unwrap(), PairingCode::new().unwrap());
        assert_ne!(a.secret, b.secret);
        let link = a.link(&key, &["Some-Long-Computer-Name.local".into(), "192.168.100.200".into()], 4517);
        assert!(link.starts_with("goni://pair?v=1&h=Some-Long-Computer-Name.local,192.168.100.200&p=4517&k="));
        assert!(qr_svg(&link).unwrap().contains("<svg"));
    }
}
