use aes_gcm::{
    Aes256Gcm, KeyInit, Nonce,
    aead::{AeadCore, AeadInPlace, OsRng},
};
use anyhow::{Context, Result, bail, ensure};
use serde::{Serialize, de::DeserializeOwned};
use serde_json::Value;
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::Path,
    sync::Arc,
};
use tempfile::NamedTempFile;
use zeroize::Zeroizing;

const BLOCK: usize = 65536;
const MAX_JSON: u64 = 64 * 1024 * 1024 + 32;
type Key = Zeroizing<[u8; 32]>;

#[derive(Clone)]
pub struct Store {
    key: Option<Arc<Key>>,
    pub read_only: bool,
}

#[cfg(windows)]
fn dpapi(bytes: &[u8], protect: bool) -> Result<Zeroizing<Vec<u8>>> {
    use windows::{
        Win32::{
            Foundation::{HLOCAL, LocalFree},
            Security::Cryptography::*,
        },
        core::w,
    };
    let input = CRYPT_INTEGER_BLOB {
        cbData: bytes.len().try_into()?,
        pbData: bytes.as_ptr().cast_mut(),
    };
    let mut out = CRYPT_INTEGER_BLOB::default();
    // DPAPI borrows the input only for this call and allocates the result with LocalAlloc.
    unsafe {
        if protect {
            CryptProtectData(
                &input,
                w!("AutoDoc recording key"),
                None,
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )?;
        } else {
            CryptUnprotectData(
                &input,
                None,
                None,
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )?;
        }
        ensure!(!out.pbData.is_null(), "Empty DPAPI result");
        let data = std::slice::from_raw_parts_mut(out.pbData, out.cbData as usize);
        let copy = Zeroizing::new(data.to_vec());
        zeroize::Zeroize::zeroize(data);
        LocalFree(Some(HLOCAL(out.pbData.cast())));
        Ok(copy)
    }
}

#[cfg(windows)]
fn wrap(key: &Key) -> Result<Value> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    Ok(
        serde_json::json!({"encryption_key_version":1, "encryption_key_dpapi":STANDARD.encode(&*dpapi(&key[..], true)?)}),
    )
}

#[cfg(windows)]
fn unwrap_key(record: &Value) -> Result<Zeroizing<Vec<u8>>> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    let s = record["encryption_key_dpapi"]
        .as_str()
        .context("This profile has no DPAPI backup")?;
    ensure!(s.len() <= 90000, "Invalid key record");
    dpapi(&STANDARD.decode(s)?, false)
}

#[cfg(target_os = "macos")]
fn wrap(key: &Key) -> Result<Value> {
    let id = uuid::Uuid::new_v4().to_string();
    security_framework::passwords::set_generic_password("AutoDoc Native", &id, &key[..])?;
    Ok(serde_json::json!({"native_keychain_id":id}))
}

#[cfg(target_os = "macos")]
fn unwrap_key(record: &Value) -> Result<Zeroizing<Vec<u8>>> {
    let id = record["native_keychain_id"]
        .as_str()
        .context("This profile needs Electron safeStorage")?;
    Ok(Zeroizing::new(
        security_framework::passwords::get_generic_password("AutoDoc Native", id)?,
    ))
}

#[cfg(not(any(windows, target_os = "macos")))]
fn wrap(_: &Key) -> Result<Value> {
    bail!("No supported system key store")
}
#[cfg(not(any(windows, target_os = "macos")))]
fn unwrap_key(_: &Value) -> Result<Zeroizing<Vec<u8>>> {
    bail!("No supported system key store")
}

pub fn regular(path: &Path) -> Result<File> {
    ensure!(
        path.symlink_metadata()?.is_file(),
        "Expected a regular file"
    );
    Ok(File::open(path)?)
}

impl Store {
    pub fn open(profile: &Path, read_only: bool) -> Result<Self> {
        let path = profile.join("autodoc-encryption.json");
        let key = if path.try_exists()? {
            let record: Value = serde_json::from_reader(regular(&path)?.take(100_000))?;
            let raw = unwrap_key(&record)?;
            ensure!(raw.len() == 32, "Invalid recording key");
            let mut key = Key::default();
            key.copy_from_slice(&raw);
            Some(Arc::new(key))
        } else if read_only {
            None
        } else {
            ensure!(
                !profile.join("recordings").try_exists()?,
                "Missing recording key. Refusing to replace it."
            );
            fs::create_dir_all(profile)?;
            let key = Zeroizing::new(Aes256Gcm::generate_key(OsRng).into());
            let record = wrap(&key)?;
            ensure!(
                unwrap_key(&record)?[..] == key[..],
                "Cannot recover recording key"
            );
            let mut file = NamedTempFile::new_in(profile)?;
            serde_json::to_writer(&mut file, &record)?;
            file.as_file().sync_all()?;
            file.persist_noclobber(path)?;
            Some(Arc::new(key))
        };
        Ok(Self { key, read_only })
    }

    fn cipher(&self) -> Result<Aes256Gcm> {
        let key = self.key.as_ref().context("Missing recording key")?;
        Ok(Aes256Gcm::new_from_slice(key.as_slice()).expect("fixed 32-byte key"))
    }

    pub fn read<T: DeserializeOwned>(&self, path: &Path) -> Result<T> {
        let file = regular(path)?;
        let length = file.metadata()?.len();
        ensure!(length <= MAX_JSON, "Oversized document");
        let mut buf = Vec::with_capacity(length as usize + 1);
        file.take(MAX_JSON + 1).read_to_end(&mut buf)?;
        ensure!(buf.len() as u64 <= MAX_JSON, "Oversized document");
        if buf.starts_with(b"ADOC") {
            ensure!(buf.len() >= 32, "Truncated document");
            let (header, data) = buf.split_at_mut(32);
            self.cipher()?
                .decrypt_in_place_detached(
                    Nonce::from_slice(&header[4..16]),
                    basename(path)?,
                    data,
                    (&header[16..32]).into(),
                )
                .map_err(|_| anyhow::anyhow!("Document authentication failed"))?;
            Ok(serde_json::from_slice(data)?)
        } else {
            Ok(serde_json::from_slice(&buf)?)
        }
    }

    pub fn write(&self, path: &Path, data: &impl Serialize) -> Result<()> {
        ensure!(!self.read_only, "Read-only profile");
        let mut bytes = serde_json::to_vec(data)?;
        ensure!(bytes.len() as u64 <= MAX_JSON - 32, "Oversized document");
        let iv = Aes256Gcm::generate_nonce(&mut OsRng);
        let tag = self
            .cipher()?
            .encrypt_in_place_detached(&iv, basename(path)?, &mut bytes)
            .map_err(|_| anyhow::anyhow!("Encryption failed"))?;
        let mut file = NamedTempFile::new_in(path.parent().context("Missing parent")?)?;
        for part in [b"ADOC".as_slice(), &iv, &tag, &bytes] {
            file.write_all(part)?;
        }
        file.as_file().sync_all()?;
        file.persist(path)?;
        Ok(())
    }

    pub fn encrypt_media(&self, mut input: impl Read, mut out: impl Write) -> Result<u64> {
        ensure!(!self.read_only, "Read-only profile");
        let cipher = self.cipher()?;
        let nonce = Aes256Gcm::generate_nonce(&mut OsRng);
        out.write_all(b"ADOC\x01")?;
        out.write_all(&nonce)?;
        let mut buf = vec![0; BLOCK];
        let mut total = 0;
        for index in 0..=u32::MAX {
            let n = fill(&mut input, &mut buf)?;
            if n == 0 {
                return Ok(total);
            }
            let tag = cipher
                .encrypt_in_place_detached(
                    &block_nonce(&nonce, index),
                    &index.to_be_bytes(),
                    &mut buf[..n],
                )
                .map_err(|_| anyhow::anyhow!("Media encryption failed"))?;
            out.write_all(&tag)?;
            out.write_all(&buf[..n])?;
            total += n as u64;
        }
        bail!("Media too long")
    }

    pub fn decrypt_media(&self, mut input: impl Read, mut out: impl Write) -> Result<()> {
        let mut header = [0; 17];
        input.read_exact(&mut header)?;
        if !header.starts_with(b"ADOC") {
            out.write_all(&header)?;
            std::io::copy(&mut input, &mut out)?;
            return Ok(());
        }
        ensure!(header[4] == 1, "Unsupported recording format");
        let cipher = self.cipher()?;
        let nonce = Nonce::from_slice(&header[5..]);
        let mut buf = vec![0; BLOCK + 16];
        for index in 0..=u32::MAX {
            let n = fill(&mut input, &mut buf)?;
            if n == 0 && index > 0 {
                return Ok(());
            }
            ensure!(n > 16, "Truncated recording");
            let (tag, block) = buf[..n].split_at_mut(16);
            cipher
                .decrypt_in_place_detached(
                    &block_nonce(nonce, index),
                    &index.to_be_bytes(),
                    block,
                    (&*tag).into(),
                )
                .map_err(|_| anyhow::anyhow!("Media authentication failed"))?;
            out.write_all(block)?;
        }
        bail!("Media too long")
    }

    #[cfg(test)]
    pub fn fixture() -> Self {
        Self {
            key: Some(Arc::new(Zeroizing::new([7; 32]))),
            read_only: false,
        }
    }
}

fn basename(path: &Path) -> Result<&[u8]> {
    Ok(path
        .file_name()
        .and_then(|s| s.to_str())
        .context("Missing filename")?
        .as_bytes())
}

fn block_nonce(
    base: &aes_gcm::Nonce<aes_gcm::aead::consts::U12>,
    index: u32,
) -> aes_gcm::Nonce<aes_gcm::aead::consts::U12> {
    let mut nonce = *base;
    for (byte, mask) in nonce[8..].iter_mut().zip(index.to_be_bytes()) {
        *byte ^= mask;
    }
    nonce
}

fn fill(reader: &mut impl Read, mut buf: &mut [u8]) -> Result<usize> {
    let capacity = buf.len();
    while !buf.is_empty() {
        match reader.read(buf) {
            Ok(0) => break,
            Ok(n) => buf = &mut buf[n..],
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e.into()),
        }
    }
    Ok(capacity - buf.len())
}
