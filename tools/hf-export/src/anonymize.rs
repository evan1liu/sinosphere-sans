//! Privacy-preserving writer anonymization (`[R290]`).
//!
//! Converts raw internal `owner_id` values into opaque 16-character lowercase hex
//! `writer_hash` tokens using salted SHA-256 so ML researchers can form writer-disjoint
//! train/val/test splits and study few-shot personal style adaptation with ZERO PII.

use anyhow::{bail, Context, Result};
use sha2::{Digest, Sha256};

const DOMAIN_SEP: &[u8] = b":sinosphere-sans:writer-v1:";
const HASH_HEX_LEN: usize = 16; // 64-bit truncated SHA-256 prefix (8 bytes -> 16 hex chars)

/// Salted SHA-256 writer hasher.
#[derive(Clone)]
pub struct WriterHasher {
    salt: Vec<u8>,
    ephemeral: bool,
}

impl WriterHasher {
    /// Construct from an optional user-supplied hex salt. If `None`, generates a
    /// cryptographically random 32-byte ephemeral salt via OS CSPRNG.
    pub fn from_hex_or_ephemeral(salt_hex: Option<&str>) -> Result<Self> {
        match salt_hex {
            Some(raw) => {
                let cleaned = raw.trim().strip_prefix("0x").unwrap_or(raw.trim());
                if cleaned.len() < 16 {
                    bail!(
                        "salt hex must be at least 16 hex chars (8 bytes) for security; got {} chars",
                        cleaned.len()
                    );
                }
                let salt = hex::decode(cleaned)
                    .with_context(|| "invalid --salt hex string (expected even-length hex)")?;
                Ok(Self {
                    salt,
                    ephemeral: false,
                })
            }
            None => {
                let mut salt = vec![0u8; 32];
                getrandom::getrandom(&mut salt)
                    .map_err(|e| anyhow::anyhow!("failed to generate ephemeral CSPRNG salt: {e}"))?;
                Ok(Self {
                    salt,
                    ephemeral: true,
                })
            }
        }
    }

    /// Whether an ephemeral random salt was generated for this run.
    pub fn is_ephemeral(&self) -> bool {
        self.ephemeral
    }

    /// Hash an `owner_id` into a 16-character lowercase hex `writer_hash`.
    pub fn hash_owner(&self, owner_id: &str) -> String {
        let mut hasher = Sha256::new();
        hasher.update(&self.salt);
        hasher.update(DOMAIN_SEP);
        hasher.update(owner_id.as_bytes());
        let digest = hasher.finalize();
        let mut out = hex::encode(&digest[..HASH_HEX_LEN / 2]);
        debug_assert_eq!(out.len(), HASH_HEX_LEN);
        out.truncate(HASH_HEX_LEN);
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deterministic_with_fixed_salt_and_different_across_salts() {
        let h1 = WriterHasher::from_hex_or_ephemeral(Some("0123456789abcdef0123456789abcdef")).unwrap();
        let h2 = WriterHasher::from_hex_or_ephemeral(Some("0123456789abcdef0123456789abcdef")).unwrap();
        let h3 = WriterHasher::from_hex_or_ephemeral(Some("fedcba9876543210fedcba9876543210")).unwrap();

        let a1 = h1.hash_owner("anon_alice_123");
        let a2 = h2.hash_owner("anon_alice_123");
        let a3 = h3.hash_owner("anon_alice_123");
        let b1 = h1.hash_owner("anon_bob_456");

        assert_eq!(a1.len(), 16);
        assert!(a1.chars().all(|c| matches!(c, '0'..='9' | 'a'..='f')));
        assert_eq!(a1, a2);
        assert_ne!(a1, a3);
        assert_ne!(a1, b1);
        assert!(!a1.contains("alice"));
    }

    #[test]
    fn ephemeral_salt_is_unique_and_non_empty() {
        let e1 = WriterHasher::from_hex_or_ephemeral(None).unwrap();
        let e2 = WriterHasher::from_hex_or_ephemeral(None).unwrap();
        assert!(e1.is_ephemeral());
        assert_ne!(e1.hash_owner("same_user"), e2.hash_owner("same_user"));
    }

    #[test]
    fn rejects_short_or_invalid_salt() {
        assert!(WriterHasher::from_hex_or_ephemeral(Some("abcd")).is_err());
        assert!(WriterHasher::from_hex_or_ephemeral(Some("not-hex-at-all-1234")).is_err());
    }
}
