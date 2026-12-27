//! Clear-key AES-128-CBC decryption for RFC 8216 HLS (`#EXT-X-KEY:METHOD=AES-128`) using
//! Windows CNG (`BCrypt`). DRM schemes (`SAMPLE-AES`, FairPlay, Widevine, PlayReady) are never
//! decrypted here.

use windows::Win32::Security::Cryptography::{
    BCryptCloseAlgorithmProvider, BCryptDecrypt, BCryptDestroyKey, BCryptGenerateSymmetricKey,
    BCryptOpenAlgorithmProvider, BCryptSetProperty, BCRYPT_AES_ALGORITHM, BCRYPT_ALG_HANDLE,
    BCRYPT_BLOCK_PADDING, BCRYPT_CHAINING_MODE, BCRYPT_CHAIN_MODE_CBC,
    BCRYPT_KEY_HANDLE, BCRYPT_OPEN_ALGORITHM_PROVIDER_FLAGS,
};

/// Parses a `0x...` / `0X...` 128-bit hex IV from an `#EXT-X-KEY` attribute.
pub fn parse_hex_iv(raw: &str) -> Option<[u8; 16]> {
    let hex = raw.trim().strip_prefix("0x").or_else(|| raw.trim().strip_prefix("0X"))?;
    if hex.is_empty() || hex.len() > 32 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let padded = format!("{hex:0>32}");
    let mut out = [0u8; 16];
    for (i, slot) in out.iter_mut().enumerate() {
        *slot = u8::from_str_radix(&padded[i * 2..i * 2 + 2], 16).ok()?;
    }
    Some(out)
}

/// Default RFC 8216 §5.2 IV when `IV=` is absent: big-endian 128-bit media sequence number.
pub fn sequence_iv(seq: u64) -> [u8; 16] {
    let mut iv = [0u8; 16];
    iv[8..16].copy_from_slice(&seq.to_be_bytes());
    iv
}

struct Alg(BCRYPT_ALG_HANDLE);
impl Drop for Alg {
    fn drop(&mut self) {
        unsafe {
            let _ = BCryptCloseAlgorithmProvider(self.0, 0);
        }
    }
}

struct Key(BCRYPT_KEY_HANDLE);
impl Drop for Key {
    fn drop(&mut self) {
        unsafe {
            let _ = BCryptDestroyKey(self.0);
        }
    }
}

/// Decrypts an AES-128-CBC + PKCS#7-padded HLS segment.
pub fn decrypt_aes128_cbc(key: &[u8; 16], iv: &[u8; 16], ciphertext: &[u8]) -> Result<Vec<u8>, String> {
    if ciphertext.is_empty() {
        return Ok(Vec::new());
    }
    if !ciphertext.len().is_multiple_of(16) {
        return Err("Encrypted HLS segment is not aligned to 16-byte AES blocks".into());
    }
    unsafe {
        let mut alg_raw = BCRYPT_ALG_HANDLE::default();
        BCryptOpenAlgorithmProvider(&mut alg_raw, BCRYPT_AES_ALGORITHM, None, BCRYPT_OPEN_ALGORITHM_PROVIDER_FLAGS(0))
            .ok()
            .map_err(|e| format!("AES provider unavailable: {e}"))?;
        let alg = Alg(alg_raw);

        let mode_wide: Vec<u16> = BCRYPT_CHAIN_MODE_CBC.as_wide().iter().copied().chain([0]).collect();
        let mode_bytes = std::slice::from_raw_parts(mode_wide.as_ptr().cast::<u8>(), mode_wide.len() * 2);
        BCryptSetProperty(alg.0.into(), BCRYPT_CHAINING_MODE, mode_bytes, 0)
            .ok()
            .map_err(|e| format!("Could not select AES-CBC mode: {e}"))?;

        let mut key_raw = BCRYPT_KEY_HANDLE::default();
        BCryptGenerateSymmetricKey(alg.0, &mut key_raw, None, key, 0)
            .ok()
            .map_err(|e| format!("Could not load AES-128 key: {e}"))?;
        let key_handle = Key(key_raw);

        let mut iv_copy = *iv;
        let mut plain = vec![0u8; ciphertext.len()];
        let mut written = 0u32;
        BCryptDecrypt(
            key_handle.0,
            Some(ciphertext),
            None,
            Some(&mut iv_copy),
            Some(&mut plain),
            &mut written,
            BCRYPT_BLOCK_PADDING,
        )
        .ok()
        .map_err(|e| format!("AES-128 decryption failed: {e}"))?;
        plain.truncate(written as usize);
        Ok(plain)
    }
}

#[cfg(test)]
pub(crate) fn encrypt_aes128_cbc(key: &[u8; 16], iv: &[u8; 16], plaintext: &[u8]) -> Vec<u8> {
    use windows::Win32::Security::Cryptography::BCryptEncrypt;
    unsafe {
        let mut alg_raw = BCRYPT_ALG_HANDLE::default();
        BCryptOpenAlgorithmProvider(&mut alg_raw, BCRYPT_AES_ALGORITHM, None, BCRYPT_OPEN_ALGORITHM_PROVIDER_FLAGS(0))
            .ok()
            .unwrap();
        let alg = Alg(alg_raw);
        let mode_wide: Vec<u16> = BCRYPT_CHAIN_MODE_CBC.as_wide().iter().copied().chain([0]).collect();
        let mode_bytes = std::slice::from_raw_parts(mode_wide.as_ptr().cast::<u8>(), mode_wide.len() * 2);
        BCryptSetProperty(alg.0.into(), BCRYPT_CHAINING_MODE, mode_bytes, 0).ok().unwrap();
        let mut key_raw = BCRYPT_KEY_HANDLE::default();
        BCryptGenerateSymmetricKey(alg.0, &mut key_raw, None, key, 0).ok().unwrap();
        let key_handle = Key(key_raw);
        let mut iv_copy = *iv;
        let mut out = vec![0u8; plaintext.len() + 16];
        let mut written = 0u32;
        BCryptEncrypt(
            key_handle.0,
            Some(plaintext),
            None,
            Some(&mut iv_copy),
            Some(&mut out),
            &mut written,
            BCRYPT_BLOCK_PADDING,
        )
        .ok()
        .unwrap();
        out.truncate(written as usize);
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aes128_cbc_round_trip_and_padding_boundaries() {
        let key = *b"0123456789abcdef";
        let iv = sequence_iv(42);
        assert_eq!(iv, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 42]);
        for msg in [
            b"".as_slice(),
            b"short".as_slice(),
            b"0123456789abcdef".as_slice(),
            b"A full MPEG-TS packet payload spanning multiple AES blocks cleanly.".as_slice(),
        ] {
            let ct = encrypt_aes128_cbc(&key, &iv, msg);
            let pt = decrypt_aes128_cbc(&key, &iv, &ct).unwrap();
            assert_eq!(pt, msg);
        }
        assert!(decrypt_aes128_cbc(&key, &iv, b"unaligned").is_err());
    }

    #[test]
    fn parses_hex_ivs_with_optional_leading_zeros() {
        assert_eq!(
            parse_hex_iv("0x0000000000000000000000000000002a"),
            Some(sequence_iv(42))
        );
        assert_eq!(parse_hex_iv("0X1"), Some(sequence_iv(1)));
        assert_eq!(parse_hex_iv("nothex"), None);
        assert_eq!(parse_hex_iv("0x"), None);
    }
}
